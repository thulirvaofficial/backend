/**
 * Centralized Dual-Service Isolation Helper
 * Single source of truth for separating:
 *   - "daily_essentials" (Thulirva – Dairy, Grocery & Vegetables)
 *   - "meat_seafood"     (Kari & Catch – Meat, Seafood & Eggs)
 *
 * Accepts friendly aliases ("thulirva" -> "daily_essentials",
 * "kc" / "kari_and_catch" -> "meat_seafood").
 */

const DAILY_SERVICE = "daily_essentials";
const MEAT_SERVICE = "meat_seafood";

const MEAT_CATEGORY_TERMS = [
    "chicken",
    "fresh chicken",
    "country chicken",
    "nattu kozhi",
    "mutton",
    "fresh mutton",
    "goat mutton",
    "goat",
    "lamb",
    "beef",
    "pork",
    "meat",
    "poultry",
    "fish",
    "fresh fish",
    "seer fish",
    "vanjaram",
    "prawns",
    "fresh prawns",
    "prawn",
    "shrimp",
    "crab",
    "nandu",
    "squid",
    "calamari",
    "lobster",
    "shellfish",
    "seafood",
    "specialty seafood",
    "other seafood",
    "meat & seafood",
    "meat and seafood",
    "kari & catch",
    "kari and catch",
    "kc_eggs",
    "kc eggs"
];

const MEAT_NAME_REGEX = /\b(chicken|nattu\s*kozhi|mutton|goat\s*meat|lamb|beef|pork|seer\s*fish|vanjaram|pomfret|rohu|katla|mackerel|sardine|anchovy|nethili|salmon|tuna|fish|prawns?|shrimps?|crab|nandu|squid|calamari|lobster|shellfish|seafood)\b/i;
const NON_MEAT_NAME_GUARD = /\b(milk|ghee|butter|paneer|curd|yogurt|lassi|honey|turmeric|oil|masala|spice|veg|vegetable|fruit|spinach|eggplant|brinjal|fish\s*oil)\b/i;

function normalizeServiceType(raw, fallback = DAILY_SERVICE, allowAll = false) {
    if (raw === undefined || raw === null || String(raw).trim() === "") {
        return fallback;
    }
    const v = String(raw).toLowerCase().replace(/&/g, "and").replace(/[-\s]+/g, "_").trim();
    if (allowAll && v === "all") return "all";
    if (["meat_seafood", "kc", "kari_and_catch", "kari_catch", "meat", "seafood", "meat_and_seafood", "non_veg", "nonveg"].includes(v)) {
        return MEAT_SERVICE;
    }
    if (["daily_essentials", "agro_dairy", "agro_and_dairy", "dairy_agro", "thulirva", "daily", "dairy", "grocery", "vegetables", "veg", "agro", "farm"].includes(v)) {
        return DAILY_SERVICE;
    }
    return fallback;
}

function isMeatCategoryText(value) {
    if (!value) return false;
    const norm = String(value).toLowerCase().replace(/_/g, " ").replace(/\s+/g, " ").trim();
    if (!norm) return false;
    if (MEAT_CATEGORY_TERMS.includes(norm)) return true;
    return MEAT_CATEGORY_TERMS.some(term => term.length >= 4 && norm.includes(term));
}

function isMeatSeafoodProduct(p) {
    if (!p || typeof p !== "object") return false;
    // Respect explicit DB service_type FIRST so Thulirva Eggs are never reclassified as KC
    const explicitSvc = normalizeServiceType(p.service_type, null, false);
    if (explicitSvc === MEAT_SERVICE) return true;
    if (explicitSvc === DAILY_SERVICE) return false;

    const catSvc = normalizeServiceType(p.category_service_type, null, false);
    if (catSvc === MEAT_SERVICE) return true;
    if (catSvc === DAILY_SERVICE) return false;

    const sku = String(p.sku || "").toUpperCase().trim();
    if (sku.startsWith("KC-") || sku.startsWith("KC_")) return true;

    const catCandidates = [
        p.category,
        p.category_name,
        p.category_display_name,
        p.category_slug,
        p.category_key
    ];
    if (catCandidates.some(isMeatCategoryText)) return true;

    const name = String(p.name || "").trim();
    if (name && MEAT_NAME_REGEX.test(name) && !NON_MEAT_NAME_GUARD.test(name)) {
        return true;
    }

    return false;
}

function classifyProductService(p) {
    return isMeatSeafoodProduct(p) ? MEAT_SERVICE : DAILY_SERVICE;
}

function isMeatSeafoodCategory(c) {
    if (!c || typeof c !== "object") return false;
    const explicitSvc = normalizeServiceType(c.service_type, null, false);
    if (explicitSvc === MEAT_SERVICE) return true;
    if (explicitSvc === DAILY_SERVICE) return false;
    const candidates = [c.name, c.category_name, c.display_name, c.displayName, c.slug, c.category_key];
    return candidates.some(isMeatCategoryText);
}

function classifyCategoryService(c) {
    return isMeatSeafoodCategory(c) ? MEAT_SERVICE : DAILY_SERVICE;
}

const SQL_PRODUCT_SERVICE_CASE = `
    CASE
        WHEN LOWER(REPLACE(COALESCE(p.service_type, ''), '-', '_')) IN ('meat_seafood', 'kc', 'kari_and_catch', 'kari_catch', 'meat', 'seafood', 'meat_and_seafood', 'non_veg', 'nonveg')
          THEN 'meat_seafood'
        WHEN LOWER(REPLACE(COALESCE(p.service_type, ''), '-', '_')) IN ('daily_essentials', 'agro_dairy', 'agro_and_dairy', 'dairy_agro', 'thulirva', 'daily', 'dairy', 'grocery', 'vegetables', 'veg', 'agro', 'farm')
          THEN 'daily_essentials'
        WHEN LOWER(REPLACE(COALESCE(c.service_type, ''), '-', '_')) IN ('meat_seafood', 'kc', 'kari_and_catch', 'kari_catch', 'meat', 'seafood', 'meat_and_seafood', 'non_veg', 'nonveg')
          OR UPPER(COALESCE(p.sku, '')) LIKE 'KC-%'
          OR UPPER(COALESCE(p.sku, '')) LIKE 'KC_%'
          OR LOWER(COALESCE(c.name, '')) ~ '(chicken|nattu\\s*kozhi|mutton|goat|lamb|beef|pork|fish|vanjaram|prawn|shrimp|crab|nandu|squid|seafood|meat|poultry|ready[- ]to[- ]cook)'
          OR LOWER(COALESCE(c.slug, c.category_key, '')) ~ '(chicken|mutton|fish|prawn|crab|squid|seafood|meat|kc_eggs|kc-eggs|ready_to_cook|ready-to-cook)'
          THEN 'meat_seafood'
        ELSE 'daily_essentials'
    END
`;

module.exports = {
    DAILY_SERVICE,
    MEAT_SERVICE,
    normalizeServiceType,
    isMeatSeafoodProduct,
    classifyProductService,
    isMeatSeafoodCategory,
    classifyCategoryService,
    SQL_PRODUCT_SERVICE_CASE
};

