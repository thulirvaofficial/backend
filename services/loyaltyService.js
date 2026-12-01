const { pool } = require("../config/database");
const { sendNotification } = require("./notificationService");

function makeId(prefix = "ltx") {
    return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

async function getConfig() {
    const res = await pool.query("SELECT * FROM loyalty_config WHERE id = 'default'");
    if (res.rows.length > 0) {
        const c = res.rows[0];
        return {
            ...c,
            points_per_rupee: Number(c.points_per_rupee ?? 0.1),
            min_order_amount: Number(c.min_order_amount ?? 50),
            point_value_inr: Number(c.point_value_inr ?? 1),
            campaign_multiplier: Number(c.campaign_multiplier ?? 1)
        };
    }
    return {
        id: "default",
        is_enabled: true,
        points_per_rupee: 0.1,
        points_per_order: 0,
        min_order_amount: 50,
        point_value_inr: 1.0,
        min_redeem_points: 10,
        max_redeem_percent: 50,
        new_customer_bonus: 25,
        subscription_bonus_points: 50,
        points_expiry_days: 365,
        campaign_multiplier: 1.0,
        campaign_name: ""
    };
}

async function updateConfig(data, adminId = "admin") {
    const res = await pool.query(
        `INSERT INTO loyalty_config (
            id, is_enabled, points_per_rupee, points_per_order, min_order_amount,
            point_value_inr, min_redeem_points, max_redeem_percent, new_customer_bonus,
            subscription_bonus_points, points_expiry_days, campaign_multiplier, campaign_name, updated_at
        ) VALUES ('default',$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,NOW())
        ON CONFLICT (id) DO UPDATE SET
            is_enabled = COALESCE($1, loyalty_config.is_enabled),
            points_per_rupee = COALESCE($2, loyalty_config.points_per_rupee),
            points_per_order = COALESCE($3, loyalty_config.points_per_order),
            min_order_amount = COALESCE($4, loyalty_config.min_order_amount),
            point_value_inr = COALESCE($5, loyalty_config.point_value_inr),
            min_redeem_points = COALESCE($6, loyalty_config.min_redeem_points),
            max_redeem_percent = COALESCE($7, loyalty_config.max_redeem_percent),
            new_customer_bonus = COALESCE($8, loyalty_config.new_customer_bonus),
            subscription_bonus_points = COALESCE($9, loyalty_config.subscription_bonus_points),
            points_expiry_days = COALESCE($10, loyalty_config.points_expiry_days),
            campaign_multiplier = COALESCE($11, loyalty_config.campaign_multiplier),
            campaign_name = COALESCE($12, loyalty_config.campaign_name),
            updated_at = NOW()
        RETURNING *`,
        [
            data.is_enabled ?? null,
            data.points_per_rupee !== undefined ? Number(data.points_per_rupee) : null,
            data.points_per_order !== undefined ? parseInt(data.points_per_order, 10) : null,
            data.min_order_amount !== undefined ? Number(data.min_order_amount) : null,
            data.point_value_inr !== undefined ? Number(data.point_value_inr) : null,
            data.min_redeem_points !== undefined ? parseInt(data.min_redeem_points, 10) : null,
            data.max_redeem_percent !== undefined ? parseInt(data.max_redeem_percent, 10) : null,
            data.new_customer_bonus !== undefined ? parseInt(data.new_customer_bonus, 10) : null,
            data.subscription_bonus_points !== undefined ? parseInt(data.subscription_bonus_points, 10) : null,
            data.points_expiry_days !== undefined ? parseInt(data.points_expiry_days, 10) : null,
            data.campaign_multiplier !== undefined ? Number(data.campaign_multiplier) : null,
            data.campaign_name ?? null
        ]
    );
    await pool.query(
        `INSERT INTO admin_audit_logs (admin_id, action, entity_type, entity_id, details)
         VALUES ($1, 'update_loyalty_config', 'loyalty_config', 'default', $2)`,
        [String(adminId), JSON.stringify(data)]
    ).catch(() => {});
    return res.rows[0];
}

async function ensureAccount(userId, client = pool) {
    await client.query(
        `INSERT INTO loyalty_accounts (user_id, available_points, lifetime_earned, lifetime_redeemed, store_credit_balance)
         VALUES ($1, 0, 0, 0, 0)
         ON CONFLICT (user_id) DO NOTHING`,
        [userId]
    );
    const res = await client.query("SELECT * FROM loyalty_accounts WHERE user_id = $1", [userId]);
    return res.rows[0];
}

async function getCustomerSummary(userId) {
    const config = await getConfig();
    const account = await ensureAccount(userId);
    const txRes = await pool.query(
        `SELECT * FROM loyalty_transactions WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50`,
        [userId]
    );
    const redRes = await pool.query(
        `SELECT * FROM reward_redemptions WHERE user_id = $1 ORDER BY redeemed_at DESC LIMIT 30`,
        [userId]
    );
    return {
        config,
        account: {
            user_id: account.user_id,
            available_points: Number(account.available_points || 0),
            lifetime_earned: Number(account.lifetime_earned || 0),
            lifetime_redeemed: Number(account.lifetime_redeemed || 0),
            store_credit_balance: Number(account.store_credit_balance || 0),
            updated_at: account.updated_at
        },
        transactions: txRes.rows,
        redemptions: redRes.rows
    };
}

async function creditPoints({
    userId,
    points = 0,
    creditAmount = 0,
    type = "earn",
    referenceId = null,
    idempotencyKey = null,
    description = "",
    reason = "",
    adminId = null,
    notify = true,
    client: externalClient = null
}) {
    if (!userId) throw new Error("userId is required");
    const pts = Math.max(0, Math.round(Number(points) || 0));
    const credit = Math.max(0, Number(creditAmount) || 0);
    if (pts === 0 && credit === 0) return null;

    const ownClient = !externalClient;
    const client = externalClient || await pool.connect();
    try {
        if (ownClient) await client.query("BEGIN");

        if (idempotencyKey) {
            const existing = await client.query(
                "SELECT * FROM loyalty_transactions WHERE idempotency_key = $1",
                [idempotencyKey]
            );
            if (existing.rows.length > 0) {
                if (ownClient) await client.query("COMMIT");
                return { duplicate: true, transaction: existing.rows[0] };
            }
        }

        await ensureAccount(userId, client);
        const lockRes = await client.query(
            "SELECT * FROM loyalty_accounts WHERE user_id = $1 FOR UPDATE",
            [userId]
        );
        const acc = lockRes.rows[0];
        const newPoints = Number(acc.available_points || 0) + pts;
        const newLifetimeEarned = Number(acc.lifetime_earned || 0) + pts;
        const newCredit = Number((Number(acc.store_credit_balance || 0) + credit).toFixed(2));

        await client.query(
            `UPDATE loyalty_accounts
             SET available_points = $1, lifetime_earned = $2, store_credit_balance = $3, updated_at = NOW()
             WHERE user_id = $4`,
            [newPoints, newLifetimeEarned, newCredit, userId]
        );

        const cfg = await getConfig();
        const expiresAt = cfg.points_expiry_days > 0
            ? new Date(Date.now() + cfg.points_expiry_days * 86400000)
            : null;

        const txId = makeId("ltx");
        const txRes = await client.query(
            `INSERT INTO loyalty_transactions (
                id, user_id, type, points, credit_amount, balance_after, credit_after,
                reference_id, idempotency_key, description, reason, admin_id, expires_at
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
            [
                txId, userId, type, pts, credit, newPoints, newCredit,
                referenceId, idempotencyKey, description, reason, adminId, expiresAt
            ]
        );

        if (ownClient) await client.query("COMMIT");

        if (notify) {
            const msgParts = [];
            if (pts > 0) msgParts.push(`${pts} loyalty points`);
            if (credit > 0) msgParts.push(`₹${credit.toFixed(2)} reward credit`);
            sendNotification({
                userId,
                recipientRole: "customer",
                appType: "customer",
                title: "Rewards Credited!",
                message: `${msgParts.join(" & ")} added to your THULIRVA account. ${description}`.trim(),
                type: "loyalty_earned",
                targetId: String(referenceId || txId)
            }).catch(() => {});
        }

        return { duplicate: false, transaction: txRes.rows[0], available_points: newPoints, store_credit_balance: newCredit };
    } catch (err) {
        if (ownClient) await client.query("ROLLBACK");
        throw err;
    } finally {
        if (ownClient) client.release();
    }
}

async function redeemPoints({
    userId,
    pointsToRedeem,
    idempotencyKey = null,
    referenceId = null,
    description = "Points redeemed",
    client: externalClient = null
}) {
    const pts = Math.round(Number(pointsToRedeem) || 0);
    if (pts <= 0) throw new Error("Points to redeem must be greater than 0");

    const ownClient = !externalClient;
    const client = externalClient || await pool.connect();
    try {
        if (ownClient) await client.query("BEGIN");

        if (idempotencyKey) {
            const dup = await client.query(
                "SELECT * FROM loyalty_transactions WHERE idempotency_key = $1",
                [idempotencyKey]
            );
            if (dup.rows.length > 0) {
                if (ownClient) await client.query("COMMIT");
                const accRes = await client.query("SELECT * FROM loyalty_accounts WHERE user_id = $1", [userId]);
                return {
                    duplicate: true,
                    transaction: dup.rows[0],
                    available_points: Number(accRes.rows[0]?.available_points || 0)
                };
            }
        }

        await ensureAccount(userId, client);
        const lockRes = await client.query(
            "SELECT * FROM loyalty_accounts WHERE user_id = $1 FOR UPDATE",
            [userId]
        );
        const acc = lockRes.rows[0];
        const current = Number(acc.available_points || 0);

        if (current < pts) {
            throw new Error(`Insufficient loyalty points. Available: ${current}, requested: ${pts}`);
        }

        const newPoints = current - pts;
        const newRedeemed = Number(acc.lifetime_redeemed || 0) + pts;

        await client.query(
            `UPDATE loyalty_accounts
             SET available_points = $1, lifetime_redeemed = $2, updated_at = NOW()
             WHERE user_id = $3`,
            [newPoints, newRedeemed, userId]
        );

        const txId = makeId("ltx");
        const txRes = await client.query(
            `INSERT INTO loyalty_transactions (
                id, user_id, type, points, credit_amount, balance_after, credit_after,
                reference_id, idempotency_key, description
            ) VALUES ($1,$2,'redeem',$3,0,$4,$5,$6,$7,$8) RETURNING *`,
            [
                txId, userId, -pts, newPoints, Number(acc.store_credit_balance || 0),
                referenceId, idempotencyKey, description
            ]
        );

        if (ownClient) await client.query("COMMIT");

        sendNotification({
            userId,
            recipientRole: "customer",
            appType: "customer",
            title: "Points Redeemed",
            message: `${pts} loyalty points redeemed. Remaining balance: ${newPoints} pts.`,
            type: "loyalty_redeemed",
            targetId: String(referenceId || txId)
        }).catch(() => {});

        return { duplicate: false, transaction: txRes.rows[0], available_points: newPoints };
    } catch (err) {
        if (ownClient) await client.query("ROLLBACK");
        throw err;
    } finally {
        if (ownClient) client.release();
    }
}

async function adminAdjustPoints({ userId, action, points, reason, adminId = "admin" }) {
    if (!reason || !String(reason).trim()) {
        throw new Error("A reason is required for every manual loyalty adjustment");
    }
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        await ensureAccount(userId, client);
        const lockRes = await client.query("SELECT * FROM loyalty_accounts WHERE user_id = $1 FOR UPDATE", [userId]);
        const acc = lockRes.rows[0];
        const current = Number(acc.available_points || 0);
        let newPoints = current;
        let delta = 0;
        let txType = "adjust";
        let newEarned = Number(acc.lifetime_earned || 0);
        let newRedeemed = Number(acc.lifetime_redeemed || 0);

        if (action === "reset") {
            txType = "reset";
            delta = -current;
            newPoints = 0;
        } else if (action === "deduct") {
            const deductAmt = Math.max(0, Math.round(Number(points) || 0));
            if (deductAmt <= 0) throw new Error("Points must be > 0");
            if (current < deductAmt) throw new Error(`Cannot deduct ${deductAmt} pts (balance is ${current})`);
            delta = -deductAmt;
            newPoints = current - deductAmt;
            newRedeemed += deductAmt;
        } else {
            const addAmt = Math.max(0, Math.round(Number(points) || 0));
            if (addAmt <= 0) throw new Error("Points must be > 0");
            delta = addAmt;
            newPoints = current + addAmt;
            newEarned += addAmt;
        }

        await client.query(
            `UPDATE loyalty_accounts
             SET available_points = $1, lifetime_earned = $2, lifetime_redeemed = $3, updated_at = NOW()
             WHERE user_id = $4`,
            [newPoints, newEarned, newRedeemed, userId]
        );

        const txId = makeId("ltx");
        const txRes = await client.query(
            `INSERT INTO loyalty_transactions (
                id, user_id, type, points, credit_amount, balance_after, credit_after,
                description, reason, admin_id
            ) VALUES ($1,$2,$3,$4,0,$5,$6,$7,$8,$9) RETURNING *`,
            [
                txId, userId, txType, delta, newPoints, Number(acc.store_credit_balance || 0),
                `Admin ${action}: ${reason.trim()}`, reason.trim(), String(adminId)
            ]
        );

        await client.query(
            `INSERT INTO admin_audit_logs (admin_id, action, entity_type, entity_id, details)
             VALUES ($1, $2, 'loyalty_account', $3, $4)`,
            [String(adminId), `loyalty_${action}`, String(userId), JSON.stringify({ delta, before: current, after: newPoints, reason })]
        ).catch(() => {});

        await client.query("COMMIT");
        return { account: { ...acc, available_points: newPoints }, transaction: txRes.rows[0] };
    } catch (err) {
        await client.query("ROLLBACK");
        throw err;
    } finally {
        client.release();
    }
}

async function listAdminAccounts(search = "") {
    const params = [];
    let where = "WHERE u.role = 'customer' OR u.role IS NULL";
    if (search && search.trim()) {
        params.push(`%${search.trim().toLowerCase()}%`);
        where += ` AND (LOWER(u.name) LIKE $1 OR LOWER(u.email) LIKE $1 OR LOWER(COALESCE(u.phone,'')) LIKE $1)`;
    }
    const res = await pool.query(
        `SELECT u.id AS user_id, u.name, u.email, u.phone,
                COALESCE(la.available_points, 0) AS available_points,
                COALESCE(la.lifetime_earned, 0) AS lifetime_earned,
                COALESCE(la.lifetime_redeemed, 0) AS lifetime_redeemed,
                COALESCE(la.store_credit_balance, 0) AS store_credit_balance,
                la.updated_at
         FROM users u
         LEFT JOIN loyalty_accounts la ON la.user_id = u.id
         ${where}
         ORDER BY COALESCE(la.available_points, 0) DESC, u.id DESC
         LIMIT 200`,
        params
    );
    return res.rows;
}

module.exports = {
    getConfig,
    updateConfig,
    ensureAccount,
    getCustomerSummary,
    creditPoints,
    redeemPoints,
    adminAdjustPoints,
    listAdminAccounts
};
