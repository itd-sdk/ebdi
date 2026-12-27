// helpers shared by the ebdi pages, loaded on each of them after settings.js;
// a page takes what it needs: const { get_el, create } = ebdi_common;
const ebdi_common = (() => {
    function get_el(id) {
        const element = document.getElementById(id);
        if (!element) {
            console.warn(`element ${id} not found`);
        }
        return element;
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

    // the graph page has no settings.js
    function format_number(value) {
        return window.ebdi_settings
            ? ebdi_settings.format_count(value)
            : Number(value || 0).toLocaleString("ru-RU");
    }

    function plural(count, one, few, many) {
        const tens = count % 100;
        const units = count % 10;
        if (tens >= 11 && tens <= 14) {
            return many;
        }
        return units == 1 ? one : units >= 2 && units <= 4 ? few : many;
    }

    function show_error(message) {
        get_el("error-text").textContent = message;
        get_el("list-error").hidden = false;
    }

    function normalize_emoji(value) {
        return value.replace(/[\uFE0E\uFE0F]/g, "");
    }

    // clans are stored without variation selectors, VS16 goes right after every
    // emoji that is text by default, inside ZWJ sequences too, not at the end
    function display_emoji(value) {
        return normalize_emoji(value)
            .replace(
                /\p{Extended_Pictographic}(?!\p{Emoji_Modifier})/gu,
                (char) =>
                    /\p{Emoji_Presentation}/u.test(char)
                        ? char
                        : char + "\uFE0F",
            )
            .replace(/([0-9#*])\u20E3/g, "$1\uFE0F\u20E3");
    }

    function strip_skin_tone(value) {
        return value.replace(/[\u{1F3FB}-\u{1F3FF}]/gu, "");
    }

    // russian names of the clans by their emoji (skin tones included), null if
    // the emoji data is unreachable
    async function load_clan_names() {
        try {
            const res = await fetch(
                "https://cdn.jsdelivr.net/npm/emoji-picker-element-data@1/ru/cldr/data.json",
            );
            if (!res.ok) {
                console.warn(`emoji names request failed status=${res.status}`);
                return null;
            }
            const names = new Map();
            for (const item of await res.json()) {
                const name =
                    item.annotation.charAt(0).toUpperCase() +
                    item.annotation.slice(1);
                names.set(normalize_emoji(item.emoji), name);
                for (const skin of item.skins || []) {
                    names.set(normalize_emoji(skin.emoji), name);
                }
            }
            return names;
        } catch (error) {
            console.warn("emoji names request failed", error);
            return null;
        }
    }

    // dialogs over dialogs: the page scrolls again when the last one closes
    let scroll_locks = 0;
    let scroll_lock_offset = 0;

    function lock_scroll() {
        if (scroll_locks++) {
            return;
        }
        scroll_lock_offset = window.scrollY;
        const scrollbar =
            window.innerWidth - document.documentElement.clientWidth;
        Object.assign(document.body.style, {
            position: "fixed",
            top: `-${scroll_lock_offset}px`,
            left: "0",
            right: "0",
            paddingRight: scrollbar > 0 ? `${scrollbar}px` : "",
        });
    }

    function unlock_scroll() {
        if (scroll_locks == 0 || --scroll_locks) {
            return;
        }
        Object.assign(document.body.style, {
            position: "",
            top: "",
            left: "",
            right: "",
            paddingRight: "",
        });
        window.scrollTo({ top: scroll_lock_offset, behavior: "instant" });
    }

    function sort_options() {
        return [...document.querySelectorAll("#sort-options [role=option]")];
    }

    function observe_controls_stick() {
        const observer = new IntersectionObserver(
            ([e]) =>
                e.target.classList.toggle("pinned", e.intersectionRatio < 1),
            { threshold: [1] },
        );
        observer.observe(get_el("controls-box"));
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

    return {
        get_el,
        create,
        format_number,
        plural,
        show_error,
        normalize_emoji,
        display_emoji,
        strip_skin_tone,
        load_clan_names,
        lock_scroll,
        unlock_scroll,
        sort_options,
        observe_controls_stick,
        load_share,
    };
})();
