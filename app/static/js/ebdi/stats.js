const {
    get_el,
    format_number,
    show_error,
    normalize_emoji,
    display_emoji,
    strip_skin_tone,
    load_clan_names,
} = ebdi_common;

// theme colors are read once: a theme change reloads the page
const theme = (name) => ebdi_settings.css_var(name);
const COLORS = [
    "#ed6a2d",
    theme("--text-warm"),
    // "#565350",
    "#E05340",
    "#88B369",
    "#e3b343",
    "#4b86f3",
    "#e067ed",
    "#65b8c9",
];

const GRID = theme("--chart-grid");
const TEXT = theme("--text-muted");
const ACCENT = "#ed6a2d";

Chart.defaults.font.family = "Jost";
Chart.defaults.plugins.legend.labels.usePointStyle = true;
Chart.defaults.plugins.legend.labels.pointStyle = "dash";
Chart.defaults.plugins.tooltip.usePointStyle = true;
Chart.defaults.plugins.tooltip.caretPadding = 16;

const crosshair = {
    id: "crosshair",
    afterDatasetsDraw(chart) {
        if (!chart.scales.x) {
            return;
        }
        const active = chart.getActiveElements();
        if (!active.length) {
            return;
        }
        const { ctx, chartArea } = chart;
        const x = active[0].element.x;
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(x, chartArea.top);
        ctx.lineTo(x, chartArea.bottom);
        ctx.lineWidth = 1;
        ctx.strokeStyle = TEXT;
        ctx.setLineDash([4, 4]);
        ctx.stroke();
        ctx.restore();
    },
};

Chart.register(crosshair);

Chart.Tooltip.positioners.cursor = function (items, position) {
    if (!items.length) {
        return false;
    }
    return { x: position.x, y: position.y };
};

let clan_names = new Map();

function clan_label(clan) {
    const key = normalize_emoji(clan);
    const name = clan_names.get(key) || clan_names.get(strip_skin_tone(key));
    return name ? `${display_emoji(clan)} ${name}` : display_emoji(clan);
}

function format_month(timestamp) {
    return new Date(timestamp).toLocaleString("ru-RU", {
        year: "numeric",
        month: "long",
    });
}

function format_date(timestamp) {
    return new Date(timestamp).toLocaleString("ru-RU", {
        year: "numeric",
        month: "long",
        day: "numeric",
    });
}

function follower_bucket_label(bucket, next) {
    if (next === undefined) {
        return `${format_number(bucket)}+`;
    }
    if (next - bucket === 1) {
        return format_number(bucket);
    }
    return `${format_number(bucket)}–${format_number(next - 1)}`;
}

function ratio_bucket_label(bucket, next) {
    if (next === undefined) {
        return `${bucket}+`;
    }
    return `${bucket}–${next}`;
}

const base_options = {
    responsive: true,
    maintainAspectRatio: false,
    interaction: { intersect: false, mode: "index" },
    plugins: {
        legend: {
            labels: { color: TEXT, boxWidth: 12, font: { size: 12 } },
        },
        tooltip: {
            backgroundColor: theme("--surface"),
            borderColor: GRID,
            borderWidth: 1,
            titleColor: theme("--text-strong"),
            bodyColor: TEXT,
            padding: 10,
            position: "cursor",
            yAlign: "center",
            caretPadding: 16,
        },
    },
    scales: {
        x: {
            grid: { color: GRID },
            ticks: { color: TEXT, maxRotation: 0, autoSkipPadding: 20 },
        },
        y: {
            grid: { color: GRID },
            ticks: { color: TEXT },
        },
    },
};

// deep merge is overkill here, scales and plugins are the only nested keys
function merge_options(overrides) {
    return {
        ...base_options,
        ...overrides,
        plugins: { ...base_options.plugins, ...(overrides.plugins || {}) },
        scales: overrides.scales ?? base_options.scales,
    };
}

function render_total(data, canvas_id = "chart-total") {
    new Chart(get_el(canvas_id), {
        data: {
            labels: data.map((row) => format_month(row.month)),
            datasets: [
                {
                    type: "line",
                    data: data.map((row) => row.total),
                    borderColor: ACCENT,
                    backgroundColor: "transparent",
                    borderWidth: 2,
                    pointRadius: 0,
                    yAxisID: "y",
                    pointStyle: "line",
                },
            ],
        },
        options: merge_options({
            plugins: {
                tooltip: base_options.plugins.tooltip,
                legend: { display: false },
            },
        }),
    });
}

let registrations = null;
let registrations_chart = null;
let stats_loaded = false;

function bucket_start(date, unit) {
    const d = new Date(date);
    if (unit === "month") {
        return new Date(d.getFullYear(), d.getMonth(), 1).getTime();
    }
    if (unit === "week") {
        d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    }
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

function rollup(rows, unit, field) {
    const totals = new Map();
    for (const row of rows) {
        if (!row[field]) {
            continue;
        }
        const key = bucket_start(row.date, unit);
        totals.set(key, (totals.get(key) || 0) + row[field]);
    }
    return [...totals].sort((a, b) => a[0] - b[0]).map(([x, y]) => ({ x, y }));
}

// a line has to fall to zero on empty days, the rollup leaves them out; stacked
// lines share the range, the tooltip matches their points by index
function fill_days(points, first = points[0]?.x, last = points.at(-1)?.x) {
    if (first == undefined) {
        return points;
    }
    const by_day = new Map(points.map((point) => [point.x, point.y]));
    const days = [];
    const day = new Date(first);
    while (day.getTime() <= last) {
        days.push({ x: day.getTime(), y: by_day.get(day.getTime()) || 0 });
        day.setDate(day.getDate() + 1);
    }
    return days;
}

// days are too many for bars, they go as a line with the area under it filled;
// the stacked ones fill down to the previous line
function as_day_line(dataset, color, area, fill = "origin", range = []) {
    return {
        ...dataset,
        type: "line",
        data: fill_days(dataset.data, ...range),
        borderColor: color,
        backgroundColor: area,
        borderWidth: 2,
        pointRadius: 0,
        pointHoverRadius: 3,
        fill,
        pointStyle: "line",
    };
}

// ИТД gives only the month for newer accounts: by month every account counts,
// by day or week those go on the day of their first trace, a later one drops them
function registration_datasets(unit) {
    if (unit === "month") {
        return [
            {
                label: "Регистраций",
                data: rollup(registrations, unit, "count_all"),
                backgroundColor: ACCENT,
                pointStyle: "line",
            },
        ];
    }
    const exact = {
        label: "Точная дата",
        data: rollup(registrations, unit, "count"),
        backgroundColor: ACCENT,
        pointStyle: "rect",
    };
    const approx = {
        label: "По первому следу",
        data: rollup(registrations, unit, "count_approx"),
        backgroundColor: `${ACCENT}73`,
        pointStyle: "rect",
    };
    if (unit === "day") {
        // the first trace goes on top of the exact dates, its line is the sum
        const days = [...exact.data, ...approx.data].map((point) => point.x);
        const range = [Math.min(...days), Math.max(...days)];
        return [
            as_day_line(exact, ACCENT, `${ACCENT}40`, "origin", range),
            as_day_line(approx, `${ACCENT}80`, `${ACCENT}1a`, "-1", range),
        ];
    }
    return [exact, approx];
}

function render_registrations(unit) {
    registrations_chart?.destroy();
    registrations_chart = new Chart(get_el("chart-registrations"), {
        type: "bar",
        data: { datasets: registration_datasets(unit) },
        options: merge_options({
            plugins: {
                legend: { ...base_options.plugins.legend, display: unit !== "month" },
                tooltip: {
                    ...base_options.plugins.tooltip,
                    callbacks: {
                        title: (items) =>
                            unit === "month"
                                ? format_month(items[0].parsed.x)
                                : format_date(items[0].parsed.x),
                    },
                },
            },
            scales: {
                x: {
                    type: "time",
                    time: { unit },
                    stacked: true,
                    grid: { color: GRID },
                    ticks: {
                        color: TEXT,
                        maxRotation: 0,
                        autoSkipPadding: 20,
                    },
                },
                y: { ...base_options.scales.y, stacked: true },
            },
        }),
    });
}

function setup_tabs(id, on_select) {
    const tabs = get_el(id);
    tabs.addEventListener("click", (event) => {
        const button = event.target.closest(".chart-tab");
        if (!button || !stats_loaded) {
            return;
        }
        for (const tab of tabs.children) {
            tab.classList.toggle("chart-tab-active", tab === button);
        }
        on_select(button.dataset);
    });
}

// per-day series of posts and comments, rolled up into the selected period
const per_day = { posts: null, comments: null };
const per_day_charts = {};

function render_per_day(source, unit) {
    per_day_charts[source]?.destroy();
    const dataset = {
        label: source === "posts" ? "Постов" : "Комментариев",
        data: rollup(per_day[source], unit, "count"),
        backgroundColor: ACCENT,
        pointStyle: "line",
    };
    per_day_charts[source] = new Chart(get_el(`chart-${source}-per-day`), {
        type: "bar",
        data: {
            datasets: [
                unit === "day" ? as_day_line(dataset, ACCENT, `${ACCENT}40`) : dataset,
            ],
        },
        options: merge_options({
            plugins: {
                legend: { display: false },
                tooltip: {
                    ...base_options.plugins.tooltip,
                    callbacks: {
                        title: (items) =>
                            unit === "month"
                                ? format_month(items[0].parsed.x)
                                : format_date(items[0].parsed.x),
                    },
                },
            },
            scales: {
                x: {
                    type: "time",
                    time: { unit },
                    grid: { color: GRID },
                    ticks: { color: TEXT, maxRotation: 0, autoSkipPadding: 20 },
                },
                y: base_options.scales.y,
            },
        }),
    });
}

let words = null;

// stable pseudo-random order, so big words are spread over the cloud
function word_hash(word) {
    let hash = 0;
    for (const char of word) {
        hash = (hash * 31 + char.codePointAt(0)) | 0;
    }
    return hash;
}

function render_words(source) {
    const cloud = get_el("word-cloud");
    cloud.replaceChildren();
    const rows = words[source];
    if (!rows.length) {
        cloud.textContent = "Пока нет данных";
        return;
    }
    // log scale, otherwise a couple of top words dwarf everything else
    const counts = rows.map((row) => Math.log(row.count));
    const min = Math.min(...counts);
    const range = Math.max(...counts) - min || 1;
    const sorted = [...rows].sort(
        (a, b) => word_hash(a.word) - word_hash(b.word),
    );
    for (const row of sorted) {
        const weight = (Math.log(row.count) - min) / range;
        const node = document.createElement("span");
        node.className = "word";
        node.textContent = row.word;
        node.title = `${row.word}: ${format_number(row.count)}`;
        node.style.fontSize = `${13 + weight * 37}px`;
        node.style.fontWeight = weight > 0.6 ? 700 : weight > 0.3 ? 500 : 400;
        node.style.color =
            weight > 0.75 ? ACCENT : weight > 0.4 ? COLORS[1] : TEXT;
        cloud.append(node);
    }
}

function render_post_captures(data) {
    new Chart(get_el("chart-post-captures"), {
        type: "bar",
        data: {
            labels: data.map((row) => display_emoji(row.clan)),
            datasets: [
                {
                    label: "Постов",
                    data: data.map((row) => row.count),
                    backgroundColor: ACCENT,
                    pointStyle: "line",
                },
            ],
        },
        options: merge_options({
            plugins: {
                legend: { display: false },
                tooltip: {
                    ...base_options.plugins.tooltip,
                    callbacks: {
                        title: (items) =>
                            clan_label(data[items[0].dataIndex].clan),
                    },
                },
            },
            scales: {
                x: {
                    grid: { color: GRID },
                    // every bar keeps its emoji, chart.js would skip half of them
                    ticks: {
                        color: TEXT,
                        // narrow charts get smaller emoji so all of them fit
                        font: (context) => ({
                            size: context.chart.width < 500 ? 10 : 14,
                        }),
                        autoSkip: false,
                        maxRotation: 0,
                    },
                },
                y: {
                    grid: { color: GRID },
                    ticks: { color: TEXT },
                    title: { display: true, text: "Постов", color: TEXT },
                },
            },
        }),
    });
}

function render_followers_distribution(data) {
    new Chart(get_el("chart-followers-distribution"), {
        type: "bar",
        data: {
            labels: data.map((row, i) =>
                follower_bucket_label(row.bucket, data[i + 1]?.bucket),
            ),
            datasets: [
                {
                    label: "Пользователей",
                    data: data.map((row) => row.count),
                    backgroundColor: ACCENT,
                    pointStyle: "line",
                },
            ],
        },
        options: merge_options({
            plugins: { legend: { display: false } },
            scales: {
                x: {
                    grid: { color: GRID },
                    ticks: { color: TEXT },
                    title: { display: true, text: "Подписчиков", color: TEXT },
                },
                y: {
                    // type: "logarithmic",
                    grid: { color: GRID },
                    ticks: { color: TEXT },
                },
            },
        }),
    });
}

function linear_axis(title) {
    return {
        min: 0,
        grid: { color: GRID },
        ticks: { color: TEXT },
        title: { display: true, text: title, color: TEXT },
    };
}

function render_clans_over_time(data) {
    new Chart(get_el("chart-clans"), {
        type: "line",
        data: {
            datasets: data.map((clan, i) => ({
                label: clan_label(clan.clan),
                data: clan.points,
                borderColor: COLORS[i % COLORS.length],
                backgroundColor: "transparent",
                borderWidth: 2,
                pointRadius: 0,
                tension: 0.3,
                pointStyle: "line",
            })),
        },
        options: merge_options({
            scales: {
                x: {
                    type: "time",
                    time: { unit: "month" },
                    grid: { color: GRID },
                    ticks: { color: TEXT },
                },
                y: {
                    grid: { color: GRID },
                    ticks: { color: TEXT },
                    title: {
                        display: true,
                        text: "Регистраций",
                        color: TEXT,
                    },
                },
            },
            plugins: {
                tooltip: {
                    ...base_options.plugins.tooltip,
                    callbacks: {
                        title: (items) => format_date(items[0].parsed.x),
                    },
                },
            },
        }),
    });
}

function render_last_seen(data) {
    new Chart(get_el("chart-last-seen"), {
        type: "doughnut",
        data: {
            labels: data.map((row) => row.last_seen || "Скрыто"),
            datasets: [
                {
                    data: data.map((row) => row.count),
                    backgroundColor: data.map(
                        (_, i) => COLORS[i % COLORS.length],
                    ),
                    borderColor: theme("--bg"),
                    borderWidth: 2,
                },
            ],
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: {
                    position: "right",
                    labels: {
                        color: TEXT,
                        boxWidth: 12,
                        usePointStyle: false,
                    },
                },
                tooltip: base_options.plugins.tooltip,
            },
        },
    });
}

async function load_stats() {
    get_el("list-loader").hidden = false;
    get_el("list-error").hidden = true;
    try {
        const res = await fetch("/api/ebdi/stats/");
        if (res.status === 503) {
            // the server counts the stats after a start, it takes a few minutes
            show_error("Статистика ещё считается, загляните через пару минут");
            return;
        }
        if (!res.ok) {
            show_error(`Ошибка получения статистики: ${res.status}`);
            return;
        }
        const data = await res.json();
        get_el("charts").hidden = false;
        registrations = data.registrations;
        per_day.posts = data.posts_per_day;
        per_day.comments = data.comments_per_day;
        words = { posts: data.words_posts, comments: data.words_comments };
        stats_loaded = true;
        render_total(data.total);
        render_registrations("month");
        render_total(data.posts_total, "chart-posts-total");
        render_per_day("posts", "month");
        render_total(data.comments_total, "chart-comments-total");
        render_per_day("comments", "month");
        render_words("posts");
        render_post_captures(data.post_captures);
        render_followers_distribution(data.followers_distribution);
        render_clans_over_time(data.clans_over_time);
        render_last_seen(data.last_seen);
    } catch (error) {
        console.warn("stats request failed", error);
        show_error("Не удалось связаться с сервером");
    } finally {
        get_el("list-loader").hidden = true;
    }
}

// the charts take their colors and numbers when drawn, so they are drawn anew
window.addEventListener("ebdi-settings", (event) => {
    if (["compact_numbers", "theme"].includes(event.detail.key)) {
        location.reload();
    }
});

document.addEventListener("DOMContentLoaded", async () => {
    get_el("retry-button").addEventListener("click", load_stats);
    setup_tabs("chart-tabs", ({ unit }) => render_registrations(unit));
    setup_tabs("posts-chart-tabs", ({ unit }) => render_per_day("posts", unit));
    setup_tabs("comments-chart-tabs", ({ unit }) =>
        render_per_day("comments", unit),
    );
    setup_tabs("words-tabs", ({ source }) => render_words(source));
    clan_names = (await load_clan_names()) ?? new Map();
    await load_stats();
});
