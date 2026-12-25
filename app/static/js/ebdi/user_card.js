// the user card shared by the dialog of the top and the side panel of the graph:
// markup in templates/ebdi/components/user_card.html, styles in css/ebdi/user_card.css
const ebdi_user_card = (() => {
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

    // the graph page has no settings, user styles stay on there
    function user_styles_on() {
        return window.ebdi_settings?.values.user_styles ?? true;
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
        if (!bio || !user_styles_on()) return;
        for (const [, slot, raw] of bio.matchAll(STYLE_RE)) {
            const value = raw.toLowerCase();
            if (slot == "border" && BORDERS.has(value))
                node.dataset.border = value;
            if (slot == "art" && ARTS.has(value)) node.dataset.art = value;
        }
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
            return {
                text: month,
                hint: "ИТД показывает только месяц регистрации",
            };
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

    function render_header(root, user) {
        const banner = root.querySelector(".card-banner");
        const has_banner =
            typeof user.banner == "string" && /^https?:\/\//.test(user.banner);
        banner.style.backgroundImage = has_banner
            ? `linear-gradient(to bottom, transparent, color-mix(in srgb, var(--bg) 53%, transparent)), url("${encodeURI(user.banner)}")`
            : "";

        const avatar = root.querySelector(".card-avatar");
        avatar.textContent = display_emoji(user.avatar);
        avatar.title = "Клан";

        const display_name = root.querySelector(".card-display-name");
        display_name.replaceChildren(create("span", null, user.display_name));
        const icon = render_badge_icon(user);
        if (icon) {
            display_name.appendChild(icon);
        }
        display_name.href = "https://итд.com/@" + (user.user_id ?? user.username);
        root.querySelector(".card-username").textContent = "@" + user.username;

        const badges = root.querySelector(".card-badges");
        badges.replaceChildren();

        if (user.exists == false) {
            badges.appendChild(
                create("div", "dialog-user-deleted", "Удален из ИТД"),
            );
        }
        badges.hidden = !badges.children.length;

        delete root.dataset.art;
        delete root.dataset.border;

        const bio = root.querySelector(".card-bio");
        bio.textContent = user.bio?.replace(STYLE_STRIP_RE, "").trim() ?? "";
        bio.hidden = !user.bio?.replace(STYLE_STRIP_RE, "").trim();

        apply_style(root, user.bio);
    }

    function render_dates(root, user) {
        const container = root.querySelector(".card-dates");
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

    function render(root, user) {
        render_header(root, user);
        render_dates(root, user);
    }

    function action(root, name) {
        return root.querySelector(`.dialog-action[data-action="${name}"]`);
    }

    function set_refreshing(root, on) {
        const button = action(root, "refresh");
        if (button) {
            button.classList.toggle("load", on);
            button.disabled = on;
        }
        root.querySelector(".card-status").hidden = !on;
        root.classList.toggle("refreshing", on);
    }

    // refetches the user from ИТД: the fresh user, or an error message to show
    async function refresh(user) {
        try {
            const res = await fetch(`/api/ebdi/users/${user.id}/refresh`, {
                method: "POST",
            });
            if (res.status == 429) {
                return {
                    error: "Слишком частые обновления, подождите немного",
                };
            }
            if (!res.ok) {
                return { error: `Ошибка обновления: ${res.status}` };
            }
            // the refresh response has rank and position empty (null, 0)
            const json = await res.json();
            for (const key of ["rank", "position"]) {
                if (!json[key]) {
                    delete json[key];
                }
            }
            return { user: { ...user, ...json } };
        } catch (error) {
            console.warn("user refresh failed", error);
            return { error: "Не удалось обновить данные пользователя" };
        }
    }

    return {
        normalize_emoji,
        display_emoji,
        render,
        action,
        set_refreshing,
        refresh,
        format_date,
        registration_info,
        render_badge_icon,
        apply_style,
        STYLE_STRIP_RE,
    };
})();
