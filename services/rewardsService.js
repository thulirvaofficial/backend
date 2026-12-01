const { pool } = require("../config/database");
const loyaltyService = require("./loyaltyService");
const { sendNotification } = require("./notificationService");

function makeId(prefix = "rwd") {
    return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

async function listRewards({ activeOnly = true } = {}) {
    const query = activeOnly
        ? `SELECT * FROM rewards_catalog
           WHERE is_active = true
             AND (valid_from IS NULL OR valid_from <= NOW())
             AND (valid_until IS NULL OR valid_until >= NOW())
           ORDER BY points_required ASC, created_at DESC`
        : `SELECT * FROM rewards_catalog ORDER BY created_at DESC`;
    const res = await pool.query(query);
    return res.rows;
}

async function createReward(data, adminId = "admin") {
    if (!data.name || !String(data.name).trim()) {
        throw new Error("Reward name is required");
    }
    const id = makeId("rwd");
    const res = await pool.query(
        `INSERT INTO rewards_catalog (
            id, name, description, image, points_required, reward_type,
            discount_value, max_discount, min_order_value, valid_from, valid_until,
            total_limit, per_customer_limit, applicable_products, applicable_categories, is_active
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING *`,
        [
            id,
            String(data.name).trim(),
            data.description || "",
            data.image || "",
            Math.max(0, parseInt(data.points_required, 10) || 0),
            data.reward_type || "discount_fixed",
            Number(data.discount_value || 0),
            Number(data.max_discount || 0),
            Number(data.min_order_value || 0),
            data.valid_from || null,
            data.valid_until || null,
            parseInt(data.total_limit, 10) || 0,
            parseInt(data.per_customer_limit, 10) || 1,
            JSON.stringify(Array.isArray(data.applicable_products) ? data.applicable_products : []),
            JSON.stringify(Array.isArray(data.applicable_categories) ? data.applicable_categories : []),
            data.is_active !== false
        ]
    );
    await pool.query(
        `INSERT INTO admin_audit_logs (admin_id, action, entity_type, entity_id, details)
         VALUES ($1, 'create_reward', 'rewards_catalog', $2, $3)`,
        [String(adminId), id, JSON.stringify({ name: data.name, points_required: data.points_required })]
    ).catch(() => {});
    return res.rows[0];
}

async function updateReward(id, data, adminId = "admin") {
    const res = await pool.query(
        `UPDATE rewards_catalog SET
            name = COALESCE($1, name),
            description = COALESCE($2, description),
            image = COALESCE($3, image),
            points_required = COALESCE($4, points_required),
            reward_type = COALESCE($5, reward_type),
            discount_value = COALESCE($6, discount_value),
            max_discount = COALESCE($7, max_discount),
            min_order_value = COALESCE($8, min_order_value),
            valid_from = $9,
            valid_until = $10,
            total_limit = COALESCE($11, total_limit),
            per_customer_limit = COALESCE($12, per_customer_limit),
            applicable_products = COALESCE($13, applicable_products),
            applicable_categories = COALESCE($14, applicable_categories),
            is_active = COALESCE($15, is_active),
            updated_at = NOW()
         WHERE id = $16 RETURNING *`,
        [
            data.name ?? null,
            data.description ?? null,
            data.image ?? null,
            data.points_required !== undefined ? parseInt(data.points_required, 10) : null,
            data.reward_type ?? null,
            data.discount_value !== undefined ? Number(data.discount_value) : null,
            data.max_discount !== undefined ? Number(data.max_discount) : null,
            data.min_order_value !== undefined ? Number(data.min_order_value) : null,
            data.valid_from === "" ? null : (data.valid_from ?? null),
            data.valid_until === "" ? null : (data.valid_until ?? null),
            data.total_limit !== undefined ? parseInt(data.total_limit, 10) : null,
            data.per_customer_limit !== undefined ? parseInt(data.per_customer_limit, 10) : null,
            data.applicable_products ? JSON.stringify(data.applicable_products) : null,
            data.applicable_categories ? JSON.stringify(data.applicable_categories) : null,
            data.is_active ?? null,
            id
        ]
    );
    if (res.rows.length === 0) throw new Error("Reward not found");
    return res.rows[0];
}

async function deleteReward(id) {
    await pool.query("DELETE FROM rewards_catalog WHERE id = $1", [id]);
    return { success: true };
}

async function redeemReward(userId, rewardId, idempotencyKey = null) {
    if (!userId) throw new Error("Authentication required to redeem reward");
    const client = await pool.connect();
    try {
        await client.query("BEGIN");

        const rewardRes = await client.query("SELECT * FROM rewards_catalog WHERE id = $1 FOR UPDATE", [rewardId]);
        if (rewardRes.rows.length === 0) throw new Error("Reward not found");
        const reward = rewardRes.rows[0];

        if (!reward.is_active) throw new Error("This reward is currently inactive");
        const now = new Date();
        if (reward.valid_from && new Date(reward.valid_from) > now) throw new Error("This reward is not active yet");
        if (reward.valid_until && new Date(reward.valid_until) < now) throw new Error("This reward has expired");
        if (Number(reward.total_limit || 0) > 0 && Number(reward.used_count || 0) >= Number(reward.total_limit)) {
            throw new Error("This reward has reached its total redemption limit");
        }

        const custCountRes = await client.query(
            "SELECT COUNT(*) FROM reward_redemptions WHERE user_id = $1 AND reward_id = $2 AND status != 'cancelled'",
            [userId, rewardId]
        );
        const custCount = Number(custCountRes.rows[0].count || 0);
        if (Number(reward.per_customer_limit || 0) > 0 && custCount >= Number(reward.per_customer_limit)) {
            throw new Error("You have already reached the redemption limit for this reward");
        }

        const pointsReq = Number(reward.points_required || 0);
        if (pointsReq > 0) {
            await loyaltyService.redeemPoints({
                userId,
                pointsToRedeem: pointsReq,
                idempotencyKey: idempotencyKey || `reward_${userId}_${rewardId}_${Date.now()}`,
                referenceId: rewardId,
                description: `Redeemed reward: ${reward.name}`,
                client
            });
        }

        const redemptionId = makeId("red");
        const couponCode = `RWD-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
        const expiresAt = reward.valid_until || new Date(Date.now() + 30 * 86400000);

        const redRes = await client.query(
            `INSERT INTO reward_redemptions (
                id, user_id, reward_id, reward_name, points_spent, reward_type,
                discount_value, coupon_code, status, expires_at
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'active',$9) RETURNING *`,
            [
                redemptionId, userId, reward.id, reward.name, pointsReq,
                reward.reward_type, Number(reward.discount_value || 0), couponCode, expiresAt
            ]
        );

        await client.query(
            "UPDATE rewards_catalog SET used_count = used_count + 1, updated_at = NOW() WHERE id = $1",
            [rewardId]
        );

        // If cashback/store_credit reward, also credit store_credit_balance immediately
        if (reward.reward_type === "store_credit" && Number(reward.discount_value || 0) > 0) {
            await loyaltyService.creditPoints({
                userId,
                points: 0,
                creditAmount: Number(reward.discount_value),
                type: "earn",
                referenceId: redemptionId,
                idempotencyKey: `credit_${redemptionId}`,
                description: `Reward credit: ${reward.name}`,
                notify: false,
                client
            });
        }

        await client.query("COMMIT");

        sendNotification({
            userId,
            recipientRole: "customer",
            appType: "customer",
            title: "Reward Unlocked!",
            message: `You redeemed "${reward.name}". Use code ${couponCode} at checkout.`,
            type: "reward_redeemed",
            targetId: redemptionId
        }).catch(() => {});

        const summary = await loyaltyService.getCustomerSummary(userId);
        return { redemption: redRes.rows[0], account: summary.account };
    } catch (err) {
        await client.query("ROLLBACK");
        throw err;
    } finally {
        client.release();
    }
}

async function getMyRedemptions(userId) {
    const res = await pool.query(
        `SELECT rr.*, rc.min_order_value, rc.max_discount, rc.description
         FROM reward_redemptions rr
         LEFT JOIN rewards_catalog rc ON rc.id = rr.reward_id
         WHERE rr.user_id = $1
         ORDER BY rr.redeemed_at DESC`,
        [userId]
    );
    return res.rows;
}

module.exports = {
    listRewards,
    createReward,
    updateReward,
    deleteReward,
    redeemReward,
    getMyRedemptions
};
