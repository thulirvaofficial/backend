/**
 * Cross-Service Subscription Benefit Service
 * Single source of truth for:
 *   "Active Thulirva Milk Subscription -> FREE DELIVERY on eligible Kari & Catch orders"
 *
 * Strictly backend-validated using verified user_id + PostgreSQL subscriptions table.
 */
const { pool } = require("../config/database");

const DEFAULT_CONFIG = {
    enabled: true,
    free_kc_delivery_for_subscribers: true,
    min_kc_order: 0,
    label: "Thulirva Subscriber Benefit – Free KC Delivery",
    description: "Active Thulirva Milk Subscribers automatically receive free delivery on eligible Kari & Catch orders."
};

async function getCrossServiceConfig() {
    try {
        const res = await pool.query(
            "SELECT setting_value FROM system_settings WHERE setting_key = 'cross_service_benefits' LIMIT 1"
        );
        if (res.rows[0]?.setting_value && typeof res.rows[0].setting_value === "object") {
            return { ...DEFAULT_CONFIG, ...res.rows[0].setting_value };
        }
    } catch (_) {}
    return { ...DEFAULT_CONFIG };
}

async function updateCrossServiceConfig(updates = {}, adminActor = "admin") {
    const cur = await getCrossServiceConfig();
    const next = {
        ...cur,
        enabled: updates.enabled !== undefined ? Boolean(updates.enabled) : cur.enabled,
        free_kc_delivery_for_subscribers:
            updates.free_kc_delivery_for_subscribers !== undefined
                ? Boolean(updates.free_kc_delivery_for_subscribers)
                : cur.free_kc_delivery_for_subscribers,
        min_kc_order: updates.min_kc_order !== undefined ? Math.max(0, Number(updates.min_kc_order) || 0) : cur.min_kc_order,
        label: updates.label && String(updates.label).trim() ? String(updates.label).trim() : cur.label,
        description: updates.description !== undefined ? String(updates.description || "").trim() : cur.description,
        updated_at: new Date().toISOString(),
        updated_by: adminActor
    };
    await pool.query(
        `INSERT INTO system_settings (setting_key, setting_value, description, updated_by, updated_at)
         VALUES ('cross_service_benefits', $1::jsonb, 'Cross-service Thulirva subscriber benefit for Kari & Catch orders', $2, CURRENT_TIMESTAMP)
         ON CONFLICT (setting_key)
         DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_by = EXCLUDED.updated_by, updated_at = CURRENT_TIMESTAMP`,
        [JSON.stringify(next), adminActor]
    );
    return next;
}

/**
 * Check if a verified customer has an active, non-expired Thulirva milk subscription right now (Asia/Kolkata date).
 */
async function checkFreeKcDeliveryEligibility({ userId, subtotal = 0 }) {
    const cfg = await getCrossServiceConfig();
    const minOrder = Math.max(0, Number(cfg.min_kc_order || 0));
    if (!cfg.enabled || !cfg.free_kc_delivery_for_subscribers) {
        return {
            eligible: false,
            benefit_enabled: false,
            reason: "Cross-service free KC delivery benefit is currently disabled by admin.",
            label: cfg.label,
            min_kc_order: minOrder
        };
    }

    const uid = userId ? parseInt(String(userId), 10) : NaN;
    if (!Number.isFinite(uid) || uid <= 0) {
        return {
            eligible: false,
            benefit_enabled: true,
            reason: "Sign in with an active Thulirva Milk Subscription to unlock free KC delivery.",
            label: cfg.label,
            min_kc_order: minOrder
        };
    }

    try {
        const subRes = await pool.query(
            `SELECT id, product_name, status, payment_status, start_date, expiry_date
             FROM subscriptions
             WHERE user_id IS NOT NULL
               AND user_id::text = $1
               AND COALESCE(NULLIF(LOWER(service_type), ''), 'daily_essentials') IN ('daily_essentials', 'dairy_agro', 'dairy', 'thulirva')
               AND LOWER(COALESCE(status, '')) IN ('active', 'approved')
               AND LOWER(COALESCE(payment_status, '')) IN ('verified', 'paid', 'completed', 'approved')
               AND (
                   NULLIF(TRIM(COALESCE(expiry_date, '')), '') IS NULL
                   OR (
                       TRIM(expiry_date) ~ '^\\d{4}-\\d{2}-\\d{2}'
                       AND SUBSTRING(TRIM(expiry_date), 1, 10)::date >= (NOW() AT TIME ZONE 'Asia/Kolkata')::date
                   )
               )
             ORDER BY
               CASE WHEN TRIM(COALESCE(expiry_date, '')) ~ '^\\d{4}-\\d{2}-\\d{2}'
                    THEN SUBSTRING(TRIM(expiry_date), 1, 10)::date
                    ELSE NULL
               END DESC NULLS LAST,
               id DESC
             LIMIT 1`,
            [String(uid)]
        );
        const sub = subRes.rows[0] || null;
        if (!sub) {
            return {
                eligible: false,
                benefit_enabled: true,
                has_active_subscription: false,
                reason: "No active, verified Thulirva Milk Subscription found.",
                label: cfg.label,
                min_kc_order: minOrder
            };
        }

        const numericSubtotal = Math.max(0, Number(subtotal) || 0);
        if (minOrder > 0 && numericSubtotal > 0 && numericSubtotal < minOrder) {
            return {
                eligible: false,
                benefit_enabled: true,
                has_active_subscription: true,
                subscription_id: sub.id,
                subscription_product: sub.product_name,
                reason: `Minimum KC order of ₹${minOrder} required for Free KC Delivery.`,
                label: cfg.label,
                min_kc_order: minOrder
            };
        }

        return {
            eligible: true,
            benefit_enabled: true,
            has_active_subscription: true,
            subscription_id: sub.id,
            subscription_product: sub.product_name,
            valid_until: sub.expiry_date || null,
            label: cfg.label,
            description: cfg.description,
            min_kc_order: minOrder,
            delivery_fee: 0
        };
    } catch (err) {
        console.error("[CROSS_SERVICE_BENEFIT_ERR]", err.message);
        return {
            eligible: false,
            benefit_enabled: true,
            reason: "Unable to verify subscription status right now.",
            label: cfg.label,
            min_kc_order: minOrder
        };
    }
}

module.exports = {
    DEFAULT_CONFIG,
    getCrossServiceConfig,
    updateCrossServiceConfig,
    checkFreeKcDeliveryEligibility
};

