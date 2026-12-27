// helpers shared by the ebdi pages, loaded on each of them after settings.js
const ebdi_common = (() => {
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
            const format = ebdi_settings.format_count;
            const node = document.getElementById("total-share");
            node.textContent = `~${Math.round(share.share * 100)}% от ИТД`;
            const where =
                kind == "users"
                    ? `${share.sample} крупнейшим кланам: в ИТД ${format(share.official)} пользователей`
                    : `${share.sample} трендовым хэштегам: в ИТД ${format(share.official)} постов`;
            node.title = `Оценка по ${where} / В ЕБДИ ${format(share.ours)}`;
            node.hidden = false;
        } catch (error) {
            console.warn("coverage request failed", error);
        }
    }

    return { load_share };
})();
