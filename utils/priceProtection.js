const { pool } = require("../config/database");
const { logEmployeeAudit } = require("../middleware/rbac");

const PROTECTED_PRODUCT_PRICE_FIELDS = [
    "price",
    "mrp",
    "compare_price",
    "tax_rate",
    "gst",
    "discount",
    "discount_percent",
    "promo_price",
    "promotional_price",
    "subscription_price"
];

const PROTECTED_PLAN_PRICE_FIELDS = [
    "price",
    "original_price",
    "discount_percent",
    "pricing_config"
];

function isPriceAdmin(user) {
    if (!user) return false;
    const role = String(user.role || "").toLowerCase().trim();
    return role === "super_admin" || role === "admin";
}

function normalizeComparable(val) {
    if (val === undefined || val === null || val === "") return null;
    if (typeof val === "object") {
        try { return JSON.stringify(val); } catch { return String(val); }
    }
    const num = Number(val);
    if (Number.isFinite(num) && String(val).trim() !== "") return num.toFixed(2);
    return String(val).trim();
}

function detectProtectedChanges(existing, body, fields = PROTECTED_PRODUCT_PRICE_FIELDS) {
    const changes = [];
    if (!body || typeof body !== "object") return changes;

    for (const field of fields) {
        if (!Object.prototype.hasOwnProperty.call(body, field) || body[field] === undefined) continue;
        // Map alias gst -> tax_rate on existing comparison
        const existingKey = field === "gst" ? "tax_rate" : field;
        const prevRaw = existing ? existing[existingKey] : undefined;
        const nextRaw = body[field];
        const prevComp = normalizeComparable(prevRaw);
        const nextComp = normalizeComparable(nextRaw);

        // On create (!existing), any explicit non-null price value counts as setting price
        if (!existing) {
            if (nextComp !== null) {
                changes.push({ field, previousValue: null, newValue: nextRaw });
            }
            continue;
        }
        if (prevComp !== nextComp) {
            changes.push({ field, previousValue: prevRaw ?? null, newValue: nextRaw ?? null });
        }
    }
    return changes;
}

async function recordPriceAudit({
    productId = null,
    variantId = null,
    planId = null,
    serviceType = "daily_essentials",
    fieldChanged,
    previousValue = null,
    newValue = null,
    user = null,
    reason = null,
    status = "approved",
    req = null
}) {
    const actor = user || req?.user || {};
    const ip = req?.headers?.["x-forwarded-for"]?.split(",")[0]?.trim() || req?.socket?.remoteAddress || null;
    try {
        await pool.query(
            `INSERT INTO product_price_audit_logs
             (product_id, variant_id, plan_id, service_type, field_changed, previous_value, new_value,
              actor_id, actor_name, actor_role, reason, status, ip_address)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
            [
                productId ? Number(productId) : null,
                variantId ? Number(variantId) : null,
                planId ? Number(planId) : null,
                String(serviceType || "daily_essentials").slice(0, 40),
                String(fieldChanged || "price").slice(0, 80),
                previousValue === null || previousValue === undefined ? null : String(previousValue),
                newValue === null || newValue === undefined ? null : String(newValue),
                actor.employee_code || String(actor.id || ""),
                actor.name || actor.email || "Unknown",
                actor.role || "unknown",
                reason ? String(reason).slice(0, 500) : null,
                String(status || "approved").slice(0, 30),
                ip
            ]
        );
    } catch (e) {
        console.warn("[PriceAudit] Insert warn:", e.message);
    }

    if (status === "blocked_unauthorized") {
        await logEmployeeAudit({
            req,
            user: actor,
            module: "products",
            action: "blocked_price_modification",
            serviceType,
            targetId: productId || variantId || planId || "bulk",
            reason: reason || `Unauthorized attempt to modify ${fieldChanged}`,
            beforeState: { [fieldChanged]: previousValue },
            afterState: { [fieldChanged]: newValue }
        });
    }
}

async function getProductPriceHistory(productId, limit = 100) {
    try {
        const res = await pool.query(
            `SELECT * FROM product_price_audit_logs
             WHERE product_id = $1
             ORDER BY created_at DESC, id DESC
             LIMIT $2`,
            [Number(productId), Math.min(Math.max(Number(limit) || 50, 1), 200)]
        );
        return res.rows || [];
    } catch (e) {
        console.warn("[PriceAudit] Query warn:", e.message);
        return [];
    }
}

function validatePriceBounds({ price, mrp, compare_price, tax_rate }) {
    if (price !== undefined && price !== null && price !== "") {
        const p = Number(price);
        if (!Number.isFinite(p) || p < 0) {
            return "Selling price must be a non-negative number.";
        }
    }
    const effectiveMrp = mrp !== undefined && mrp !== null && mrp !== "" ? Number(mrp)
        : (compare_price !== undefined && compare_price !== null && compare_price !== "" ? Number(compare_price) : null);
    if (effectiveMrp !== null) {
        if (!Number.isFinite(effectiveMrp) || effectiveMrp < 0) {
            return "MRP / Compare price must be a non-negative number.";
        }
        if (price !== undefined && price !== null && price !== "") {
            const p = Number(price);
            if (effectiveMrp > 0 && p > effectiveMrp) {
                return "Selling price cannot exceed MRP.";
            }
        }
    }
    if (tax_rate !== undefined && tax_rate !== null && tax_rate !== "") {
        const t = Number(tax_rate);
        if (!Number.isFinite(t) || t < 0 || t > 28) {
            return "GST / tax rate must be between 0% and 28%.";
        }
    }
    return null;
}

function emitPendingActionsUpdate(extra = {}) {
    try {
        const { emitToAdmin } = require("../services/socketService");
        emitToAdmin("admin:pending_actions:updated", {
            timestamp: new Date().toISOString(),
            ...extra
        });
    } catch (_) {}
}

module.exports = {
    PROTECTED_PRODUCT_PRICE_FIELDS,
    PROTECTED_PLAN_PRICE_FIELDS,
    isPriceAdmin,
    detectProtectedChanges,
    recordPriceAudit,
    getProductPriceHistory,
    validatePriceBounds,
    emitPendingActionsUpdate
};

