const { pool } = require("../config/database");
const loyaltyService = require("./loyaltyService");
const { sendNotification } = require("./notificationService");

function makeId(prefix = "pot") {
    return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

async function getConfig() {
    const res = await pool.query("SELECT * FROM curd_pot_config WHERE id = 'default'");
    if (res.rows.length > 0) {
        const c = res.rows[0];
        return {
            ...c,
            default_deposit_amount: Number(c.default_deposit_amount ?? 20),
            points_per_rupee_deposit: Number(c.points_per_rupee_deposit ?? 1)
        };
    }
    return {
        id: "default",
        is_enabled: true,
        default_deposit_amount: 20,
        return_method: "store_credit",
        points_per_rupee_deposit: 1,
        require_verification: true
    };
}

async function updateConfig(data, adminId = "admin") {
    const res = await pool.query(
        `INSERT INTO curd_pot_config (
            id, is_enabled, default_deposit_amount, return_method, points_per_rupee_deposit, require_verification, updated_at
        ) VALUES ('default',$1,$2,$3,$4,$5,NOW())
        ON CONFLICT (id) DO UPDATE SET
            is_enabled = COALESCE($1, curd_pot_config.is_enabled),
            default_deposit_amount = COALESCE($2, curd_pot_config.default_deposit_amount),
            return_method = COALESCE($3, curd_pot_config.return_method),
            points_per_rupee_deposit = COALESCE($4, curd_pot_config.points_per_rupee_deposit),
            require_verification = COALESCE($5, curd_pot_config.require_verification),
            updated_at = NOW()
        RETURNING *`,
        [
            data.is_enabled ?? null,
            data.default_deposit_amount !== undefined ? Number(data.default_deposit_amount) : null,
            data.return_method ?? null,
            data.points_per_rupee_deposit !== undefined ? Number(data.points_per_rupee_deposit) : null,
            data.require_verification ?? null
        ]
    );
    await pool.query(
        `INSERT INTO admin_audit_logs (admin_id, action, entity_type, entity_id, details)
         VALUES ($1, 'update_curd_pot_config', 'curd_pot_config', 'default', $2)`,
        [String(adminId), JSON.stringify(data)]
    ).catch(() => {});
    return res.rows[0];
}

async function recordOrderDeposits({ orderId, orderNumber, userId, customerName, customerPhone, items, client }) {
    if (!userId || !Array.isArray(items)) return [];
    const created = [];
    for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const perPot = Number(item.pot_deposit_per_unit || 0);
        const qty = Math.max(1, parseInt(item.quantity, 10) || 1);
        if (perPot <= 0) continue;

        const id = makeId("pot");
        const potRef = `POT-${orderNumber}-${i + 1}`;
        const totalDep = Number((perPot * qty).toFixed(2));
        const res = await client.query(
            `INSERT INTO curd_pot_deposits (
                id, pot_reference, order_id, order_number, user_id, customer_name, customer_phone,
                product_id, product_name, quantity, deposit_per_pot, total_deposit, status
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'issued')
            ON CONFLICT (pot_reference) DO NOTHING
            RETURNING *`,
            [
                id, potRef, orderId, orderNumber, userId, customerName || "Customer", customerPhone || "",
                item.product_id || null, item.name || item.product_name || "Curd Pot", qty, perPot, totalDep
            ]
        );
        if (res.rows.length) created.push(res.rows[0]);
    }
    return created;
}

async function listDeposits({ userId = null, status = null } = {}) {
    const conditions = [];
    const params = [];
    if (userId) {
        params.push(userId);
        conditions.push(`user_id = $${params.length}`);
    }
    if (status && status !== "all") {
        params.push(status);
        conditions.push(`status = $${params.length}`);
    }
    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    const res = await pool.query(
        `SELECT * FROM curd_pot_deposits ${where} ORDER BY created_at DESC LIMIT 200`,
        params
    );
    return res.rows;
}

async function requestPotReturn(depositId, userId) {
    const res = await pool.query(
        `UPDATE curd_pot_deposits
         SET status = 'return_requested', return_requested_at = NOW(), updated_at = NOW()
         WHERE id = $1 AND user_id = $2 AND status = 'issued'
         RETURNING *`,
        [depositId, userId]
    );
    if (res.rows.length === 0) {
        throw new Error("Pot deposit not found or already requested/returned");
    }
    return res.rows[0];
}

async function verifyPotReturn(depositId, adminId = "admin") {
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        const lockRes = await client.query(
            "SELECT * FROM curd_pot_deposits WHERE id = $1 OR pot_reference = $1 FOR UPDATE",
            [depositId]
        );
        if (lockRes.rows.length === 0) throw new Error("Pot deposit record not found");
        const dep = lockRes.rows[0];

        if (dep.status === "returned") {
            await client.query("COMMIT");
            return { duplicate: true, deposit: dep };
        }
        if (dep.status === "rejected") {
            throw new Error("This pot return was previously rejected");
        }

        const cfg = await getConfig();
        const totalDeposit = Number(dep.total_deposit || 0);
        let creditAmount = 0;
        let creditPoints = 0;
        const method = cfg.return_method || "store_credit";

        if (method === "loyalty_points") {
            creditPoints = Math.round(totalDeposit * Number(cfg.points_per_rupee_deposit || 1));
        } else {
            creditAmount = totalDeposit;
        }

        const creditResult = await loyaltyService.creditPoints({
            userId: dep.user_id,
            points: creditPoints,
            creditAmount,
            type: "pot_return",
            referenceId: dep.pot_reference,
            idempotencyKey: `pot_return_${dep.pot_reference}`,
            description: `Curd Pot Return – ₹${totalDeposit.toFixed(2)} credited`,
            reason: `Verified pot return (${dep.pot_reference})`,
            adminId: String(adminId),
            notify: false,
            client
        });

        const updRes = await client.query(
            `UPDATE curd_pot_deposits SET
                status = 'returned',
                verified_by = $1,
                verified_at = NOW(),
                credited_amount = $2,
                credited_points = $3,
                credit_method = $4,
                loyalty_tx_id = $5,
                updated_at = NOW()
             WHERE id = $6 RETURNING *`,
            [
                String(adminId), creditAmount, creditPoints, method,
                creditResult?.transaction?.id || null, dep.id
            ]
        );

        await client.query(
            `INSERT INTO admin_audit_logs (admin_id, action, entity_type, entity_id, details)
             VALUES ($1, 'verify_curd_pot_return', 'curd_pot_deposits', $2, $3)`,
            [String(adminId), dep.id, JSON.stringify({ pot_reference: dep.pot_reference, user_id: dep.user_id, creditAmount, creditPoints })]
        ).catch(() => {});

        await client.query("COMMIT");

        sendNotification({
            userId: dep.user_id,
            recipientRole: "customer",
            appType: "customer",
            title: "Curd Pot Return Credited!",
            message: `Curd Pot Return – ₹${totalDeposit.toFixed(2)} credited to your reward balance.`,
            type: "curd_pot_returned",
            targetId: dep.id
        }).catch(() => {});

        return { duplicate: false, deposit: updRes.rows[0] };
    } catch (err) {
        await client.query("ROLLBACK");
        throw err;
    } finally {
        client.release();
    }
}

async function rejectPotReturn(depositId, reason, adminId = "admin") {
    const res = await pool.query(
        `UPDATE curd_pot_deposits SET
            status = 'rejected',
            verified_by = $1,
            verified_at = NOW(),
            rejected_reason = $2,
            updated_at = NOW()
         WHERE id = $3 AND status IN ('issued', 'return_requested')
         RETURNING *`,
        [String(adminId), reason || "Pot damaged or not returned", depositId]
    );
    if (res.rows.length === 0) throw new Error("Pot deposit not found or already processed");
    return res.rows[0];
}

module.exports = {
    getConfig,
    updateConfig,
    recordOrderDeposits,
    listDeposits,
    requestPotReturn,
    verifyPotReturn,
    rejectPotReturn
};
