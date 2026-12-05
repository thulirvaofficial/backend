/**
 * Market Fresh Schedule Helper
 * Market Fresh vegetables are available only on Fridays and Sundays (Asia/Kolkata).
 */
function isMarketFreshDay(date = new Date()) {
    try {
        const weekday = new Intl.DateTimeFormat("en-US", {
            timeZone: "Asia/Kolkata",
            weekday: "short"
        }).format(date);
        return weekday === "Fri" || weekday === "Sun";
    } catch (_) {
        const d = date.getDay();
        return d === 5 || d === 0;
    }
}

function isMarketFreshCategory(catOrName) {
    if (!catOrName) return false;
    if (typeof catOrName === "string") {
        const s = catOrName.toLowerCase().trim();
        return s === "market fresh" || s === "market-fresh" || s === "market_fresh";
    }
    const n = String(catOrName.name || catOrName.display_name || "").toLowerCase().trim();
    const sl = String(catOrName.slug || "").toLowerCase().trim();
    const k = String(catOrName.category_key || "").toLowerCase().trim();
    return n === "market fresh" || sl === "market-fresh" || k === "market_fresh";
}

module.exports = { isMarketFreshDay, isMarketFreshCategory };

