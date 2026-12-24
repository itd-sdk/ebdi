import { Graph } from "https://esm.sh/@cosmos.gl/graph@3?bundle";

const SEARCH_DELAY = 250;
const SPACE_SIZE = 8192;

// cosmos.gl v3 expects normalized rgba channels (0..1)
const COLOR_DEFAULT = [0.29, 0.28, 0.27, 1];
const COLOR_VERIFIED = [0.79, 0.3, 0.08, 1];
const LINK_HIDDEN = [0, 0, 0, 0];
const LINK_IDLE = [0.19, 0.18, 0.16, 1];
const LINK_DIM = [0.3, 0.28, 0.26, 0.12];
const LINK_ACTIVE = [0.93, 0.42, 0.18, 1];
const LINK_FAR = [0.22, 0.2, 0.18, 1];
const DEPTH_FALLOFF = 0.45;
const MAX_DEPTH = 5;
// next depth level is shown only while the total stays within this many links,
// big accounts end up with their direct links only, small ones go deeper
const LINK_BUDGET = 1500;
const HUB_DEGREE = 50;
// layout is settled enough below this alpha, further ticks only burn the gpu
const STOP_ALPHA = 0.1;
const FIT_VIEW_DELAY = 1500;

function get_el(id) {
    return document.getElementById(id);
}

function mix_color(a, b, t) {
    return [
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t,
        a[2] + (b[2] - a[2]) * t,
        a[3] + (b[3] - a[3]) * t,
    ];
}

// display names come from a scraped social network, never trust them in innerHTML
function normalize_emoji(value) {
    return value.replace(/[\uFE0E\uFE0F]/g, "");
}

// clans are stored without variation selectors, VS16 goes right after every
// emoji that is text by default, inside ZWJ sequences too, not at the end
function display_emoji(value) {
    return normalize_emoji(value)
        .replace(/\p{Extended_Pictographic}(?!\p{Emoji_Modifier})/gu, (char) =>
            /\p{Emoji_Presentation}/u.test(char) ? char : char + "\uFE0F",
        )
        .replace(/([0-9#*])\u20E3/g, "$1\uFE0F\u20E3");
}

function escape_html(value) {
    return String(value ?? "").replace(
        /[&<>"']/g,
        (char) =>
            ({
                "&": "&amp;",
                "<": "&lt;",
                ">": "&gt;",
                '"': "&quot;",
                "'": "&#39;",
            })[char],
    );
}

// the layout already fills most of the space (it can't grow past gpu texture
// limits), so gaps between users come from smaller points, not stronger repulsion
function plural(count, one, few, many) {
    const tens = count % 100;
    const units = count % 10;
    if (tens >= 11 && tens <= 14) {
        return many;
    }
    return units == 1 ? one : units >= 2 && units <= 4 ? few : many;
}

function format_count(value) {
    return window.ebdi_settings?.format_count
        ? ebdi_settings.format_count(value)
        : Number(value || 0).toLocaleString("ru-RU");
}

function create(tag, class_name, text) {
    const node = document.createElement(tag);
    if (class_name) {
        node.className = class_name;
    }
    if (text !== undefined) {
        node.textContent = text;
    }
    return node;
}

function verified_icon() {
    const icon = create("img");
    icon.src = "/static/icons/verified.svg";
    icon.alt = "";
    return icon;
}

function long_date(value, options = {}) {
    return new Date(value)
        .toLocaleString("ru-RU", { year: "numeric", month: "long", day: "numeric", ...options })
        .replace(" г.", "");
}

// ИТД keeps only the month of most registrations: noon of the 1st in UTC, or the
// same placeholder in the server's local time; see registration_info in users.js
function registration_text(user) {
    const date = new Date(user.created_at);
    const placeholder =
        (date.getUTCDate() == 1 && date.getUTCHours() == 12 && date.getUTCMinutes() == 0) ||
        /^\d{4}-\d{2}-01T12:00:00/.test(user.created_at);
    if (!placeholder) {
        return { text: long_date(user.created_at) };
    }
    const month = long_date(user.created_at, { day: undefined, timeZone: "UTC" });
    if (!user.registered_approx) {
        return { text: month, hint: "ИТД показывает только месяц регистрации" };
    }
    return {
        text: "~" + long_date(user.registered_approx + "T00:00:00Z", { timeZone: "UTC" }),
        hint: `Примерная дата по первому следу, регистрация была в этот день или раньше / ИТД показывает только месяц: ${month}`,
    };
}

const LAST_SEEN = {
    just_now: "~1 день назад",
    recently: "~1 день назад",
    minutes: "~1 день назад",
    hours: "~1 день назад",
    this_week: "~7 дней назад",
    this_month: "~30 дней назад",
    long_ago: "Давно",
};

function point_size(followers) {
    return Math.max(2, Math.min(8, 2 + Math.log10(1 + followers) * 1.3));
}

// binary graph from /api/ebdi/users/graph, the layout is described in services/graph.py
function decode_graph(buffer) {
    const view = new DataView(buffer);
    const magic = new TextDecoder().decode(new Uint8Array(buffer, 0, 4));
    if (magic != "EBDG" || view.getUint32(4, true) != 1) {
        throw new Error("unknown graph format");
    }
    const count = view.getUint32(8, true);
    const edge_count = view.getUint32(12, true);
    const strings_length = view.getUint32(16, true);
    let offset = 20;
    function take(Type, length) {
        const values = new Type(buffer, offset, length);
        offset += length * Type.BYTES_PER_ELEMENT;
        return values;
    }
    const ids = take(Int32Array, count);
    const followers = take(Int32Array, count);
    const following = take(Int32Array, count);
    const edges = take(Uint32Array, edge_count * 2);
    const verified = take(Uint8Array, count);
    const records = new TextDecoder()
        .decode(take(Uint8Array, strings_length))
        .split("\x1e");
    const nodes = new Array(count);
    for (let i = 0; i < count; i++) {
        const [username, display_name, avatar] = records[i].split("\x1f");
        nodes[i] = {
            id: ids[i],
            username,
            display_name,
            avatar,
            followers: followers[i],
            following: following[i],
            verified: verified[i] == 1,
        };
    }
    return { nodes, edges };
}

(async () => {
    const container = get_el("graph-canvas");
    const loading = get_el("graph-loading");
    const loading_text = get_el("graph-loading-text");
    const progress = get_el("graph-progress-fill");
    const tooltip = get_el("graph-tooltip");
    const search_input = get_el("graph-search-input");
    const search_results = get_el("graph-search-results");

    let graph = null;
    let nodes = [];
    let point_links = [];
    let index_by_id = new Map();
    let selected_index = null;
    let hovered_index = null;
    let show_edges = false;
    let search_timer = null;

    loading_text.textContent = "Загрузка данных...";
    progress.style.width = "10%";

    // ?user=<username> opens the users around them, ?all=1 the whole graph
    const params = new URLSearchParams(location.search);
    const focus_user = params.get("user");
    const around = focus_user !== null && params.get("all") === null;

    function show_whole_graph() {
        location.search = new URLSearchParams({ user: focus_user, all: 1 }).toString();
    }

    const res = await fetch(
        "/api/ebdi/users/graph" +
            (around ? "?" + new URLSearchParams({ user: focus_user }) : ""),
    );
    if (around && res.status == 404) {
        // the user has no follows, the whole graph still has the search
        show_whole_graph();
        return;
    }
    if (!res.ok) {
        alert("Ошибка при получении пользователей");
        return;
    }
    const data = decode_graph(await res.arrayBuffer());

    nodes = data.nodes;
    index_by_id = new Map(nodes.map((node, i) => [node.id, i]));

    loading_text.textContent = "Построение графа...";
    progress.style.width = "20%";

    // a neighbourhood has a few thousand users, a smaller space keeps them readable
    const space_size = around ? 2048 : SPACE_SIZE;
    const positions = new Float32Array(nodes.length * 2);
    const colors = new Float32Array(nodes.length * 4);
    const sizes = new Float32Array(nodes.length);
    for (let i = 0; i < nodes.length; i++) {
        positions[i * 2] = Math.random() * space_size;
        positions[i * 2 + 1] = Math.random() * space_size;
        colors.set(nodes[i].verified ? COLOR_VERIFIED : COLOR_DEFAULT, i * 4);
        sizes[i] = point_size(nodes[i].followers || 0);
    }

    // link indices per point, so a selection highlights only its own edges
    point_links = nodes.map(() => []);
    const links = Float32Array.from(data.edges);
    const link_count = data.edges.length / 2;
    for (let link = 0; link < link_count; link++) {
        point_links[data.edges[link * 2]].push(link);
        point_links[data.edges[link * 2 + 1]].push(link);
    }

    // breadth-first walk from the point, one depth level at a time;
    // returns [link, depth] pairs, the direct links are always included
    function collect_links(index) {
        const reached = new Set([index]);
        const seen = new Set();
        const result = [];
        let frontier = [index];
        for (let depth = 1; depth <= MAX_DEPTH && frontier.length; depth++) {
            const level = [];
            const next = [];
            for (const point of frontier) {
                for (const link of point_links[point]) {
                    if (seen.has(link)) {
                        continue;
                    }
                    seen.add(link);
                    level.push(link);
                    for (const side of [0, 1]) {
                        const neighbour = link_pairs[link * 2 + side];
                        if (reached.has(neighbour)) {
                            continue;
                        }
                        reached.add(neighbour);
                        // hubs are reachable but not traversable, they connect everything
                        if (point_links[neighbour].length < HUB_DEGREE) {
                            next.push(neighbour);
                        }
                    }
                }
            }
            if (depth > 1 && result.length + level.length > LINK_BUDGET) {
                break;
            }
            for (const link of level) {
                result.push([link, depth]);
            }
            frontier = next;
        }
        return result;
    }

    let visible_links = null;

    function apply_links(indices) {
        if (indices === null) {
            graph.setLinks(link_pairs);
            graph.setLinkColors(link_colors);
            graph.render();
            return;
        }
        // upload only the links that must be drawn, the rest never reach the GPU
        const pairs = new Float32Array(indices.length * 2);
        const colors_subset = new Float32Array(indices.length * 4);
        for (let i = 0; i < indices.length; i++) {
            const link = indices[i];
            pairs[i * 2] = link_pairs[link * 2];
            pairs[i * 2 + 1] = link_pairs[link * 2 + 1];
            colors_subset.set(
                link_colors.subarray(link * 4, link * 4 + 4),
                i * 4,
            );
        }
        graph.setLinks(pairs);
        graph.setLinkColors(colors_subset);
        graph.render();
    }

    // per-link colors, repainted on selection instead of relying on greyout config
    const link_colors = new Float32Array(link_count * 4);

    function paint_links(index) {
        if (index === null) {
            if (!show_edges) {
                graph.setConfigPartial({ renderLinks: false });
                return;
            }
            for (let i = 0; i < link_count; i++) {
                link_colors.set(LINK_IDLE, i * 4);
            }
            graph.setConfigPartial({ renderLinks: true });
            apply_links(null);
            return;
        }

        const collected = collect_links(index);
        const max_depth = collected.length ? collected.at(-1)[1] : 1;
        const visible = [];
        const points = new Set([index]);
        for (const [link, depth] of collected) {
            // fade over the depth actually shown, not over MAX_DEPTH
            const t = Math.pow(
                max_depth > 1 ? (depth - 1) / (max_depth - 1) : 0,
                DEPTH_FALLOFF,
            );
            link_colors.set(mix_color(LINK_ACTIVE, LINK_FAR, t), link * 4);
            visible.push(link);
            points.add(link_pairs[link * 2]);
            points.add(link_pairs[link * 2 + 1]);
        }

        if (show_edges) {
            const highlighted = new Set(visible);
            for (let i = 0; i < link_count; i++) {
                if (!highlighted.has(i)) {
                    link_colors.set(LINK_DIM, i * 4);
                    visible.push(i);
                }
            }
        }

        graph.setConfigPartial({ renderLinks: true });
        apply_links(visible);
        return points;
    }

    function update_links() {
        paint_links(selected_index);
    }

    get_el("graph-stats").textContent =
        `${nodes.length} узлов | ${link_count} связей`;
    if (around) {
        const depth = Number(res.headers.get("X-Graph-Depth") || 0);
        const limited = res.headers.get("X-Graph-Limited") == "1";
        get_el("graph-scope-text").textContent =
            `Окружение @${focus_user}: ${depth} ${plural(depth, "колено", "колена", "колен")}` +
            (limited ? ", самые популярные" : "");
        get_el("graph-scope").hidden = false;
        get_el("graph-load-all").addEventListener("click", show_whole_graph);
    }

    function position_tooltip(client_x, client_y) {
        const rect = container.getBoundingClientRect();
        const box = tooltip.getBoundingClientRect();
        let x = client_x - rect.left + 14;
        let y = client_y - rect.top - 10;
        if (x + box.width > rect.width) {
            x = client_x - rect.left - box.width - 14;
        }
        if (y + box.height > rect.height) {
            y = rect.height - box.height - 8;
        }
        tooltip.style.left = Math.max(0, x) + "px";
        tooltip.style.top = Math.max(0, y) + "px";
    }

    function show_tooltip(index, client_x, client_y) {
        const node = nodes[index];
        const check = node.verified
            ? '<img src="/static/icons/verified.svg">'
            : "";
        tooltip.innerHTML =
            `<div class="tt-name">${escape_html(display_emoji(node.avatar))} ${escape_html(node.display_name)}${check}</div>` +
            `<div class="tt-username">@${escape_html(node.username)}</div>` +
            `<div class="tt-stats">` +
            `<span>${(node.followers || 0).toLocaleString("ru-RU")} подписчиков</span>` +
            `<span>${(node.following || 0).toLocaleString("ru-RU")} подписок</span>` +
            `</div>`;
        tooltip.hidden = false;
        position_tooltip(client_x, client_y);
    }

    // side panel of the selected user: the profile and its follows
    const panel = get_el("graph-panel");
    const panel_list = get_el("panel-list");
    const panel_more = get_el("panel-more");
    const LIST_PAGE = 50;
    let panel_kind = "followers";
    let panel_token = 0;
    let panel_node = null;
    let panel_offset = 0;

    function panel_header(node, user) {
        const banner = get_el("panel-banner");
        const has_banner = typeof user.banner == "string" && /^https?:\/\//.test(user.banner);
        banner.style.backgroundImage = has_banner
            ? `linear-gradient(to bottom, transparent, color-mix(in srgb, var(--bg) 53%, transparent)), url("${encodeURI(user.banner)}")`
            : "";
        get_el("panel-avatar").textContent = display_emoji(user.avatar || node.avatar || "?");
        const name = get_el("panel-display-name");
        name.replaceChildren(create("span", null, user.display_name ?? node.display_name));
        if (user.verified ?? node.verified) {
            name.append(verified_icon());
        }
        name.href = user.user_id ? "https://итд.com/@" + user.user_id : "https://итд.com/@" + node.username;
        get_el("panel-username").textContent = "@" + (user.username ?? node.username);
        get_el("panel-posts").href = "/ebdi/posts?" + new URLSearchParams({ user: node.username });

        const badges = get_el("panel-badges");
        badges.replaceChildren();
        if (user.exists === false) {
            badges.append(create("div", "panel-deleted", "Удален из ИТД"));
        }
        badges.hidden = !badges.children.length;
        // the top's style marks (ebdi:border:...) are not drawn here
        const bio = (user.bio || "").replace(/\s*ebdi:(?:border|art):[a-z0-9-]{1,16}/gi, "").trim();
        get_el("panel-bio").textContent = bio;
        get_el("panel-bio").hidden = !bio;

        const counts = get_el("panel-counts");
        counts.replaceChildren();
        for (const [value, label] of [
            [user.followers_count ?? node.followers, "подписчиков"],
            [user.following_count ?? node.following, "подписок"],
            [user.posts_count, "постов"],
        ]) {
            const card = create("div", "panel-count");
            card.append(create("div", "panel-count-value", value == null ? "…" : format_count(value)));
            card.append(create("div", "panel-count-label", label));
            counts.append(card);
        }

        const dates = get_el("panel-dates");
        dates.replaceChildren();
        const entries = [];
        if (user.created_at) {
            const { text, hint } = registration_text(user);
            entries.push(["Регистрация", text, hint]);
        }
        if (user.last_seen !== undefined) {
            entries.push(["Активность", LAST_SEEN[user.last_seen] ?? "Скрыто"]);
        }
        if (user.found_at) {
            entries.push(["В ЕБДИ с", long_date(user.found_at)]);
        }
        for (const [label, text, hint] of entries) {
            const row = create("div", "panel-date");
            row.append(create("span", "panel-date-label", label));
            const value = create("span", "panel-date-value", text);
            if (hint) {
                value.title = hint;
            }
            row.append(value);
            dates.append(row);
        }
    }

    function render_connection(user) {
        const inside = index_by_id.has(user.id);
        const row = create("div", "panel-user" + (inside ? "" : " panel-user-outside"));
        if (!inside) {
            row.title = "Нет в этом графе, откроется окружение пользователя";
        }
        row.append(create("span", "panel-user-avatar", display_emoji(user.avatar || "?")));
        const names = create("div", "panel-user-names");
        const name = create("div", "panel-user-name");
        name.append(create("span", null, user.display_name));
        if (user.verified) {
            name.append(verified_icon());
        }
        names.append(name, create("div", "panel-user-username", "@" + user.username));
        row.append(names);
        row.append(create("span", "panel-user-followers", format_count(user.followers_count)));
        row.addEventListener("click", () => open_in_graph(user));
        return row;
    }

    async function load_connections(token) {
        panel_more.hidden = true;
        const loading = create("div", "panel-list-note", "Загрузка...");
        panel_list.append(loading);
        const params = new URLSearchParams({ kind: panel_kind, offset: panel_offset, limit: LIST_PAGE });
        try {
            const res = await fetch(`/api/ebdi/users/${panel_node.id}/connections?${params}`);
            if (!res.ok) {
                throw new Error(`status ${res.status}`);
            }
            const data = await res.json();
            if (token != panel_token) {
                return;
            }
            loading.remove();
            // the tab counts who is in the database, the cards above keep ИТД's numbers
            const tab = get_el("panel-tabs").querySelector(`[data-kind="${panel_kind}"] span`);
            tab.textContent = format_count(data.total);
            if (!data.total) {
                panel_list.append(create("div", "panel-list-note", "Никого нет в базе ЕБДИ"));
                return;
            }
            panel_list.append(...data.users.map(render_connection));
            panel_offset += data.users.length;
            panel_more.hidden = panel_offset >= data.total;
            const expected = panel_kind == "followers" ? panel_node.followers : panel_node.following;
            if (panel_more.hidden && data.total < expected) {
                panel_list.append(
                    create("div", "panel-list-note", `Остальных ${format_count(expected - data.total)} нет в базе ЕБДИ`),
                );
            }
        } catch (error) {
            if (token == panel_token) {
                loading.textContent = "Не удалось загрузить";
            }
            console.warn("connections request failed", error);
        }
    }

    function show_connections(kind) {
        panel_kind = kind;
        panel_offset = 0;
        panel_token++;
        for (const tab of get_el("panel-tabs").children) {
            tab.classList.toggle("panel-tab-active", tab.dataset.kind == kind);
        }
        panel_list.replaceChildren();
        load_connections(panel_token);
    }

    async function open_panel(index) {
        const node = nodes[index];
        if (panel_node === node) {
            return;
        }
        panel_node = node;
        panel.hidden = false;
        for (const span of get_el("panel-tabs").querySelectorAll("span")) {
            span.textContent = "";
        }
        get_el("graph-wrap").classList.add("panel-open");
        get_el("panel-scroll").scrollTop = 0;
        // the graph already has the basics, the rest comes from the profile
        panel_header(node, {});
        show_connections(panel_kind);
        try {
            const res = await fetch(`/api/ebdi/users/${node.id}`);
            // a tab switch keeps the profile, another selection drops it
            if (res.ok && panel_node === node) {
                panel_header(node, await res.json());
            }
        } catch (error) {
            console.warn("user request failed", error);
        }
    }

    function close_panel() {
        panel_node = null;
        panel_token++;
        panel.hidden = true;
        get_el("graph-wrap").classList.remove("panel-open");
    }

    // a user from the list: selected here, or their own neighbourhood when absent
    function open_in_graph(user) {
        const index = index_by_id.get(user.id);
        if (index === undefined) {
            location.search = new URLSearchParams({ user: user.username }).toString();
            return;
        }
        focus_point(index);
    }

    function focus_point(index) {
        select_point(index);
        graph.zoomToPointByIndex(index, 500, around ? 2 : 4, false);
    }

    get_el("panel-close").addEventListener("click", () => select_point(null));
    panel_more.addEventListener("click", () => load_connections(panel_token));
    for (const tab of get_el("panel-tabs").children) {
        tab.addEventListener("click", () => {
            if (tab.dataset.kind != panel_kind) {
                show_connections(tab.dataset.kind);
            }
        });
    }

    function select_point(index) {
        selected_index = index;
        if (index === null) {
            close_panel();
        } else {
            open_panel(index);
        }
        if (index === null) {
            graph.setConfigPartial({
                highlightedPointIndices: undefined,
                highlightedLinkIndices: undefined,
                outlinedPointIndices: undefined,
            });
            update_links();
            return;
        }
        const points = paint_links(index);
        graph.setConfigPartial({
            // every user reached by the highlighted links
            highlightedPointIndices: [...points],
            outlinedPointIndices: [index],
            renderLinks: true,
        });
    }

    function on_click(index) {
        const is_background = index === undefined || index === null;
        select_point(is_background || index === selected_index ? null : index);
    }

    let loading_hidden = false;

    function hide_loading() {
        if (loading_hidden) {
            return;
        }
        loading_hidden = true;
        progress.style.width = "100%";
        setTimeout(() => {
            loading.classList.add("fade");
            setTimeout(() => {
                loading.hidden = true;
            }, 450);
        }, 150);
        get_el("graph-search").hidden = false;
        get_el("graph-other").hidden = false;
    }

    function on_tick(alpha) {
        const done = Math.min(1, (1 - alpha) / (1 - STOP_ALPHA));
        progress.style.width = 20 + Math.round(done * 75) + "%";
        if (alpha < STOP_ALPHA) {
            // freeze the layout, cosmos stops scheduling frames once nothing moves
            // (fires onSimulationEnd, which hides the loading screen)
            graph.stop();
        }
    }

    // the user from the dialog is selected once the layout settles
    let focus_username = focus_user;

    function focus_requested_user() {
        if (!focus_username) {
            return;
        }
        const name = focus_username.toLowerCase();
        focus_username = null;
        const index = nodes.findIndex((node) => node.username?.toLowerCase() == name);
        if (index == -1) {
            return;
        }
        select_point(index);
        // the initial fit view would undo the zoom, wait until it is done
        const wait = Math.max(0, FIT_VIEW_DELAY + 100 - (performance.now() - created_at));
        setTimeout(() => {
            if (around) {
                // the neighbourhood shrinks while it settles, frame all of it again
                graph.fitView(500, 0.15);
            } else {
                graph.zoomToPointByIndex(index, 500, 4, false);
            }
        }, wait);
    }

    function on_end() {
        hide_loading();
        focus_requested_user();
    }

    let clamping_zoom = false;

    function clamp_zoom() {
        // setZoomLevel triggers onZoom again, guard against the feedback loop
        if (clamping_zoom) {
            return;
        }
        const level = graph.getZoomLevel();
        const clamped = Math.min(Math.max(level, 0.05), 8);
        if (clamped === level) {
            return;
        }
        clamping_zoom = true;
        graph.setZoomLevel(clamped, 0);
        requestAnimationFrame(() => {
            clamping_zoom = false;
        });
    }

    const created_at = performance.now();
    graph = new Graph(container, {
        spaceSize: space_size,
        backgroundColor: "#1e1c1a",
        pointDefaultColor: "#4a4744",
        pointGreyoutColor: "#2a2724",
        linkDefaultColor: "rgba(100, 90, 80, 0.35)",
        linkGreyoutOpacity: 0.08,
        renderLinks: show_edges,
        linkBlending: false,
        simulationRepulsion: 0.8,
        simulationGravity: 0.25,
        simulationLinkSpring: 0.03,
        simulationLinkDistance: 80,
        simulationFriction: 0.9,
        // a neighbourhood is small, it settles in fewer ticks
        simulationDecay: around ? 400 : 1000,
        // pushes overlapping points apart, with a small gap between their edges
        simulationCollision: 1,
        simulationCollisionPadding: 1,
        fitViewOnInit: true,
        fitViewDelay: FIT_VIEW_DELAY,
        fitViewPadding: 0.2,
        scalePointsOnZoom: true,
        enableDrag: false,
        renderHoveredPointRing: false,
        // transitions auto-pause the simulation in v3, keep snap updates instead
        transitionDuration: 0,
        linkDefaultWidth: 1.5,
        linkOpacity: 0.5,
        linkVisibilityDistanceRange: [50, 5000],
        onClick: on_click,
        onPointMouseOver: on_point_over,
        onPointMouseOut: on_point_out,
        onSimulationTick: on_tick,
        onSimulationEnd: on_end,
        onZoom: clamp_zoom,
    });

    graph.setPointPositions(positions);
    graph.setPointColors(colors);
    graph.setPointSizes(sizes);
    const link_pairs = links.subarray(0, link_count * 2);
    graph.setLinks(link_pairs);
    update_links();
    graph.render();

    let last_mouse = null;

    function on_point_over(index) {
        hovered_index = index;
        container.classList.add("hovering");
        if (selected_index === null) {
            graph.setConfigPartial({ outlinedPointIndices: [index] });
        }
        if (last_mouse) {
            show_tooltip(index, last_mouse.x, last_mouse.y);
        }
    }

    function on_point_out() {
        hovered_index = null;
        container.classList.remove("hovering");
        if (selected_index === null) {
            graph.setConfigPartial({ outlinedPointIndices: undefined });
        }
        tooltip.hidden = true;
    }

    container.addEventListener("mousemove", (event) => {
        last_mouse = { x: event.clientX, y: event.clientY };
        if (hovered_index !== null) {
            position_tooltip(event.clientX, event.clientY);
        }
    });

    function show_search_results(results) {
        search_results.hidden = false;
        const found = results.filter((user) => index_by_id.has(user.id));
        if (!found.length) {
            search_results.innerHTML =
                '<div class="search-result-text">Ничего не найдено</div>';
            return;
        }
        search_results.innerHTML = found
            .map((user) => {
                const check = user.verified
                    ? '<img src="/static/icons/verified.svg">'
                    : "";
                return `<div class="search-result" data-id="${user.id}">
                    <span class="search-result-avatar">${escape_html(display_emoji(user.avatar || "?"))}</span>
                    <div>
                        <div class="search-result-name">${escape_html(user.display_name)}${check}</div>
                        <div class="search-result-username">@${escape_html(user.username)}</div>
                    </div>
                </div>`;
            })
            .join("");

        for (const el of search_results.children) {
            el.addEventListener("click", () => {
                focus_point(index_by_id.get(Number(el.dataset.id)));
                search_input.value = "";
                search_results.hidden = true;
            });
        }
    }

    search_input.addEventListener("input", () => {
        clearTimeout(search_timer);
        const query = search_input.value.trim();
        if (!query) {
            search_results.hidden = true;
            return;
        }
        search_timer = setTimeout(async () => {
            search_results.hidden = false;
            search_results.innerHTML =
                '<div class="search-result-text">Загрузка...</div>';
            const response = await fetch(
                `/api/ebdi/users/search?query=${encodeURIComponent(query)}`,
            );
            if (!response.ok) {
                search_results.innerHTML =
                    '<div class="search-result-text">Ошибка поиска</div>';
                return;
            }
            show_search_results((await response.json()).results || []);
        }, SEARCH_DELAY);
    });

    search_input.addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
            search_input.value = "";
            search_results.hidden = true;
        }
    });

    get_el("graph-edges").checked = false;
    get_el("graph-edges").addEventListener("click", () => {
        show_edges = !show_edges;
        update_links();
    });

    document.addEventListener("keydown", (event) => {
        if (event.key === "Escape" && selected_index !== null) {
            select_point(null);
        }
    });

    document.addEventListener("click", (event) => {
        if (!get_el("graph-search").contains(event.target)) {
            search_results.hidden = true;
        }
    });
})();
