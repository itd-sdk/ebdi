const PAGE_SIZE = 100;
const SEARCH_DELAY = 500;

const DEFAULT_STATE = {
    order: "followers_count",
    verified: "",
    has_itdp: "",
    clan: "",
    show_deleted: false,
};

const URL_KEYS = Object.keys(DEFAULT_STATE);
const BOOL_KEYS = ["show_deleted"];
const RADIO_FILTERS = ["verified", "has_itdp"];
const LIST_FILTERS = ["verified", "has_itdp", "clan"];
// the date column shows the date of the sort, the registration date otherwise
const DATE_HEADERS = {
    found_at: "Добавлен в ЕБДИ",
    updated_at: "Обновлён",
};

const state = {
    ...DEFAULT_STATE,
    finished: false,
    cooldown_until: 0,
    failed_offset: null,
    loaded_offsets: new Set(),
    loading: false,
    jumping: false,
};

let user_template = null;
let gap_observer = null;
let top_observer = null;
let bottom_observer = null;

const users_by_id = new Map();
let dialog_user = null;
let dialog_token = 0;
let scroll_lock_offset = 0;

function get_el(id) {
    const element = document.getElementById(id);
    if (!element) {
        console.warn(`element ${id} not found`);
    }
    return element;
}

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

function read_url_state() {
    const params = new URLSearchParams(location.search);
    for (const key of URL_KEYS) {
        if (!params.has(key)) {
            continue;
        }
        const value = params.get(key);
        state[key] = BOOL_KEYS.includes(key) ? value == "true" : value;
    }
    // links from older versions may carry sorts that no longer exist
    if (!sort_options().some((option) => option.dataset.value == state.order)) {
        state.order = DEFAULT_STATE.order;
    }
    console.info("restored state from url", location.search);
}

function write_url_state() {
    const params = new URLSearchParams();
    for (const key of URL_KEYS) {
        // strict, false == "" would drop the ascending order
        if (state[key] !== "" && state[key] !== DEFAULT_STATE[key]) {
            params.set(key, state[key]);
        }
    }
    const query = params.toString();
    history.replaceState(null, "", query ? "?" + query : location.pathname);
}

function sort_options() {
    return [...document.querySelectorAll("#sort-options [role=option]")];
}

function update_sort_controls() {
    for (const option of sort_options()) {
        const selected = option.dataset.value == state.order;
        option.setAttribute("aria-selected", selected);
        if (selected) {
            get_el("sort-value").textContent = option.textContent;
        }
    }
    const date_header = get_el("date-header");
    date_header.textContent = DATE_HEADERS[state.order] ?? "Дата регистрации";
    date_header.parentElement.dataset.order =
        state.order in DATE_HEADERS ? state.order : "created_at";
    for (const cell of get_el("rows-header").querySelectorAll(
        ".row-right > div",
    )) {
        cell.classList.toggle("sort-active", cell.dataset.order == state.order);
    }
    // narrow screens keep the sorted column and hide the rest first
    get_el("rows").dataset.order = state.order;
}

function apply_state_to_controls() {
    for (const name of RADIO_FILTERS) {
        const input = document.querySelector(
            `input[name="${name}"][value="${state[name]}"]`,
        );
        if (input) {
            input.checked = true;
        }
    }
    get_el("clan-text").textContent =
        `Клан: ${state.clan ? display_emoji(state.clan) : "Все"}`;
    if (state.clan) {
        get_el("clan-remove").hidden = false;
    }
    get_el("deleted-checkbox").checked = state.show_deleted;
    update_sort_controls();
}

function build_params(extra = {}) {
    const params = new URLSearchParams({
        order: state.order,
        ...extra,
    });
    for (const key of LIST_FILTERS) {
        if (state[key] != "") {
            params.set(key, state[key]);
        }
    }
    if (!state.show_deleted) {
        params.set("exists", true);
    }
    return params;
}

function show_loader(show) {
    const loader = get_el("list-loader");
    loader.hidden = !show;
    if (show) {
        get_el("rows").appendChild(loader);
    }
}

function hide_error() {
    get_el("list-error").hidden = true;
    state.failed_offset = null;
}

function show_error(offset, message) {
    state.failed_offset = offset;
    get_el("error-text").textContent = message;
    const error = get_el("list-error");
    error.hidden = false;
    get_el("rows").appendChild(error);
}

// share of итд, estimated by the server from its biggest clans and trending
// hashtags: итд does not publish its totals
async function load_share(kind) {
    try {
        const res = await fetch("/api/ebdi/coverage");
        if (!res.ok) {
            return;
        }
        const share = (await res.json())[kind];
        if (!share) {
            return;
        }
        const node = get_el("total-share");
        node.textContent = `~${Math.round(share.share * 100)}% от ИТД`;
        const where =
            kind == "users"
                ? `${share.sample} крупнейшим кланам: в ИТД ${format_number(share.official)} пользователей`
                : `${share.sample} трендовым хэштегам: в ИТД ${format_number(share.official)} постов`;
        node.title = `Оценка по ${where} / В ЕБДИ ${format_number(share.ours)}`;
        node.hidden = false;
    } catch (error) {
        console.warn("coverage request failed", error);
    }
}

async function fetch_count() {
    const res = await fetch("/api/ebdi/users/count");

    if (!res.ok) {
        alert(`Ошибка получения количества пользователей: ${res.stat}`);
        return;
    }
    get_el("total-objects").hidden = false;
    get_el("total-objects-value").textContent = format_number(
        (await res.json()).count,
    );
}

async function fetch_users(offset) {
    const params = build_params({ offset: offset });
    try {
        const res = await fetch("/api/ebdi/users?" + params);
        if (res.status == 429) {
            state.cooldown_until = Date.now() + 10000;
            show_error(offset, "Слишком много запросов, подождите немного");
            return null;
        }
        if (!res.ok) {
            show_error(offset, `Ошибка получения пользователей: ${res.status}`);
            return null;
        }
        const json = await res.json();
        console.info(`fetched users offset=${offset} count=${json.length}`);
        return json;
    } catch (error) {
        console.warn("users request failed", error);
        show_error(offset, "Не удалось связаться с сервером");
        return null;
    }
}

function render_place(node, user) {
    const place = node.querySelector(".row-place");
    if (user.rank == null) {
        place.textContent = "-";
        return;
    }
    place.textContent = user.rank + ".";
}

function render_badge_icon(user) {
    let src = null;
    if (user.verified && user.has_itdp) {
        src = "/static/icons/itdp_verified.svg";
    } else if (user.verified) {
        src = "/static/icons/verified.svg";
    } else if (user.has_itdp) {
        src = "/static/icons/itdp.svg";
    }
    if (!src) {
        return null;
    }
    const icon = document.createElement("img");
    icon.src = src;
    return icon;
}

function render_user(user) {
    const node = user_template.cloneNode(true);
    node.removeAttribute("id");
    node.dataset.userId = user.user_id;
    node.dataset.position = user.position;
    users_by_id.set(user.user_id, user);
    if (!user.exists) {
        node.classList.add("row-deleted");
    }
    render_place(node, user);
    node.querySelector(".row-avatar").textContent = display_emoji(user.avatar);
    const display_name = node.querySelector(".user-display-name");
    const name = document.createElement("span");
    name.textContent = user.display_name;
    display_name.textContent = "";
    display_name.appendChild(name);
    display_name.href = "https://итд.com/@" + user.user_id;
    const icon = render_badge_icon(user);
    if (icon) {
        display_name.appendChild(icon);
    }
    node.querySelector(".user-username").textContent = "@" + user.username;
    node.querySelector(".user-followers").textContent = format_number(
        user.followers_count,
    );
    node.querySelector(".user-following").textContent = format_number(
        user.following_count,
    );
    node.querySelector(".user-posts").textContent = format_number(
        user.posts_count,
    );
    const date = node.querySelector(".user-date");
    const { text, hint } = format_row_date(user);
    date.textContent = text;
    date.title = hint;
    date.classList.toggle("date-approximate", hint != "");

    apply_style(node, user?.bio);
    return node;
}

function format_row_date(user) {
    if (state.order in DATE_HEADERS) {
        // many users share a day here, the time tells them apart
        const text = new Date(user[state.order])
            .toLocaleString("ru-RU", {
                year: "numeric",
                month: "short",
                day: "numeric",
                hour: "2-digit",
                minute: "2-digit",
            })
            .replace(" г.", "");
        return { text, hint: "" };
    }
    return user.created_at
        ? registration_info(user, false)
        : { text: "-", hint: "" };
}

const BORDERS = new Set([
    "heavy",
    "rainbow",
    "underline",
    "wave",
    "shimmer",
    "corners",
    "ticket",
    "glow",
    "comet",
    "dashmove",
    "holo",
    "glitch",
    "crt",
    "ember",
    "pixel",
    "spot",
]);
const ARTS = new Set(["pswet", "nowkie", "67", "itd"]);

const STYLE_RE = /ebdi:(border|art):([a-z0-9-]{1,16})/gi;
const STYLE_STRIP_RE = /\s*ebdi:(?:border|art):[a-z0-9-]{1,16}/gi;

function apply_style(node, bio) {
    // borders and arts of the users can be turned off in the settings
    if (!bio || !ebdi_settings.values.user_styles) return;
    for (const [, slot, raw] of bio.matchAll(STYLE_RE)) {
        const value = raw.toLowerCase();
        if (slot == "border" && BORDERS.has(value)) node.dataset.border = value;
        if (slot == "art" && ARTS.has(value)) node.dataset.art = value;
    }
}

function update_gaps() {
    const container = get_el("rows");
    for (const gap of container.querySelectorAll(".row-gap")) {
        gap.remove();
    }
    const batches = [...container.querySelectorAll(".row-batch")];
    for (let i = 1; i < batches.length; i++) {
        const prev_offset = Number(batches[i - 1].dataset.offset);
        const offset = Number(batches[i].dataset.offset);
        if (offset <= prev_offset + PAGE_SIZE) {
            continue;
        }
        const gap = document.createElement("div");
        gap.className = "row row-gap";
        gap.dataset.first = prev_offset + PAGE_SIZE;
        gap.dataset.last = offset - PAGE_SIZE;
        const spinner = document.createElement("div");
        spinner.className = "loader-spinner";
        gap.appendChild(spinner);
        container.insertBefore(gap, batches[i]);
        gap_observer.observe(gap);
    }
}

function get_scroll_anchor() {
    return [...document.querySelectorAll("#rows .row-batch .row")].find(
        (node) => node.getBoundingClientRect().bottom > 0,
    );
}

function insert_batch(offset, users) {
    const container = get_el("rows");
    const batch = document.createElement("div");
    batch.className = "row-batch";
    batch.dataset.offset = offset;
    for (const user of users) {
        batch.appendChild(render_user(user));
    }
    const batches = [...container.querySelectorAll(".row-batch")];
    const next = batches.find((el) => Number(el.dataset.offset) > offset);
    // a batch inserted above the visible rows shifts them down, the first
    // visible row is kept in place instead
    const anchor = get_scroll_anchor();
    const anchor_top = anchor?.getBoundingClientRect().top;

    container.insertBefore(batch, next ?? get_el("list-loader"));
    update_gaps();

    if (anchor?.isConnected) {
        const delta = anchor.getBoundingClientRect().top - anchor_top;
        if (delta) {
            window.scrollBy({ top: delta, behavior: "instant" });
        }
    }
}

async function load_batch(offset) {
    if (offset < 0 || state.loaded_offsets.has(offset) || state.loading) {
        return;
    }
    state.loading = true;
    hide_error();
    const gap = document.querySelector(
        `.row-gap[data-first="${offset}"], .row-gap[data-last="${offset}"]`,
    );
    if (!gap) {
        show_loader(true);
    }
    const users = await fetch_users(offset);
    show_loader(false);
    state.loading = false;
    if (users == null) {
        return;
    }
    const is_last = !state.loaded_offsets.size || offset > max_loaded_offset();
    state.loaded_offsets.add(offset);
    if (is_last && users.length < PAGE_SIZE) {
        state.finished = true;
    }
    if (users.length) {
        insert_batch(offset, users);
    } else {
        update_gaps();
    }
    get_el("list-empty").hidden = Boolean(document.querySelector(".row-batch"));
}

function reset_list() {
    for (const el of document.querySelectorAll(".row-batch, .row-gap")) {
        el.remove();
    }
    users_by_id.clear();
    state.loaded_offsets.clear();
    state.finished = false;
    hide_error();
    get_el("list-empty").hidden = true;
}

async function reload() {
    write_url_state();
    reset_list();
    await load_batch(0);
}

function min_loaded_offset() {
    return Math.min(...state.loaded_offsets);
}

function max_loaded_offset() {
    return Math.max(...state.loaded_offsets);
}

function can_load() {
    return (
        !state.loading &&
        !state.jumping &&
        !get_el("user-dialog").open &&
        state.failed_offset == null &&
        state.loaded_offsets.size > 0 &&
        Date.now() >= state.cooldown_until
    );
}

// batches load well before the edge is reached, like the posts feed
const PRELOAD_MARGIN = "1200px 0px";

// an observer only reports changes, a sentinel still in range after a load
// would never fire again, so it is observed anew
function recheck(observer, target) {
    observer.unobserve(target);
    observer.observe(target);
}

// loads skipped while a jump or the dialog blocked them are picked up again
function recheck_all() {
    for (const gap of document.querySelectorAll(".row-gap")) {
        recheck(gap_observer, gap);
    }
    recheck(top_observer, get_el("sentinel-top"));
    recheck(bottom_observer, get_el("sentinel-bottom"));
}

function init_infinite_scroll() {
    gap_observer = new IntersectionObserver(
        async (entries) => {
            for (const entry of entries) {
                if (!entry.isIntersecting || !can_load()) {
                    continue;
                }
                // the end of the gap next to the visible rows is filled, so
                // the gap moves away instead of staying in view
                const above =
                    entry.boundingClientRect.top < window.innerHeight / 2;
                const { first, last } = entry.target.dataset;
                await load_batch(Number(above ? last : first));
            }
        },
        { rootMargin: PRELOAD_MARGIN },
    );
    const bottom = get_el("sentinel-bottom");
    bottom_observer = new IntersectionObserver(
        async (entries) => {
            if (!entries.some((entry) => entry.isIntersecting)) {
                return;
            }
            if (!can_load() || state.finished) {
                return;
            }
            await load_batch(max_loaded_offset() + PAGE_SIZE);
            recheck(bottom_observer, bottom);
        },
        { rootMargin: PRELOAD_MARGIN },
    );
    bottom_observer.observe(bottom);
    const top = get_el("sentinel-top");
    top_observer = new IntersectionObserver(
        async (entries) => {
            if (!entries.some((entry) => entry.isIntersecting)) {
                return;
            }
            if (!can_load() || min_loaded_offset() == 0) {
                return;
            }
            await load_batch(min_loaded_offset() - PAGE_SIZE);
            recheck(top_observer, top);
        },
        { rootMargin: PRELOAD_MARGIN },
    );
    top_observer.observe(top);
}

let search_timer = null;
let last_query = "";

function hide_candidates() {
    const candidates = get_el("search-candidates");
    candidates.hidden = true;
    candidates.replaceChildren();
}

function render_candidates(users) {
    const candidates = get_el("search-candidates");
    candidates.replaceChildren();
    if (!users.length) {
        const empty = document.createElement("div");
        empty.className = "search-candidate search-candidate-empty";
        empty.textContent = "Ничего не найдено";
        candidates.appendChild(empty);
    }
    for (const user of users) {
        const item = document.createElement("div");
        item.className = "search-candidate";
        const avatar = document.createElement("div");
        avatar.className = "search-candidate-avatar";
        avatar.textContent = user.avatar;
        const name = document.createElement("div");
        name.className = "search-candidate-name";
        name.textContent = user.display_name;
        const username = document.createElement("div");
        username.className = "search-candidate-username";
        username.textContent = "@" + user.username;
        const place = document.createElement("div");
        place.className = "search-candidate-place";
        place.textContent = user.rank != null ? "#" + user.rank : "удалён";
        item.append(avatar, name, username, place);
        item.addEventListener("click", () => jump_to_user(user));
        candidates.appendChild(item);
    }
    candidates.hidden = false;
}

async function fetch_candidates(query) {
    const params = new URLSearchParams({
        query: query,
        order: state.order,
    });
    try {
        const res = await fetch("/api/ebdi/users/search?" + params);
        if (!res.ok) {
            console.warn(`search request failed status=${res.status}`);
            return;
        }
        const json = await res.json();
        render_candidates(json.results);
    } catch (error) {
        console.warn("search request failed", error);
    }
}

function on_search_input(event) {
    clearTimeout(search_timer);
    const query = event.target.value.trim();
    if (!query) {
        last_query = "";
        hide_candidates();
        return;
    }
    if (query == last_query) {
        return;
    }
    search_timer = setTimeout(() => {
        last_query = query;
        fetch_candidates(query);
    }, SEARCH_DELAY);
}

function find_user_node(user_id) {
    return document.querySelector(`.row[data-user-id="${user_id}"]`);
}

function page_offset(place) {
    return Math.max(Math.floor((place - 1) / PAGE_SIZE) * PAGE_SIZE, 0);
}

function has_active_filters() {
    return LIST_FILTERS.some((key) => state[key] != DEFAULT_STATE[key]);
}

function clear_filters() {
    for (const key of LIST_FILTERS) {
        state[key] = DEFAULT_STATE[key];
    }
    apply_state_to_controls();
    write_url_state();
}

async function wait_loading() {
    while (state.loading) {
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
}

function scroll_end() {
    return new Promise((resolve) => {
        const done = () => {
            clearTimeout(timer);
            window.removeEventListener("scrollend", done);
            resolve();
        };
        // scrollend is missing in older browsers and does not fire when
        // the row is already in place
        const timer = setTimeout(done, 1500);
        window.addEventListener("scrollend", done);
    });
}

async function jump_to_user(user) {
    hide_candidates();
    let needs_reset = has_active_filters();
    if (needs_reset) {
        clear_filters();
    }
    if (user.rank == null && !state.show_deleted) {
        state.show_deleted = true;
        get_el("deleted-checkbox").checked = true;
        write_url_state();
        needs_reset = true;
    }
    if (needs_reset) {
        reset_list();
    }
    await wait_loading();
    const place = state.show_deleted ? user.position : user.rank;
    for (const offset of [
        page_offset(place),
        page_offset(place) + PAGE_SIZE,
        page_offset(place) - PAGE_SIZE,
    ]) {
        await load_batch(offset);
        if (find_user_node(user.user_id)) {
            break;
        }
    }
    const node = find_user_node(user.user_id);
    if (!node) {
        console.warn(`user ${user.user_id} not found in loaded batches`);
        alert("Ошибка: пользователь не найден");
        return;
    }
    state.jumping = true;
    node.scrollIntoView({ behavior: "smooth", block: "center" });
    await scroll_end();
    state.jumping = false;
    recheck_all();
    node.classList.add("row-highlighted");
    setTimeout(() => node.classList.remove("row-highlighted"), 3000);
}

function format_number(value) {
    return ebdi_settings.format_count(value);
}

function format_date(value) {
    if (value == null || value == undefined || value == "") {
        return null;
    }
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
        return String(value);
    }
    return date
        .toLocaleString("ru-RU", {
            year: "numeric",
            month: "long",
            day: "numeric",
            hour: "2-digit",
            minute: "2-digit",
        })
        .replace(" г.", "");
}

// итд lost the exact registration time of most users, only the month is
// kept and the time is set to noon of the 1st in UTC
function registration_month(value) {
    const date = new Date(value);
    let year, month;
    if (
        date.getUTCDate() == 1 &&
        date.getUTCHours() == 12 &&
        date.getUTCMinutes() == 0 &&
        date.getUTCSeconds() == 0 &&
        date.getUTCMilliseconds() == 0
    ) {
        [year, month] = [date.getUTCFullYear(), date.getUTCMonth()];
    } else {
        // the same placeholder stored as the server's local time
        const match = /^(\d{4})-(\d{2})-01T12:00:00(\.0+)?([+-]|Z|$)/.exec(
            value,
        );
        if (!match) {
            return null;
        }
        [year, month] = [Number(match[1]), Number(match[2]) - 1];
    }
    return new Date(Date.UTC(year, month, 15))
        .toLocaleString("ru-RU", {
            year: "numeric",
            month: "long",
            timeZone: "UTC",
        })
        .replace(" г.", "");
}

// the first trace of the user the server took the day from
const REGISTRATION_TRACES = {
    post: "первому посту",
    comment: "первому комментарию",
    history: "первой записи в истории профиля",
    found: "дате добавления в ЕБДИ",
};

// the registration date to show, approximate ones carry a hint why
function registration_info(user, with_time = true) {
    const month = registration_month(user.created_at);
    if (!month) {
        const text = with_time
            ? format_date(user.created_at)
            : new Date(user.created_at)
                  .toLocaleString("ru-RU", {
                      year: "numeric",
                      month: "long",
                      day: "numeric",
                  })
                  .replace(" г.", "");
        return { text, hint: "" };
    }
    if (!user.registered_approx) {
        return { text: month, hint: "ИТД показывает только месяц регистрации" };
    }
    // a plain date, read in UTC so no time zone moves the day
    const day = new Date(user.registered_approx + "T00:00:00Z")
        .toLocaleString("ru-RU", {
            year: "numeric",
            month: "long",
            day: "numeric",
            timeZone: "UTC",
        })
        .replace(" г.", "");
    return {
        text: "~" + day,
        hint:
            `Примерная дата по ${REGISTRATION_TRACES[user.registered_approx_by]}, ` +
            `регистрация была в этот день или раньше / ИТД показывает только месяц: ${month}`,
    };
}

function create(tag, class_name, text) {
    const node = document.createElement(tag);
    if (class_name) {
        node.className = class_name;
    }
    if (text != undefined) {
        node.textContent = text;
    }
    return node;
}

function show_dialog_error(message) {
    // const error = get_el("dialog-error");
    // error.textContent = message;
    // error.hidden = !message;
    console.error(message);
    alert(message);
}

function render_dialog_header(user) {
    const banner = get_el("dialog-banner");
    const has_banner =
        typeof user.banner == "string" && /^https?:\/\//.test(user.banner);
    banner.style.backgroundImage = has_banner
        ? `linear-gradient(to bottom, transparent, color-mix(in srgb, var(--bg) 53%, transparent)), url("${encodeURI(user.banner)}")`
        : "";

    const avatar = get_el("dialog-avatar");
    avatar.textContent = display_emoji(user.avatar);
    avatar.title = "Клан";

    const display_name = get_el("dialog-display-name");
    display_name.replaceChildren(create("span", null, user.display_name));
    const icon = render_badge_icon(user);
    if (icon) {
        display_name.appendChild(icon);
    }
    display_name.href = "https://итд.com/@" + user.user_id;
    get_el("dialog-username").textContent = "@" + user.username;

    const badges = get_el("dialog-badges");
    badges.replaceChildren();

    if (user.exists == false) {
        badges.appendChild(
            create("div", "dialog-user-deleted", "Удален из ИТД"),
        );
    }
    badges.hidden = !badges.children.length;

    const dialog = get_el("user-dialog");
    delete dialog.dataset.art;
    delete dialog.dataset.border;

    const bio = get_el("dialog-bio");
    bio.textContent = user.bio?.replace(STYLE_STRIP_RE, "").trim() ?? "";
    bio.hidden = !user.bio?.replace(STYLE_STRIP_RE, "").trim();

    apply_style(dialog, user.bio);
}

function render_gap(label, amount) {
    const line = create("div");
    line.append(label + ": ");
    line.append(create("b", null, "+" + format_number(Math.max(1, amount))));
    return line;
}

function render_rank_card(label, rank, href) {
    const card = create("div", "rank-card");
    if (href) {
        // an empty link over the card, the text keeps its own colors
        const cover = create("a", "rank-card-cover");
        cover.href = href;
        cover.title = `${label} пользователя`;
        card.append(cover);
        card.classList.add("rank-card-link");
    }

    const head = create("div", "rank-head");
    head.append(create("div", "rank-label", label));
    head.append(
        create(
            "div",
            "rank-place",
            rank.place == null ? "-" : `#${rank.place}`,
        ),
    );
    card.append(head);
    card.append(create("div", "rank-value", format_number(rank.total)));
    card.append(create("div", "rank-bar"));

    const gaps = create("div", "rank-gaps");
    if (rank.place == 1) {
        gaps.append(create("div", "gap-done", "Первое место"));
    } else if (rank.to_next) {
        gaps.append(render_gap("До следующего места", rank.to_next));
    }
    if (rank.place != null && rank.to_top_100 == null) {
        gaps.append(create("div", "gap-done", `В топ-100`));
    } else if (rank.to_top_100 != null) {
        gaps.append(render_gap(`До топ-100`, rank.to_top_100));
    }
    card.append(gaps);
    return card;
}

function render_dialog_ranks(ranks, user) {
    const container = get_el("dialog-ranks");
    container.append(render_rank_card("Подписчики", ranks.followers));
    container.append(render_rank_card("Подписки", ranks.following));
    container.append(
        render_rank_card(
            "Посты",
            ranks.posts,
            "/ebdi/posts?" + new URLSearchParams({ user: user.username }),
        ),
    );
}

function render_dialog_dates(user) {
    const container = get_el("dialog-dates");
    container.replaceChildren();
    for (const entry of [
        { field: "created_at", label: "Дата регистрации" },
        { field: "last_seen", label: "Последняя активность" },
        { field: "found_at", label: "Добавлен в ЕБДИ" },
        { field: "updated_at", label: "Последняя синхронизация с ИТД" },
    ]) {
        if (!user[entry.field]) {
            continue;
        }
        let value;
        let hint = "";
        if (entry.field == "last_seen") {
            if (
                ["recently", "minutes", "hours", "just_now"].includes(
                    user[entry.field],
                )
            ) {
                value = "~1 день назад";
            } else if (user[entry.field] == "this_week") {
                value = "~7 дней назад";
            } else if (user[entry.field] == "this_month") {
                value = "~30 дней назад";
            } else if (user[entry.field] == "long_ago") {
                value = "Давно";
            } else {
                value = "Скрыто";
            }
        } else if (entry.field == "created_at") {
            ({ text: value, hint } = registration_info(user));
        } else {
            value = format_date(user[entry.field]);
            if (!value) {
                console.warn(
                    `failed to format date ${user[entry.field]} field=${entry.field}`,
                );
            }
        }
        const item = create("div", "dialog-date");
        item.append(create("div", "dialog-date-label", entry.label));
        const value_node = create("div", "dialog-date-value", value);
        if (hint) {
            value_node.title = hint;
            value_node.classList.add("date-approximate");
        }
        item.append(value_node);
        container.append(item);
    }
}

function render_dialog(user) {
    render_dialog_header(user);
    render_dialog_dates(user);
}

async function load_dialog_ranks(user, token) {
    const loader = get_el("dialog-ranks-loader-container");
    loader.hidden = false;
    get_el("dialog-ranks").replaceChildren();
    try {
        const res = await fetch(`/api/ebdi/users/${user.id}/ranks`);
        if (!res.ok) {
            throw new Error(`status ${res.status}`);
        }
        const json = await res.json();
        if (token != dialog_token) {
            return;
        }
        render_dialog_ranks(json, user);
    } catch (error) {
        console.warn("ranks request failed", error);
        if (token == dialog_token) {
            show_dialog_error("Не удалось загрузить места в рейтинге");
        }
    } finally {
        loader.hidden = true;
    }
}

// chart.js is only needed in the dialog, so it is loaded on the first open
const CHART_SCRIPTS = [
    "https://cdn.jsdelivr.net/npm/chart.js@4",
    "https://cdn.jsdelivr.net/npm/luxon@3",
    "https://cdn.jsdelivr.net/npm/chartjs-adapter-luxon@1",
];
const HISTORY_SERIES = [
    {
        field: "followers",
        label: "Подписчики",
        color: "#ed6a2d",
        hidden: false,
    },
    {
        field: "following",
        label: "Подписки",
        color: "--text-warm",
        hidden: true,
    },
    { field: "posts", label: "Посты", color: "#88B369", hidden: true },
];
let chart_scripts = null;
let history_chart = null;
// backups were rare before, a longer gap between points has no data behind it
const HISTORY_GAP = 14 * 24 * 3600 * 1000;
const MONTH = 30 * 24 * 3600 * 1000;
const DEFAULT_HISTORY_MONTHS = 3;

const GAP_COLOR = "--text-faint";

function is_gap(context) {
    return context.p1.parsed.x - context.p0.parsed.x > HISTORY_GAP;
}

function signed_number(value) {
    const sign = value > 0 ? "+" : value < 0 ? "−" : "±";
    return sign + format_number(Math.abs(value));
}

// a gap has no points to hover, the change across it is written over its middle
const gap_labels = {
    id: "gap_labels",
    afterDatasetsDraw(chart) {
        const { ctx, chartArea } = chart;
        ctx.save();
        ctx.beginPath();
        ctx.rect(
            chartArea.left,
            chartArea.top,
            chartArea.width,
            chartArea.height,
        );
        ctx.clip();
        ctx.font = "12px Jost";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        chart.data.datasets.forEach((dataset, index) => {
            if (!chart.isDatasetVisible(index)) {
                return;
            }
            const elements = chart.getDatasetMeta(index).data;
            for (let i = 1; i < dataset.data.length; i++) {
                const [from, to] = [dataset.data[i - 1], dataset.data[i]];
                if (to.x - from.x <= HISTORY_GAP) {
                    continue;
                }
                const x = (elements[i - 1].x + elements[i].x) / 2;
                const middle = (elements[i - 1].y + elements[i].y) / 2;
                // above the line, below it when the top of the chart is too close
                const y =
                    middle - 12 < chartArea.top + 10
                        ? middle + 12
                        : middle - 12;
                if (x < chartArea.left || x > chartArea.right) {
                    continue;
                }
                const text = signed_number(to.y - from.y);
                const width = ctx.measureText(text).width + 10;
                ctx.fillStyle = chart_color("--bg");
                ctx.fillRect(x - width / 2, y - 9, width, 18);
                ctx.fillStyle = dataset.borderColor;
                ctx.fillText(text, x, y);
            }
        });
        ctx.restore();
    },
};

// the time before the point back to the previous one, when there was no data
function gap_before(points, index) {
    if (index == 0) {
        return null;
    }
    const previous = new Date(points[index - 1].t).getTime();
    const current = new Date(points[index].t).getTime();
    return current - previous > HISTORY_GAP ? points[index - 1].t : null;
}

function set_history_range(months) {
    if (!history_chart) {
        return;
    }
    const x = history_chart.options.scales.x;
    x.min = months ? Date.now() - months * MONTH : undefined;
    history_chart.update();
    for (const tab of document.querySelectorAll(".history-range-tab")) {
        tab.classList.toggle(
            "history-range-active",
            Number(tab.dataset.months) == months,
        );
    }
}

// a color or the name of a theme variable, the chart is drawn on a canvas
function chart_color(color) {
    return color.startsWith("--") ? ebdi_settings.css_var(color) : color;
}

function load_script(src) {
    return new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = src;
        script.onload = resolve;
        script.onerror = reject;
        document.head.append(script);
    });
}

function load_chart_scripts() {
    // the luxon adapter registers itself on Chart, so the order matters
    chart_scripts ??= CHART_SCRIPTS.reduce(
        (previous, src) => previous.then(() => load_script(src)),
        Promise.resolve(),
    );
    return chart_scripts;
}

function render_dialog_history(history, user) {
    const notes = [];
    if (history.deleted_between) {
        const [after, before] = history.deleted_between;
        notes.push(
            after
                ? `Удален из ИТД примерно между ${format_date(after)} и ${format_date(before)}`
                : `Удален из ИТД до ${format_date(before)}`,
        );
    }
    const points = [...history.points];
    // an account starts empty: registration is the first point of every line
    // an approximate day is a plain date, its midnight in the local time
    const registered_at = user.registered_approx
        ? user.registered_approx + "T00:00:00"
        : user.created_at;
    const registered = Date.parse(registered_at);
    if (registered && points.length && registered < Date.parse(points[0].t)) {
        points.unshift({
            t: registered_at,
            followers: 0,
            following: 0,
            posts: 0,
            exists: true,
            registration: true,
        });
    }
    if (points.length < 2) {
        notes.push("Изменений пока не было");
    }
    const note = get_el("dialog-history-note");
    note.textContent = notes.join(". ");
    note.hidden = !notes.length;

    const chart_box = get_el("dialog-history-chart");
    chart_box.hidden = points.length < 2;
    const range = get_el("dialog-history-range");
    range.hidden = true;
    if (chart_box.hidden) {
        return;
    }
    Chart.defaults.font.family = "Jost";
    history_chart = new Chart(get_el("dialog-history-canvas"), {
        type: "line",
        plugins: [gap_labels],
        data: {
            datasets: HISTORY_SERIES.map((series) => ({
                label: series.label,
                data: points.map((point) => ({
                    x: new Date(point.t).getTime(),
                    y: point[series.field],
                })),
                borderColor: chart_color(series.color),
                backgroundColor: chart_color(series.color),
                hidden: series.hidden,
                borderWidth: 2,
                pointRadius: 2,
                segment: {
                    borderDash: (context) =>
                        is_gap(context) ? [5, 5] : undefined,
                    borderColor: (context) =>
                        is_gap(context) ? chart_color(GAP_COLOR) : undefined,
                },
            })),
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            animation: false,
            interaction: { mode: "nearest", axis: "x", intersect: false },
            plugins: {
                legend: {
                    labels: {
                        color: chart_color("--text-muted"),
                        usePointStyle: true,
                        pointStyle: "dash",
                    },
                    // the series toggle on click, the cursor says so
                    onHover: (event) => {
                        event.native.target.style.cursor = "pointer";
                    },
                    onLeave: (event) => {
                        event.native.target.style.cursor = "";
                    },
                },
                tooltip: {
                    callbacks: {
                        title: (items) => {
                            const point = points[items[0].dataIndex];
                            return point.registration
                                ? `Регистрация, ${registration_info(user).text}`
                                : format_date(items[0].parsed.x);
                        },
                        footer: (items) => {
                            const since = gap_before(
                                points,
                                items[0].dataIndex,
                            );
                            return "";
                        },
                    },
                },
            },
            scales: {
                x: {
                    type: "time",
                    max: Date.now(),
                    adapters: { date: { locale: "ru" } },
                    grid: { color: chart_color("--chart-grid") },
                    ticks: {
                        color: chart_color("--text-muted"),
                        maxRotation: 0,
                        autoSkipPadding: 20,
                    },
                },
                y: {
                    grid: { color: chart_color("--chart-grid") },
                    ticks: { color: chart_color("--text-muted"), precision: 0 },
                },
            },
        },
    });
    // the dense recent data is shown first when the history reaches further back
    const span = Date.now() - new Date(points[0].t).getTime();
    if (span > DEFAULT_HISTORY_MONTHS * MONTH) {
        range.hidden = false;
        set_history_range(DEFAULT_HISTORY_MONTHS);
    }
}

const PROFILE_CHANGED = {
    username: "Изменён ник",
    display_name: "Изменено имя",
    bio: "Изменено био",
    banner: "Изменён баннер",
};
const PROFILE_REMOVED = { bio: "Удалено био", banner: "Удалён баннер" };

function banner_background(url) {
    return typeof url == "string" && /^https?:\/\//.test(url)
        ? `linear-gradient(to bottom, #1e1c1a00, #1e1c1a88), url("${encodeURI(url)}")`
        : "";
}

function short_date(value) {
    const date = new Date(value);
    const pad = (number) => String(number).padStart(2, "0");
    return `${pad(date.getDate())}.${pad(date.getMonth() + 1)}.${date.getFullYear()}`;
}

function clean_bio(bio) {
    return bio?.replace(STYLE_STRIP_RE, "").trim() ?? "";
}

function render_profile_change({ field, old, new: value }) {
    const line = create("div", "profile-change");
    if (field == "bio" || field == "banner") {
        const empty =
            field == "bio" ? !clean_bio(value) : !banner_background(value);
        if (empty) {
            line.append(PROFILE_REMOVED[field]);
            return line;
        }
        line.append(`${PROFILE_CHANGED[field]}:`);
        if (field == "bio") {
            line.append(create("div", "profile-change-bio", clean_bio(value)));
        } else {
            const image = create("img", "profile-change-banner");
            image.src = value;
            image.loading = "lazy";
            image.alt = "Баннер";
            line.append(image);
        }
        return line;
    }
    const shown = (text) => (field == "username" ? "@" + text : text);
    line.append(`${PROFILE_CHANGED[field]}: `);
    if (old) {
        line.append(create("span", "profile-change-old", shown(old)), " -> ");
    }
    line.append(create("b", null, shown(value ?? "")));
    return line;
}

// the same layout as the head of the user dialog, from the first record
function render_profile_initial(initial) {
    const box = create("div", "profile-initial-card");
    const banner = create("div", "profile-initial-banner");
    banner.style.backgroundImage = banner_background(initial.banner);
    const identity = create("div", "profile-initial-identity");
    identity.append(
        create(
            "div",
            "profile-initial-avatar",
            display_emoji(initial.avatar ?? "?"),
        ),
    );
    const names = create("div", "profile-initial-names");
    names.append(
        create(
            "div",
            "profile-initial-display-name",
            initial.display_name ?? "",
        ),
        create(
            "div",
            "profile-initial-username",
            "@" + (initial.username ?? ""),
        ),
    );
    identity.append(names);
    box.append(banner, identity);
    if (clean_bio(initial.bio)) {
        box.append(
            create("div", "profile-initial-bio", clean_bio(initial.bio)),
        );
    }
    const counters = create("div", "profile-initial-counters");
    for (const [field, label] of [
        ["followers", "Подписчики"],
        ["following", "Подписки"],
        ["posts", "Посты"],
    ]) {
        if (initial[field] == null) {
            continue;
        }
        const item = create("div", "profile-initial-counter");
        item.append(
            create("b", null, format_number(initial[field])),
            create("span", null, label),
        );
        counters.append(item);
    }
    if (counters.children.length) {
        box.append(counters);
    }
    return box;
}

async function open_profile_dialog() {
    const user = dialog_user;
    if (!user) {
        return;
    }
    const dialog = get_el("profile-dialog");
    const timeline = get_el("profile-timeline");
    const initial = get_el("profile-initial");
    timeline.replaceChildren();
    initial.replaceChildren();
    get_el("profile-initial-date").textContent = "";
    get_el("profile-dialog-empty").hidden = true;
    get_el("profile-dialog-loader").hidden = false;
    dialog.showModal();
    get_el("profile-dialog-scroll").scrollTop = 0;
    try {
        const res = await fetch(`/api/ebdi/users/${user.id}/profile-history`);
        if (!res.ok) {
            throw new Error(`status ${res.status}`);
        }
        const json = await res.json();
        if (dialog_user != user) {
            return;
        }
        for (const event of json.events) {
            const item = create("div", "profile-event");
            item.append(
                create("div", "profile-event-circle"),
                create("div", "profile-event-date", `[${short_date(event.t)}]`),
                ...event.changes.map(render_profile_change),
            );
            timeline.append(item);
        }
        get_el("profile-dialog-empty").hidden = json.events.length > 0;
        get_el("profile-initial-date").textContent =
            `[${short_date(json.initial.t)}]`;
        initial.append(render_profile_initial(json.initial));
    } catch (error) {
        console.warn("profile history request failed", error);
        alert("Не удалось загрузить историю профиля");
        dialog.close();
    } finally {
        get_el("profile-dialog-loader").hidden = true;
    }
}

async function load_dialog_history(user, token) {
    history_chart?.destroy();
    history_chart = null;
    get_el("dialog-history-chart").hidden = true;
    get_el("dialog-history-note").hidden = true;
    try {
        const [res] = await Promise.all([
            fetch(`/api/ebdi/users/${user.id}/history`),
            load_chart_scripts(),
        ]);
        if (!res.ok) {
            throw new Error(`status ${res.status}`);
        }
        const json = await res.json();
        if (token != dialog_token) {
            return;
        }
        render_dialog_history(json, user);
    } catch (error) {
        console.warn("history request failed", error);
        if (token == dialog_token) {
            const note = get_el("dialog-history-note");
            note.textContent = "Не удалось загрузить историю";
            note.hidden = false;
        }
    }
}

// body overflow would reset the scroll position, so the page is pinned instead
function lock_scroll() {
    scroll_lock_offset = window.scrollY;
    const scrollbar = window.innerWidth - document.documentElement.clientWidth;
    document.body.style.position = "fixed";
    document.body.style.top = `-${scroll_lock_offset}px`;
    document.body.style.left = "0";
    document.body.style.right = "0";
    if (scrollbar > 0) {
        document.body.style.paddingRight = `${scrollbar}px`;
    }
}

function unlock_scroll() {
    document.body.style.position = "";
    document.body.style.top = "";
    document.body.style.left = "";
    document.body.style.right = "";
    document.body.style.paddingRight = "";
    window.scrollTo({ top: scroll_lock_offset, behavior: "instant" });
}

function open_user_dialog(user) {
    if (!user) {
        return;
    }
    dialog_token += 1;
    dialog_user = user;
    render_dialog(user);
    const dialog = get_el("user-dialog");
    if (!dialog.open) {
        lock_scroll();
        dialog.showModal();
    }
    get_el("dialog-scroll").scrollTop = 0;
    load_dialog_ranks(user, dialog_token);
    load_dialog_history(user, dialog_token);
}

function close_user_dialog() {
    dialog_token += 1;
    const dialog = get_el("user-dialog");
    if (dialog.open) {
        dialog.close();
    }
}
function set_refreshing(on) {
    const button = get_el("dialog-refresh");
    button.classList.toggle("load", on);
    button.disabled = on;
    get_el("dialog-status").hidden = !on;
    get_el("user-dialog").classList.toggle("refreshing", on);
}

function update_row(user) {
    const node = find_user_node(user.user_id);
    if (node) {
        node.replaceWith(render_user(user));
    }
}

async function refresh_dialog_user() {
    const user = dialog_user;
    const token = dialog_token;
    if (!user) {
        return;
    }
    set_refreshing(true);
    try {
        const res = await fetch(`/api/ebdi/users/${user.id}/refresh`, {
            method: "POST",
        });
        if (res.status == 429) {
            if (token == dialog_token) {
                show_dialog_error(
                    "Слишком частые обновления, подождите немного",
                );
            }
            return;
        }
        if (!res.ok) {
            if (token == dialog_token) {
                show_dialog_error(`Ошибка обновления: ${res.status}`);
            }
            return;
        }
        // the refresh response has rank and position empty (null, 0), the
        // list ones stay
        const json = await res.json();
        for (const key of ["rank", "position"]) {
            if (!json[key]) {
                delete json[key];
            }
        }
        const fresh = { ...user, ...json };
        users_by_id.set(fresh.user_id, fresh);
        update_row(fresh);

        if (token != dialog_token) {
            return;
        }
        dialog_user = fresh;
        render_dialog(fresh);
        await load_dialog_ranks(fresh, token);
    } catch (error) {
        console.warn("user refresh failed", error);
        alert("Не удалось обновить данные пользователя");
    } finally {
        set_refreshing(false);
    }
}

async function download_dialog_card() {
    const button = get_el("dialog-download");
    button.classList.add("load");
    button.disabled = true;
    try {
        const res = await fetch(`/api/ebdi/users/${dialog_user.id}/card`);
        if (!res.ok) {
            show_dialog_error(`Ошибка получения карточки: ${res.status}`);
            return;
        }
        const json = await res.json();
        const url = typeof json == "string" ? json : json.url;
        if (!url) {
            show_dialog_error("Сервер не вернул ссылку на карточку");
            return;
        }
        const link = document.createElement("a");
        link.href = url;
        link.download = dialog_user.username + ".png";
        link.target = "_blank";
        link.rel = "noopener";
        document.body.appendChild(link);
        link.click();
        link.remove();
    } catch (error) {
        console.warn("card request failed", error);
        show_dialog_error("Не удалось связаться с сервером");
    } finally {
        button.classList.remove("load");
        button.disabled = false;
    }
}

function init_user_dialog() {
    const dialog = get_el("user-dialog");
    get_el("rows").addEventListener("click", (event) => {
        if (event.target.closest("a, button")) {
            return;
        }
        const node = event.target.closest(".row[data-user-id]");
        if (node) {
            open_user_dialog(users_by_id.get(node.dataset.userId));
        }
    });
    get_el("dialog-close").addEventListener("click", close_user_dialog);
    get_el("dialog-refresh").addEventListener("click", refresh_dialog_user);
    get_el("dialog-graph").addEventListener("click", () =>
        window.open(
            "/ebdi/graph?" + new URLSearchParams({ user: dialog_user.username }),
            "_blank",
        ),
    );
    // get_el("dialog-download").addEventListener("click", download_dialog_card);
    get_el("dialog-profile-history").addEventListener(
        "click",
        open_profile_dialog,
    );
    const profile_dialog = get_el("profile-dialog");
    get_el("profile-dialog-close").addEventListener("click", () =>
        profile_dialog.close(),
    );
    profile_dialog.addEventListener("click", (event) => {
        if (event.target == profile_dialog) {
            profile_dialog.close();
        }
    });
    for (const tab of document.querySelectorAll(".history-range-tab")) {
        tab.addEventListener("click", () =>
            set_history_range(Number(tab.dataset.months)),
        );
    }
    dialog.addEventListener("click", (event) => {
        if (event.target == dialog) {
            close_user_dialog();
        }
    });
    dialog.addEventListener("close", () => {
        unlock_scroll();
        recheck_all();
    });
}

function toggle_sort_dropdown(open) {
    get_el("sort-options").hidden = !open;
    get_el("sort-button").setAttribute("aria-expanded", open);
    if (open) {
        sort_options()
            .find((option) => option.dataset.value == state.order)
            ?.focus();
    }
}

function init_sort_controls() {
    const button = get_el("sort-button");
    const list = get_el("sort-options");
    button.addEventListener("click", () => toggle_sort_dropdown(list.hidden));
    const pick = (option) => {
        toggle_sort_dropdown(false);
        button.focus();
        if (option.dataset.value != state.order) {
            state.order = option.dataset.value;
            update_sort_controls();
            reload();
        }
    };
    for (const option of sort_options()) {
        option.tabIndex = -1;
        option.addEventListener("click", () => pick(option));
    }
    list.addEventListener("keydown", (event) => {
        const options = sort_options();
        const index = options.indexOf(document.activeElement);
        if (event.key == "ArrowDown" || event.key == "ArrowUp") {
            event.preventDefault();
            const step = event.key == "ArrowDown" ? 1 : -1;
            options[(index + step + options.length) % options.length].focus();
        } else if (event.key == "Enter" || event.key == " ") {
            event.preventDefault();
            if (index >= 0) {
                pick(options[index]);
            }
        } else if (event.key == "Escape" || event.key == "Tab") {
            toggle_sort_dropdown(false);
            button.focus();
        }
    });
    document.addEventListener("click", (event) => {
        if (!get_el("sort-picker").contains(event.target)) {
            toggle_sort_dropdown(false);
        }
    });
}

function init_clan_picker() {
    const picker_box = get_el("clan-picker");
    get_el("clan-button").addEventListener("click", () => {
        picker_box.hidden = !picker_box.hidden;
    });
    document
        .querySelector("emoji-picker")
        .addEventListener("emoji-click", (event) => {
            state.clan = normalize_emoji(event.detail.unicode);
            get_el("clan-text").textContent =
                `Клан: ${state.clan ? display_emoji(state.clan) : "Все"}`;
            get_el("clan-remove").hidden = false;
            picker_box.hidden = true;
            reload();
        });

    get_el("clan-remove").addEventListener("click", () => {
        state.clan = "";
        get_el("clan-remove").hidden = true;
        get_el("clan-text").textContent = "Клан: Все";
        reload();
    });
}

function init_controls() {
    init_sort_controls();
    init_clan_picker();
    for (const name of RADIO_FILTERS) {
        for (const input of document.querySelectorAll(
            `input[name="${name}"]`,
        )) {
            input.addEventListener("change", (event) => {
                state[name] = event.target.value;
                reload();
            });
        }
    }
    get_el("deleted-checkbox").addEventListener("change", (event) => {
        state.show_deleted = event.target.checked;
        reload();
    });
    get_el("retry-button").addEventListener("click", () => {
        const offset = state.failed_offset;
        hide_error();
        load_batch(offset);
    });
    const search_input = get_el("search-input");
    search_input.addEventListener("input", on_search_input);
    document.addEventListener("click", (event) => {
        // composedPath sees through shadow DOM of emoji-picker
        const path = event.composedPath();
        if (!path.includes(get_el("search-box"))) {
            hide_candidates();
        }
        if (
            !path.includes(get_el("clan-button")) &&
            !path.includes(get_el("clan-picker")) &&
            !get_el("clan-picker").hidden
        ) {
            get_el("clan-picker").hidden = true;
        }
    });
}

// https://css-tricks.com/how-to-detect-when-a-sticky-element-gets-pinned/
function observe_controls_stick() {
    const observer = new IntersectionObserver(
        ([e]) => e.target.classList.toggle("pinned", e.intersectionRatio < 1),
        { threshold: [1] },
    );

    observer.observe(get_el("controls-box"));
}

// numbers, borders and the chart colors are drawn into the rows and the dialog
window.addEventListener("ebdi-settings", (event) => {
    if (
        ["compact_numbers", "user_styles", "theme"].includes(event.detail.key)
    ) {
        // the loaded rows are drawn anew in place, the scroll position stays
        for (const user of users_by_id.values()) {
            update_row(user);
        }
        fetch_count();
        if (dialog_user && get_el("user-dialog").open) {
            open_user_dialog(dialog_user);
        }
    }
});

document.addEventListener("DOMContentLoaded", async () => {
    user_template = get_el("user-template");
    user_template.remove();
    read_url_state();
    apply_state_to_controls();
    init_controls();
    init_user_dialog();
    init_infinite_scroll();
    observe_controls_stick();
    await load_batch(0);
    await fetch_count();
    load_share("users");
});
