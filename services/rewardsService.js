const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { pool, isDbOnline } = require("../config/database");

const STORE_FILE = path.resolve(__dirname, "..", "data", "rewards_store.json");

// Simple in-process async mutex so concurrent requests never race on JSON fallback
let _lock = Promise.resolve();
function withLock(fn) {
    const next = _lock.then(fn, fn);
    _lock = next.catch(() => {});
    return next;
}

function defaultStore() {
    return {
        loyalty_config: {
            id: 1,
            is_enabled: false,
            earn_rate_points: 0,
            earn_per_amount: 100,
            min_order_amount: 0,
            max_points_per_order: 0,
            points_expiry_days: 365,
            min_redemption_points: 0,
            redemption_value_per_point: 1,
            max_redemption_per_order: 0,
            eligible_on_paid_only: true,
            updated_by: null,
            updated_at: new Date().toISOString()
        },
        cashback_config: {
            id: 1,
            is_enabled: false,
            mode: "percentage",
            cashback_percentage: 0,
            fixed_cashback_amount: 0,
            eligible_product_ids: [],
            min_purchase_amount: 0,
            max_cashback_amount: 0,
            expiry_days: 90,
            activation_rule: "on_payment",
            updated_by: null,
            updated_at: new Date().toISOString()
        },
        deposit_config: {
            id: 1,
            is_enabled: false,
            default_reward_amount: 0,
            container_rules: {
                glass_bottle_1l: 100,
                glass_bottle_500ml: 50,
                milk_can: 200
            },
            eligible_product_ids: [],
            claim_condition: "on_payment",
            return_refund_rule: "keep_wallet_reward",
            updated_by: null,
            updated_at: new Date().toISOString()
        },
        loyalty_accounts: {},
        loyalty_transactions: [],
        cashback_accounts: {},
        cashback_transactions: [],
        wallet_accounts: {},
        wallet_transactions: [],
        deposit_records: [],
        admin_audit_logs: []
    };
}

function readStore() {
    try {
        if (fs.existsSync(STORE_FILE)) {
            const raw = fs.readFileSync(STORE_FILE, "utf-8");
            const parsed = JSON.parse(raw);
            return { ...defaultStore(), ...parsed };
        }
    } catch (e) {
        console.warn("[rewardsService] readStore warn:", e.message);
    }
    return defaultStore();
}

function writeStore(store) {
    const dir = path.dirname(STORE_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const tmp = STORE_FILE + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2), "utf-8");
    fs.renameSync(tmp, STORE_FILE);
}

function round2(n) {
    return Math.round((Number(n) || 0) * 100) / 100;
}

function makeTxnRef(prefix = "TXN") {
    return `${prefix}-${Date.now()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
}

function ensureUserAccounts(store, userId) {
    const uid = String(userId);
    if (!store.wallet_accounts[uid]) {
        store.wallet_accounts[uid] = {
            user_id: Number(userId) || uid,
            available_balance: 0,
            total_credits: 0,
            total_debits: 0,
            updated_at: new Date().toISOString()
        };
    }
    if (!store.loyalty_accounts[uid]) {
        store.loyalty_accounts[uid] = {
            user_id: Number(userId) || uid,
            available_points: 0,
            total_earned: 0,
            total_redeemed: 0,
            total_expired: 0,
            updated_at: new Date().toISOString()
        };
    }
    if (!store.cashback_accounts[uid]) {
        store.cashback_accounts[uid] = {
            user_id: Number(userId) || uid,
            earned_total: 0,
            available_cashback: 0,
            claimed_total: 0,
            redeemed_total: 0,
            updated_at: new Date().toISOString()
        };
    }
    return {
        wallet: store.wallet_accounts[uid],
        loyalty: store.loyalty_accounts[uid],
        cashback: store.cashback_accounts[uid]
    };
}

// ---------------------------------------------------------------------------
// CONFIGS (LOYALTY, CASHBACK, DEPOSIT)
// ---------------------------------------------------------------------------
async function getLoyaltyConfig() {
    if (isDbOnline()) {
        const res = await pool.query("SELECT * FROM loyalty_configs WHERE id = 1");
        if (res.rows[0]) return res.rows[0];
    }
    return readStore().loyalty_config;
}

async function getCashbackConfig() {
    if (isDbOnline()) {
        const res = await pool.query("SELECT * FROM cashback_configs WHERE id = 1");
        if (res.rows[0]) return res.rows[0];
    }
    return readStore().cashback_config;
}

async function getDepositConfig() {
    if (isDbOnline()) {
        const res = await pool.query("SELECT * FROM deposit_configs WHERE id = 1");
        if (res.rows[0]) return res.rows[0];
    }
    return readStore().deposit_config;
}

async function recordAuditLog({ adminId, adminEmail, module, action, targetUserId = null, reason = "", beforeState = null, afterState = null }) {
    const entry = {
        id: Date.now(),
        admin_id: adminId ? String(adminId) : "system",
        admin_email: adminEmail || "admin@thulirva.com",
        module,
        action,
        target_user_id: targetUserId ? String(targetUserId) : null,
        reason: String(reason || "").trim() || "Admin update",
        before_state: beforeState,
        after_state: afterState,
        created_at: new Date().toISOString()
    };

    if (isDbOnline()) {
        await pool.query(
            `INSERT INTO admin_audit_logs (admin_id, admin_email, module, action, target_user_id, reason, before_state, after_state)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
            [
                entry.admin_id,
                entry.admin_email,
                entry.module,
                entry.action,
                entry.target_user_id,
                entry.reason,
                beforeState ? JSON.stringify(beforeState) : null,
                afterState ? JSON.stringify(afterState) : null
            ]
        );
        return entry;
    }

    return withLock(async () => {
        const store = readStore();
        entry.id = (store.admin_audit_logs[0]?.id || 0) + 1;
        store.admin_audit_logs.unshift(entry);
        if (store.admin_audit_logs.length > 500) store.admin_audit_logs.length = 500;
        writeStore(store);
        return entry;
    });
}

async function updateLoyaltyConfig(updates, admin) {
    const before = await getLoyaltyConfig();
    const next = {
        ...before,
        is_enabled: Boolean(updates.is_enabled),
        earn_rate_points: Math.max(0, Number(updates.earn_rate_points ?? before.earn_rate_points) || 0),
        earn_per_amount: Math.max(1, Number(updates.earn_per_amount ?? before.earn_per_amount) || 100),
        min_order_amount: Math.max(0, Number(updates.min_order_amount ?? before.min_order_amount) || 0),
        max_points_per_order: Math.max(0, parseInt(updates.max_points_per_order ?? before.max_points_per_order, 10) || 0),
        points_expiry_days: Math.max(0, parseInt(updates.points_expiry_days ?? before.points_expiry_days, 10) || 0),
        min_redemption_points: Math.max(0, parseInt(updates.min_redemption_points ?? before.min_redemption_points, 10) || 0),
        redemption_value_per_point: Math.max(0.01, Number(updates.redemption_value_per_point ?? before.redemption_value_per_point) || 1),
        max_redemption_per_order: Math.max(0, parseInt(updates.max_redemption_per_order ?? before.max_redemption_per_order, 10) || 0),
        eligible_on_paid_only: updates.eligible_on_paid_only !== undefined ? Boolean(updates.eligible_on_paid_only) : Boolean(before.eligible_on_paid_only),
        updated_by: admin?.email || String(admin?.id || "admin"),
        updated_at: new Date().toISOString()
    };

    if (isDbOnline()) {
        await pool.query(
            `UPDATE loyalty_configs SET
                is_enabled=$1, earn_rate_points=$2, earn_per_amount=$3, min_order_amount=$4,
                max_points_per_order=$5, points_expiry_days=$6, min_redemption_points=$7,
                redemption_value_per_point=$8, max_redemption_per_order=$9,
                eligible_on_paid_only=$10, updated_by=$11, updated_at=CURRENT_TIMESTAMP
             WHERE id=1`,
            [
                next.is_enabled, next.earn_rate_points, next.earn_per_amount, next.min_order_amount,
                next.max_points_per_order, next.points_expiry_days, next.min_redemption_points,
                next.redemption_value_per_point, next.max_redemption_per_order,
                next.eligible_on_paid_only, next.updated_by
            ]
        );
    } else {
        await withLock(async () => {
            const store = readStore();
            store.loyalty_config = next;
            writeStore(store);
        });
    }

    await recordAuditLog({
        adminId: admin?.id,
        adminEmail: admin?.email,
        module: "loyalty",
        action: "update_loyalty_config",
        reason: updates.reason || "Updated loyalty configuration",
        beforeState: before,
        afterState: next
    });
    return next;
}

async function updateCashbackConfig(updates, admin) {
    const before = await getCashbackConfig();
    const eligibleIds = Array.isArray(updates.eligible_product_ids)
        ? updates.eligible_product_ids.map(String)
        : (before.eligible_product_ids || []);
    const next = {
        ...before,
        is_enabled: Boolean(updates.is_enabled),
        mode: updates.mode === "fixed" ? "fixed" : "percentage",
        cashback_percentage: Math.max(0, Math.min(100, Number(updates.cashback_percentage ?? before.cashback_percentage) || 0)),
        fixed_cashback_amount: Math.max(0, Number(updates.fixed_cashback_amount ?? before.fixed_cashback_amount) || 0),
        eligible_product_ids: eligibleIds,
        min_purchase_amount: Math.max(0, Number(updates.min_purchase_amount ?? before.min_purchase_amount) || 0),
        max_cashback_amount: Math.max(0, Number(updates.max_cashback_amount ?? before.max_cashback_amount) || 0),
        expiry_days: Math.max(0, parseInt(updates.expiry_days ?? before.expiry_days, 10) || 0),
        activation_rule: updates.activation_rule === "on_delivery" ? "on_delivery" : "on_payment",
        updated_by: admin?.email || String(admin?.id || "admin"),
        updated_at: new Date().toISOString()
    };

    if (isDbOnline()) {
        await pool.query(
            `UPDATE cashback_configs SET
                is_enabled=$1, mode=$2, cashback_percentage=$3, fixed_cashback_amount=$4,
                eligible_product_ids=$5, min_purchase_amount=$6, max_cashback_amount=$7,
                expiry_days=$8, activation_rule=$9, updated_by=$10, updated_at=CURRENT_TIMESTAMP
             WHERE id=1`,
            [
                next.is_enabled, next.mode, next.cashback_percentage, next.fixed_cashback_amount,
                JSON.stringify(next.eligible_product_ids), next.min_purchase_amount, next.max_cashback_amount,
                next.expiry_days, next.activation_rule, next.updated_by
            ]
        );
    } else {
        await withLock(async () => {
            const store = readStore();
            store.cashback_config = next;
            writeStore(store);
        });
    }

    await recordAuditLog({
        adminId: admin?.id,
        adminEmail: admin?.email,
        module: "cashback",
        action: "update_cashback_config",
        reason: updates.reason || "Updated cashback configuration",
        beforeState: before,
        afterState: next
    });
    return next;
}

async function updateDepositConfig(updates, admin) {
    const before = await getDepositConfig();
    const next = {
        ...before,
        is_enabled: Boolean(updates.is_enabled),
        default_reward_amount: Math.max(0, Number(updates.default_reward_amount ?? before.default_reward_amount) || 0),
        container_rules: (updates.container_rules && typeof updates.container_rules === "object")
            ? updates.container_rules
            : (before.container_rules || {}),
        eligible_product_ids: Array.isArray(updates.eligible_product_ids)
            ? updates.eligible_product_ids.map(String)
            : (before.eligible_product_ids || []),
        claim_condition: ["immediate", "on_payment", "on_delivery"].includes(updates.claim_condition)
            ? updates.claim_condition
            : (before.claim_condition || "on_payment"),
        return_refund_rule: updates.return_refund_rule || before.return_refund_rule || "keep_wallet_reward",
        updated_by: admin?.email || String(admin?.id || "admin"),
        updated_at: new Date().toISOString()
    };

    if (isDbOnline()) {
        await pool.query(
            `UPDATE deposit_configs SET
                is_enabled=$1, default_reward_amount=$2, container_rules=$3,
                eligible_product_ids=$4, claim_condition=$5, return_refund_rule=$6,
                updated_by=$7, updated_at=CURRENT_TIMESTAMP
             WHERE id=1`,
            [
                next.is_enabled, next.default_reward_amount, JSON.stringify(next.container_rules),
                JSON.stringify(next.eligible_product_ids), next.claim_condition, next.return_refund_rule,
                next.updated_by
            ]
        );
    } else {
        await withLock(async () => {
            const store = readStore();
            store.deposit_config = next;
            writeStore(store);
        });
    }

    await recordAuditLog({
        adminId: admin?.id,
        adminEmail: admin?.email,
        module: "deposit",
        action: "update_deposit_config",
        reason: updates.reason || "Updated deposit reward configuration",
        beforeState: before,
        afterState: next
    });
    return next;
}

// ---------------------------------------------------------------------------
// WALLET ENGINE (ATOMIC, NEVER NEGATIVE, FULL LEDGER)
// ---------------------------------------------------------------------------
async function creditWallet({ userId, amount, sourceType, referenceId = null, idempotencyKey = null, description = "" }) {
    const cleanAmt = round2(amount);
    if (!userId || cleanAmt <= 0) {
        throw new Error("Wallet credit requires a valid userId and positive amount");
    }

    if (isDbOnline()) {
        const client = await pool.connect();
        try {
            await client.query("BEGIN");
            if (idempotencyKey) {
                const dup = await client.query("SELECT * FROM wallet_transactions WHERE idempotency_key = $1", [idempotencyKey]);
                if (dup.rows[0]) {
                    const acc = await client.query("SELECT * FROM wallet_accounts WHERE user_id = $1", [userId]);
                    await client.query("COMMIT");
                    return { duplicate: true, transaction: dup.rows[0], account: acc.rows[0] };
                }
            }
            await client.query("INSERT INTO wallet_accounts (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING", [userId]);
            const accRes = await client.query("SELECT * FROM wallet_accounts WHERE user_id = $1 FOR UPDATE", [userId]);
            const cur = accRes.rows[0];
            const newBal = round2(Number(cur.available_balance) + cleanAmt);
            const newCredits = round2(Number(cur.total_credits) + cleanAmt);
            await client.query(
                "UPDATE wallet_accounts SET available_balance=$1, total_credits=$2, updated_at=CURRENT_TIMESTAMP WHERE user_id=$3",
                [newBal, newCredits, userId]
            );
            const txnRef = makeTxnRef("WCR");
            const txnRes = await client.query(
                `INSERT INTO wallet_transactions (txn_ref, user_id, type, source_type, amount, balance_after, reference_id, idempotency_key, status, description)
                 VALUES ($1,$2,'credit',$3,$4,$5,$6,$7,'completed',$8) RETURNING *`,
                [txnRef, userId, sourceType, cleanAmt, newBal, referenceId ? String(referenceId) : null, idempotencyKey, description]
            );
            await client.query("COMMIT");
            return {
                duplicate: false,
                transaction: txnRes.rows[0],
                account: { user_id: userId, available_balance: newBal, total_credits: newCredits, total_debits: Number(cur.total_debits) }
            };
        } catch (err) {
            await client.query("ROLLBACK").catch(() => {});
            throw err;
        } finally {
            client.release();
        }
    }

    return withLock(async () => {
        const store = readStore();
        if (idempotencyKey) {
            const dup = store.wallet_transactions.find(t => t.idempotency_key === idempotencyKey);
            if (dup) {
                const { wallet } = ensureUserAccounts(store, userId);
                return { duplicate: true, transaction: dup, account: wallet };
            }
        }
        const { wallet } = ensureUserAccounts(store, userId);
        wallet.available_balance = round2(wallet.available_balance + cleanAmt);
        wallet.total_credits = round2(wallet.total_credits + cleanAmt);
        wallet.updated_at = new Date().toISOString();

        const txn = {
            id: (store.wallet_transactions[0]?.id || 0) + 1,
            txn_ref: makeTxnRef("WCR"),
            user_id: Number(userId) || String(userId),
            type: "credit",
            source_type: sourceType,
            amount: cleanAmt,
            balance_after: wallet.available_balance,
            reference_id: referenceId ? String(referenceId) : null,
            idempotency_key: idempotencyKey || null,
            status: "completed",
            description,
            created_at: new Date().toISOString()
        };
        store.wallet_transactions.unshift(txn);
        writeStore(store);
        return { duplicate: false, transaction: txn, account: wallet };
    });
}

async function debitWallet({ userId, amount, sourceType, referenceId = null, idempotencyKey = null, description = "" }) {
    const cleanAmt = round2(amount);
    if (!userId || cleanAmt <= 0) {
        throw new Error("Wallet debit requires a valid userId and positive amount");
    }

    if (isDbOnline()) {
        const client = await pool.connect();
        try {
            await client.query("BEGIN");
            if (idempotencyKey) {
                const dup = await client.query("SELECT * FROM wallet_transactions WHERE idempotency_key = $1", [idempotencyKey]);
                if (dup.rows[0]) {
                    const acc = await client.query("SELECT * FROM wallet_accounts WHERE user_id = $1", [userId]);
                    await client.query("COMMIT");
                    return { duplicate: true, transaction: dup.rows[0], account: acc.rows[0] };
                }
            }
            await client.query("INSERT INTO wallet_accounts (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING", [userId]);
            const accRes = await client.query("SELECT * FROM wallet_accounts WHERE user_id = $1 FOR UPDATE", [userId]);
            const cur = accRes.rows[0];
            if (Number(cur.available_balance) < cleanAmt) {
                throw new Error(`Insufficient wallet balance. Available: ₹${Number(cur.available_balance).toFixed(2)}`);
            }
            const newBal = round2(Number(cur.available_balance) - cleanAmt);
            const newDebits = round2(Number(cur.total_debits) + cleanAmt);
            await client.query(
                "UPDATE wallet_accounts SET available_balance=$1, total_debits=$2, updated_at=CURRENT_TIMESTAMP WHERE user_id=$3",
                [newBal, newDebits, userId]
            );
            const txnRef = makeTxnRef("WDB");
            const txnRes = await client.query(
                `INSERT INTO wallet_transactions (txn_ref, user_id, type, source_type, amount, balance_after, reference_id, idempotency_key, status, description)
                 VALUES ($1,$2,'debit',$3,$4,$5,$6,$7,'completed',$8) RETURNING *`,
                [txnRef, userId, sourceType, cleanAmt, newBal, referenceId ? String(referenceId) : null, idempotencyKey, description]
            );
            await client.query("COMMIT");
            return {
                duplicate: false,
                transaction: txnRes.rows[0],
                account: { user_id: userId, available_balance: newBal, total_credits: Number(cur.total_credits), total_debits: newDebits }
            };
        } catch (err) {
            await client.query("ROLLBACK").catch(() => {});
            throw err;
        } finally {
            client.release();
        }
    }

    return withLock(async () => {
        const store = readStore();
        if (idempotencyKey) {
            const dup = store.wallet_transactions.find(t => t.idempotency_key === idempotencyKey);
            if (dup) {
                const { wallet } = ensureUserAccounts(store, userId);
                return { duplicate: true, transaction: dup, account: wallet };
            }
        }
        const { wallet } = ensureUserAccounts(store, userId);
        if (wallet.available_balance < cleanAmt) {
            throw new Error(`Insufficient wallet balance. Available: ₹${wallet.available_balance.toFixed(2)}`);
        }
        wallet.available_balance = round2(wallet.available_balance - cleanAmt);
        wallet.total_debits = round2(wallet.total_debits + cleanAmt);
        wallet.updated_at = new Date().toISOString();

        const txn = {
            id: (store.wallet_transactions[0]?.id || 0) + 1,
            txn_ref: makeTxnRef("WDB"),
            user_id: Number(userId) || String(userId),
            type: "debit",
            source_type: sourceType,
            amount: cleanAmt,
            balance_after: wallet.available_balance,
            reference_id: referenceId ? String(referenceId) : null,
            idempotency_key: idempotencyKey || null,
            status: "completed",
            description,
            created_at: new Date().toISOString()
        };
        store.wallet_transactions.unshift(txn);
        writeStore(store);
        return { duplicate: false, transaction: txn, account: wallet };
    });
}

// ---------------------------------------------------------------------------
// LOYALTY POINTS ENGINE (DEFAULT 0 UNTIL ADMIN ACTIVATES)
// ---------------------------------------------------------------------------
function calculateEligibleLoyaltyPoints(orderAmount, cfg) {
    if (!cfg || !cfg.is_enabled) return 0;
    const rate = Number(cfg.earn_rate_points) || 0;
    const perAmt = Number(cfg.earn_per_amount) || 100;
    if (rate <= 0 || perAmt <= 0) return 0;
    if (Number(orderAmount) < (Number(cfg.min_order_amount) || 0)) return 0;

    let pts = Math.floor((Number(orderAmount) / perAmt) * rate);
    const maxPts = Number(cfg.max_points_per_order) || 0;
    if (maxPts > 0 && pts > maxPts) pts = maxPts;
    return Math.max(0, pts);
}

async function previewLoyaltyRedemption(userId, requestedPoints, orderTotal = null) {
    const cfg = await getLoyaltyConfig();
    const summary = await getCustomerRewardsSummary(userId);
    const available = summary.loyalty.available_points;
    const minRedeem = Number(cfg.min_redemption_points) || 0;
    const valPerPoint = Number(cfg.redemption_value_per_point) || 1;
    const maxPerOrder = Number(cfg.max_redemption_per_order) || 0;

    let points = Math.max(0, parseInt(requestedPoints, 10) || 0);
    if (!cfg.is_enabled) {
        return { eligible: false, reason: "Loyalty points system is currently disabled by admin.", points: 0, discount_amount: 0, available_points: available };
    }
    if (points <= 0) {
        return { eligible: false, reason: "Enter points greater than zero.", points: 0, discount_amount: 0, available_points: available };
    }
    if (points > available) {
        return { eligible: false, reason: `Insufficient loyalty points. Available: ${available}`, points: 0, discount_amount: 0, available_points: available };
    }
    if (minRedeem > 0 && points < minRedeem) {
        return { eligible: false, reason: `Minimum ${minRedeem} points required to redeem.`, points: 0, discount_amount: 0, available_points: available };
    }
    if (maxPerOrder > 0 && points > maxPerOrder) {
        points = maxPerOrder;
    }
    let discount = round2(points * valPerPoint);
    if (orderTotal !== null && Number(orderTotal) > 0 && discount > Number(orderTotal)) {
        discount = round2(Number(orderTotal));
        points = Math.floor(discount / valPerPoint);
        discount = round2(points * valPerPoint);
    }
    return {
        eligible: points > 0,
        reason: null,
        points,
        discount_amount: discount,
        available_points: available,
        redemption_value_per_point: valPerPoint
    };
}

async function awardLoyaltyPoints({ userId, orderId, orderAmount, isPaid = false }) {
    const cfg = await getLoyaltyConfig();
    if (!cfg.is_enabled) return { awarded: 0, reason: "disabled" };
    if (cfg.eligible_on_paid_only && !isPaid) return { awarded: 0, reason: "awaiting_payment" };

    const pts = calculateEligibleLoyaltyPoints(orderAmount, cfg);
    if (pts <= 0) return { awarded: 0, reason: "below_threshold_or_zero_rate" };

    const idemp = `LOY_EARN_${orderId}`;
    const expiresAt = cfg.points_expiry_days > 0
        ? new Date(Date.now() + cfg.points_expiry_days * 86400000).toISOString()
        : null;

    if (isDbOnline()) {
        const client = await pool.connect();
        try {
            await client.query("BEGIN");
            const dup = await client.query("SELECT * FROM loyalty_transactions WHERE idempotency_key = $1", [idemp]);
            if (dup.rows[0]) {
                await client.query("COMMIT");
                return { awarded: 0, duplicate: true };
            }
            await client.query("INSERT INTO loyalty_accounts (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING", [userId]);
            const accRes = await client.query("SELECT * FROM loyalty_accounts WHERE user_id = $1 FOR UPDATE", [userId]);
            const cur = accRes.rows[0];
            const newBal = Number(cur.available_points) + pts;
            const newEarned = Number(cur.total_earned) + pts;
            await client.query(
                "UPDATE loyalty_accounts SET available_points=$1, total_earned=$2, updated_at=CURRENT_TIMESTAMP WHERE user_id=$3",
                [newBal, newEarned, userId]
            );
            await client.query(
                `INSERT INTO loyalty_transactions (user_id, type, points, balance_after, order_id, idempotency_key, description, expires_at)
                 VALUES ($1,'earn',$2,$3,$4,$5,$6,$7)`,
                [userId, pts, newBal, String(orderId), idemp, `Earned ${pts} points on order #${orderId}`, expiresAt]
            );
            await client.query("COMMIT");
            return { awarded: pts, balance_after: newBal };
        } catch (err) {
            await client.query("ROLLBACK").catch(() => {});
            throw err;
        } finally {
            client.release();
        }
    }

    return withLock(async () => {
        const store = readStore();
        if (store.loyalty_transactions.some(t => t.idempotency_key === idemp)) {
            return { awarded: 0, duplicate: true };
        }
        const { loyalty } = ensureUserAccounts(store, userId);
        loyalty.available_points += pts;
        loyalty.total_earned += pts;
        loyalty.updated_at = new Date().toISOString();
        store.loyalty_transactions.unshift({
            id: (store.loyalty_transactions[0]?.id || 0) + 1,
            user_id: Number(userId) || String(userId),
            type: "earn",
            points: pts,
            balance_after: loyalty.available_points,
            order_id: String(orderId),
            idempotency_key: idemp,
            description: `Earned ${pts} points on order #${orderId}`,
            expires_at: expiresAt,
            created_at: new Date().toISOString()
        });
        writeStore(store);
        return { awarded: pts, balance_after: loyalty.available_points };
    });
}

async function redeemLoyaltyPoints({ userId, points, orderId = null, creditToWallet = false, idempotencyKey = null }) {
    const preview = await previewLoyaltyRedemption(userId, points, null);
    if (!preview.eligible) {
        throw new Error(preview.reason || "Points cannot be redeemed");
    }
    const ptsToRedeem = preview.points;
    const discountVal = preview.discount_amount;
    const idemp = idempotencyKey || (orderId ? `LOY_REDEEM_${orderId}` : makeTxnRef("LRED"));

    if (isDbOnline()) {
        const client = await pool.connect();
        try {
            await client.query("BEGIN");
            const dup = await client.query("SELECT * FROM loyalty_transactions WHERE idempotency_key = $1", [idemp]);
            if (dup.rows[0]) {
                await client.query("COMMIT");
                return { duplicate: true, points_redeemed: 0, discount_amount: 0 };
            }
            const accRes = await client.query("SELECT * FROM loyalty_accounts WHERE user_id = $1 FOR UPDATE", [userId]);
            const cur = accRes.rows[0];
            if (!cur || Number(cur.available_points) < ptsToRedeem) {
                throw new Error("Insufficient loyalty points balance");
            }
            const newBal = Number(cur.available_points) - ptsToRedeem;
            const newRedeemed = Number(cur.total_redeemed) + ptsToRedeem;
            await client.query(
                "UPDATE loyalty_accounts SET available_points=$1, total_redeemed=$2, updated_at=CURRENT_TIMESTAMP WHERE user_id=$3",
                [newBal, newRedeemed, userId]
            );
            await client.query(
                `INSERT INTO loyalty_transactions (user_id, type, points, balance_after, order_id, idempotency_key, description)
                 VALUES ($1,'redeem',$2,$3,$4,$5,$6)`,
                [userId, -ptsToRedeem, newBal, orderId ? String(orderId) : null, idemp,
                 creditToWallet ? `Converted ${ptsToRedeem} points to ₹${discountVal} wallet credit` : `Redeemed ${ptsToRedeem} points on order #${orderId}`]
            );
            await client.query("COMMIT");
        } catch (err) {
            await client.query("ROLLBACK").catch(() => {});
            throw err;
        } finally {
            client.release();
        }
    } else {
        const res = await withLock(async () => {
            const store = readStore();
            if (store.loyalty_transactions.some(t => t.idempotency_key === idemp)) {
                return { duplicate: true };
            }
            const { loyalty } = ensureUserAccounts(store, userId);
            if (loyalty.available_points < ptsToRedeem) {
                throw new Error("Insufficient loyalty points balance");
            }
            loyalty.available_points -= ptsToRedeem;
            loyalty.total_redeemed += ptsToRedeem;
            loyalty.updated_at = new Date().toISOString();
            store.loyalty_transactions.unshift({
                id: (store.loyalty_transactions[0]?.id || 0) + 1,
                user_id: Number(userId) || String(userId),
                type: "redeem",
                points: -ptsToRedeem,
                balance_after: loyalty.available_points,
                order_id: orderId ? String(orderId) : null,
                idempotency_key: idemp,
                description: creditToWallet
                    ? `Converted ${ptsToRedeem} points to ₹${discountVal} wallet credit`
                    : `Redeemed ${ptsToRedeem} points on order #${orderId}`,
                created_at: new Date().toISOString()
            });
            writeStore(store);
            return { duplicate: false };
        });
        if (res.duplicate) return { duplicate: true, points_redeemed: 0, discount_amount: 0 };
    }

    if (creditToWallet) {
        await creditWallet({
            userId,
            amount: discountVal,
            sourceType: "loyalty_redeem",
            referenceId: idemp,
            idempotencyKey: `WAL_${idemp}`,
            description: `Loyalty points redemption (${ptsToRedeem} pts)`
        });
    }

    return { duplicate: false, points_redeemed: ptsToRedeem, discount_amount: discountVal };
}

async function reverseLoyaltyForOrder(userId, orderId, reason = "Order cancelled/refunded") {
    const idemp = `LOY_REV_${orderId}`;
    const earnIdemp = `LOY_EARN_${orderId}`;

    if (isDbOnline()) {
        const client = await pool.connect();
        try {
            await client.query("BEGIN");
            const already = await client.query("SELECT id FROM loyalty_transactions WHERE idempotency_key = $1", [idemp]);
            if (already.rows[0]) {
                await client.query("COMMIT");
                return { reversed: 0 };
            }
            const earned = await client.query("SELECT points FROM loyalty_transactions WHERE idempotency_key = $1", [earnIdemp]);
            const ptsEarned = earned.rows[0] ? Number(earned.rows[0].points) : 0;
            if (ptsEarned <= 0) {
                await client.query("COMMIT");
                return { reversed: 0 };
            }
            const accRes = await client.query("SELECT * FROM loyalty_accounts WHERE user_id = $1 FOR UPDATE", [userId]);
            const cur = accRes.rows[0];
            const deduct = Math.min(ptsEarned, cur ? Number(cur.available_points) : 0);
            const newBal = Math.max(0, (cur ? Number(cur.available_points) : 0) - deduct);
            await client.query(
                "UPDATE loyalty_accounts SET available_points=$1, updated_at=CURRENT_TIMESTAMP WHERE user_id=$2",
                [newBal, userId]
            );
            await client.query(
                `INSERT INTO loyalty_transactions (user_id, type, points, balance_after, order_id, idempotency_key, description)
                 VALUES ($1,'reverse',$2,$3,$4,$5,$6)`,
                [userId, -deduct, newBal, String(orderId), idemp, `${reason} (#${orderId})`]
            );
            await client.query("COMMIT");
            return { reversed: deduct };
        } catch (err) {
            await client.query("ROLLBACK").catch(() => {});
            throw err;
        } finally {
            client.release();
        }
    }

    return withLock(async () => {
        const store = readStore();
        if (store.loyalty_transactions.some(t => t.idempotency_key === idemp)) return { reversed: 0 };
        const earnTxn = store.loyalty_transactions.find(t => t.idempotency_key === earnIdemp);
        if (!earnTxn || earnTxn.points <= 0) return { reversed: 0 };
        const { loyalty } = ensureUserAccounts(store, userId);
        const deduct = Math.min(earnTxn.points, loyalty.available_points);
        loyalty.available_points = Math.max(0, loyalty.available_points - deduct);
        loyalty.updated_at = new Date().toISOString();
        store.loyalty_transactions.unshift({
            id: (store.loyalty_transactions[0]?.id || 0) + 1,
            user_id: Number(userId) || String(userId),
            type: "reverse",
            points: -deduct,
            balance_after: loyalty.available_points,
            order_id: String(orderId),
            idempotency_key: idemp,
            description: `${reason} (#${orderId})`,
            created_at: new Date().toISOString()
        });
        writeStore(store);
        return { reversed: deduct };
    });
}

// ---------------------------------------------------------------------------
// CASHBACK ENGINE (SEPARATE FROM LOYALTY POINTS)
// ---------------------------------------------------------------------------
async function awardCashbackForOrder({ userId, orderId, orderAmount, items = [], trigger = "on_payment" }) {
    const cfg = await getCashbackConfig();
    if (!cfg.is_enabled) return { awarded: 0, reason: "disabled" };
    if (cfg.activation_rule !== trigger) return { awarded: 0, reason: "trigger_mismatch" };
    if (Number(orderAmount) < (Number(cfg.min_purchase_amount) || 0)) return { awarded: 0, reason: "below_min_purchase" };

    let eligibleAmount = Number(orderAmount) || 0;
    const eligibleIds = Array.isArray(cfg.eligible_product_ids) ? cfg.eligible_product_ids.map(String) : [];
    if (eligibleIds.length > 0 && Array.isArray(items) && items.length > 0) {
        eligibleAmount = items
            .filter(it => eligibleIds.includes(String(it.product_id || it.id)))
            .reduce((sum, it) => sum + (Number(it.price || 0) * Number(it.quantity || 1)), 0);
        if (eligibleAmount <= 0) return { awarded: 0, reason: "no_eligible_products" };
    }

    let cb = cfg.mode === "fixed"
        ? round2(cfg.fixed_cashback_amount)
        : round2((eligibleAmount * (Number(cfg.cashback_percentage) || 0)) / 100);
    const maxCb = Number(cfg.max_cashback_amount) || 0;
    if (maxCb > 0 && cb > maxCb) cb = round2(maxCb);
    if (cb <= 0) return { awarded: 0, reason: "zero_amount" };

    const idemp = `CB_EARN_${orderId}`;
    const expiresAt = cfg.expiry_days > 0 ? new Date(Date.now() + cfg.expiry_days * 86400000).toISOString() : null;

    if (isDbOnline()) {
        const client = await pool.connect();
        try {
            await client.query("BEGIN");
            const dup = await client.query("SELECT id FROM cashback_transactions WHERE idempotency_key = $1", [idemp]);
            if (dup.rows[0]) {
                await client.query("COMMIT");
                return { awarded: 0, duplicate: true };
            }
            await client.query("INSERT INTO cashback_accounts (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING", [userId]);
            const accRes = await client.query("SELECT * FROM cashback_accounts WHERE user_id = $1 FOR UPDATE", [userId]);
            const cur = accRes.rows[0];
            const newAvail = round2(Number(cur.available_cashback) + cb);
            const newEarned = round2(Number(cur.earned_total) + cb);
            await client.query(
                "UPDATE cashback_accounts SET available_cashback=$1, earned_total=$2, updated_at=CURRENT_TIMESTAMP WHERE user_id=$3",
                [newAvail, newEarned, userId]
            );
            await client.query(
                `INSERT INTO cashback_transactions (user_id, type, amount, status, order_id, idempotency_key, description, expires_at)
                 VALUES ($1,'earn',$2,'available',$3,$4,$5,$6)`,
                [userId, cb, String(orderId), idemp, `Earned ₹${cb} cashback on order #${orderId}`, expiresAt]
            );
            await client.query("COMMIT");
            return { awarded: cb, available_cashback: newAvail };
        } catch (err) {
            await client.query("ROLLBACK").catch(() => {});
            throw err;
        } finally {
            client.release();
        }
    }

    return withLock(async () => {
        const store = readStore();
        if (store.cashback_transactions.some(t => t.idempotency_key === idemp)) return { awarded: 0, duplicate: true };
        const { cashback } = ensureUserAccounts(store, userId);
        cashback.available_cashback = round2(cashback.available_cashback + cb);
        cashback.earned_total = round2(cashback.earned_total + cb);
        cashback.updated_at = new Date().toISOString();
        store.cashback_transactions.unshift({
            id: (store.cashback_transactions[0]?.id || 0) + 1,
            user_id: Number(userId) || String(userId),
            type: "earn",
            amount: cb,
            status: "available",
            order_id: String(orderId),
            idempotency_key: idemp,
            description: `Earned ₹${cb} cashback on order #${orderId}`,
            expires_at: expiresAt,
            created_at: new Date().toISOString()
        });
        writeStore(store);
        return { awarded: cb, available_cashback: cashback.available_cashback };
    });
}

async function claimCashbackToWallet(userId, amount = null) {
    let claimedAmt = 0;
    const idemp = makeTxnRef("CBCLAIM");

    if (isDbOnline()) {
        const client = await pool.connect();
        try {
            await client.query("BEGIN");
            const accRes = await client.query("SELECT * FROM cashback_accounts WHERE user_id = $1 FOR UPDATE", [userId]);
            const cur = accRes.rows[0];
            const avail = cur ? Number(cur.available_cashback) : 0;
            claimedAmt = amount !== null ? round2(Math.min(avail, Number(amount))) : round2(avail);
            if (claimedAmt <= 0) throw new Error("No available cashback to claim.");
            const newAvail = round2(avail - claimedAmt);
            const newClaimed = round2(Number(cur.claimed_total) + claimedAmt);
            const newRedeemed = round2(Number(cur.redeemed_total) + claimedAmt);
            await client.query(
                "UPDATE cashback_accounts SET available_cashback=$1, claimed_total=$2, redeemed_total=$3, updated_at=CURRENT_TIMESTAMP WHERE user_id=$4",
                [newAvail, newClaimed, newRedeemed, userId]
            );
            await client.query(
                `INSERT INTO cashback_transactions (user_id, type, amount, status, idempotency_key, description)
                 VALUES ($1,'claim',$2,'claimed',$3,$4)`,
                [userId, claimedAmt, idemp, `Claimed ₹${claimedAmt} cashback to wallet`]
            );
            await client.query("COMMIT");
        } catch (err) {
            await client.query("ROLLBACK").catch(() => {});
            throw err;
        } finally {
            client.release();
        }
    } else {
        await withLock(async () => {
            const store = readStore();
            const { cashback } = ensureUserAccounts(store, userId);
            const avail = cashback.available_cashback;
            claimedAmt = amount !== null ? round2(Math.min(avail, Number(amount))) : round2(avail);
            if (claimedAmt <= 0) throw new Error("No available cashback to claim.");
            cashback.available_cashback = round2(avail - claimedAmt);
            cashback.claimed_total = round2(cashback.claimed_total + claimedAmt);
            cashback.redeemed_total = round2(cashback.redeemed_total + claimedAmt);
            cashback.updated_at = new Date().toISOString();
            store.cashback_transactions.unshift({
                id: (store.cashback_transactions[0]?.id || 0) + 1,
                user_id: Number(userId) || String(userId),
                type: "claim",
                amount: claimedAmt,
                status: "claimed",
                order_id: null,
                idempotency_key: idemp,
                description: `Claimed ₹${claimedAmt} cashback to wallet`,
                created_at: new Date().toISOString()
            });
            writeStore(store);
        });
    }

    const walletRes = await creditWallet({
        userId,
        amount: claimedAmt,
        sourceType: "cashback_claim",
        referenceId: idemp,
        idempotencyKey: `WAL_${idemp}`,
        description: `Cashback claimed to THULIRVA Wallet`
    });
    return { claimed_amount: claimedAmt, wallet: walletRes.account };
}

// ---------------------------------------------------------------------------
// BOTTLE / MILK CAN DEPOSIT REWARD ENGINE
// ---------------------------------------------------------------------------
async function createDepositRecord({ userId, orderId = null, productId = null, containerType = "glass_bottle_1l", depositAmountPaid, eligibleRewardAmount = null, referenceCode = null, status = "eligible", notes = "" }) {
    const cfg = await getDepositConfig();
    const paid = round2(depositAmountPaid);
    let reward = eligibleRewardAmount !== null
        ? round2(eligibleRewardAmount)
        : round2((cfg.container_rules && cfg.container_rules[containerType] !== undefined)
            ? cfg.container_rules[containerType]
            : (cfg.default_reward_amount || 0));

    const refCode = referenceCode || makeTxnRef("DEP");

    if (isDbOnline()) {
        const dup = await pool.query("SELECT * FROM deposit_records WHERE reference_code = $1", [refCode]);
        if (dup.rows[0]) return { duplicate: true, record: dup.rows[0] };
        const res = await pool.query(
            `INSERT INTO deposit_records (user_id, order_id, product_id, container_type, deposit_amount_paid, eligible_reward_amount, reference_code, status, notes)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
            [userId, orderId ? String(orderId) : null, productId ? String(productId) : null, containerType, paid, reward, refCode, status, notes]
        );
        return { duplicate: false, record: res.rows[0] };
    }

    return withLock(async () => {
        const store = readStore();
        const dup = store.deposit_records.find(r => r.reference_code === refCode);
        if (dup) return { duplicate: true, record: dup };
        const rec = {
            id: (store.deposit_records[0]?.id || 0) + 1,
            user_id: Number(userId) || String(userId),
            order_id: orderId ? String(orderId) : null,
            product_id: productId ? String(productId) : null,
            container_type: containerType,
            deposit_amount_paid: paid,
            eligible_reward_amount: reward,
            reference_code: refCode,
            status,
            claimed_at: null,
            wallet_txn_id: null,
            notes,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString()
        };
        store.deposit_records.unshift(rec);
        writeStore(store);
        return { duplicate: false, record: rec };
    });
}

async function claimDepositReward(userId, depositId) {
    const cfg = await getDepositConfig();
    if (!cfg.is_enabled) {
        throw new Error("Deposit rewards are currently disabled by admin.");
    }

    let claimedRecord = null;
    let rewardAmount = 0;

    if (isDbOnline()) {
        const client = await pool.connect();
        try {
            await client.query("BEGIN");
            const res = await client.query(
                "SELECT * FROM deposit_records WHERE id = $1 AND user_id = $2 FOR UPDATE",
                [depositId, userId]
            );
            const rec = res.rows[0];
            if (!rec) throw new Error("Deposit record not found.");
            if (rec.status === "claimed") throw new Error("This deposit reward has already been claimed.");
            if (rec.status !== "eligible") throw new Error(`Deposit reward is currently '${rec.status}' and not eligible to claim.`);
            rewardAmount = round2(rec.eligible_reward_amount);
            if (rewardAmount <= 0) throw new Error("No reward amount configured for this deposit.");

            const walletIdemp = `DEP_CLAIM_${rec.reference_code}`;
            await client.query(
                "UPDATE deposit_records SET status='claimed', claimed_at=CURRENT_TIMESTAMP, updated_at=CURRENT_TIMESTAMP WHERE id=$1",
                [rec.id]
            );
            await client.query("COMMIT");
            const walletRes = await creditWallet({
                userId,
                amount: rewardAmount,
                sourceType: "deposit_reward",
                referenceId: rec.reference_code,
                idempotencyKey: walletIdemp,
                description: `Bottle/container deposit reward claimed (${rec.container_type} • ${rec.reference_code})`
            });
            await pool.query("UPDATE deposit_records SET wallet_txn_id=$1 WHERE id=$2", [walletRes.transaction.txn_ref, rec.id]);
            const updated = await pool.query("SELECT * FROM deposit_records WHERE id=$1", [rec.id]);
            return { record: updated.rows[0], wallet: walletRes.account, transaction: walletRes.transaction };
        } catch (err) {
            await client.query("ROLLBACK").catch(() => {});
            throw err;
        } finally {
            client.release();
        }
    }

    let refCode = "";
    let cType = "";
    await withLock(async () => {
        const store = readStore();
        const rec = store.deposit_records.find(r => String(r.id) === String(depositId) && String(r.user_id) === String(userId));
        if (!rec) throw new Error("Deposit record not found.");
        if (rec.status === "claimed") throw new Error("This deposit reward has already been claimed.");
        if (rec.status !== "eligible") throw new Error(`Deposit reward is currently '${rec.status}' and not eligible to claim.`);
        rewardAmount = round2(rec.eligible_reward_amount);
        if (rewardAmount <= 0) throw new Error("No reward amount configured for this deposit.");
        rec.status = "claimed";
        rec.claimed_at = new Date().toISOString();
        rec.updated_at = rec.claimed_at;
        refCode = rec.reference_code;
        cType = rec.container_type;
        claimedRecord = rec;
        writeStore(store);
    });

    const walletRes = await creditWallet({
        userId,
        amount: rewardAmount,
        sourceType: "deposit_reward",
        referenceId: refCode,
        idempotencyKey: `DEP_CLAIM_${refCode}`,
        description: `Bottle/container deposit reward claimed (${cType} • ${refCode})`
    });

    await withLock(async () => {
        const store = readStore();
        const rec = store.deposit_records.find(r => String(r.id) === String(depositId));
        if (rec) {
            rec.wallet_txn_id = walletRes.transaction.txn_ref;
            writeStore(store);
            claimedRecord = rec;
        }
    });

    return { record: claimedRecord, wallet: walletRes.account, transaction: walletRes.transaction };
}

// ---------------------------------------------------------------------------
// SUMMARY & ADMIN QUERIES
// ---------------------------------------------------------------------------
async function getCustomerRewardsSummary(userId) {
    const uid = String(userId);
    const [loyaltyCfg, cashbackCfg, depositCfg] = await Promise.all([
        getLoyaltyConfig(),
        getCashbackConfig(),
        getDepositConfig()
    ]);

    if (isDbOnline()) {
        const [walAcc, walTxns, loyAcc, loyTxns, cbAcc, cbTxns, deps] = await Promise.all([
            pool.query("SELECT * FROM wallet_accounts WHERE user_id=$1", [userId]),
            pool.query("SELECT * FROM wallet_transactions WHERE user_id=$1 ORDER BY created_at DESC LIMIT 100", [userId]),
            pool.query("SELECT * FROM loyalty_accounts WHERE user_id=$1", [userId]),
            pool.query("SELECT * FROM loyalty_transactions WHERE user_id=$1 ORDER BY created_at DESC LIMIT 100", [userId]),
            pool.query("SELECT * FROM cashback_accounts WHERE user_id=$1", [userId]),
            pool.query("SELECT * FROM cashback_transactions WHERE user_id=$1 ORDER BY created_at DESC LIMIT 100", [userId]),
            pool.query("SELECT * FROM deposit_records WHERE user_id=$1 ORDER BY created_at DESC LIMIT 100", [userId])
        ]);

        const wallet = walAcc.rows[0] || { user_id: userId, available_balance: 0, total_credits: 0, total_debits: 0 };
        const loyalty = loyAcc.rows[0] || { user_id: userId, available_points: 0, total_earned: 0, total_redeemed: 0, total_expired: 0 };
        const cashback = cbAcc.rows[0] || { user_id: userId, earned_total: 0, available_cashback: 0, claimed_total: 0, redeemed_total: 0 };
        const deposits = deps.rows || [];

        return buildSummaryResponse({
            wallet, walletTxns: walTxns.rows,
            loyalty, loyaltyTxns: loyTxns.rows,
            cashback, cashbackTxns: cbTxns.rows,
            deposits, loyaltyCfg, cashbackCfg, depositCfg
        });
    }

    const store = readStore();
    const { wallet, loyalty, cashback } = ensureUserAccounts(store, uid);
    const walletTxns = store.wallet_transactions.filter(t => String(t.user_id) === uid).slice(0, 100);
    const loyaltyTxns = store.loyalty_transactions.filter(t => String(t.user_id) === uid).slice(0, 100);
    const cashbackTxns = store.cashback_transactions.filter(t => String(t.user_id) === uid).slice(0, 100);
    const deposits = store.deposit_records.filter(d => String(d.user_id) === uid).slice(0, 100);

    return buildSummaryResponse({
        wallet, walletTxns,
        loyalty, loyaltyTxns,
        cashback, cashbackTxns,
        deposits, loyaltyCfg, cashbackCfg, depositCfg
    });
}

function buildSummaryResponse({ wallet, walletTxns, loyalty, loyaltyTxns, cashback, cashbackTxns, deposits, loyaltyCfg, cashbackCfg, depositCfg }) {
    const totalDepositsPaid = round2(deposits.reduce((s, d) => s + Number(d.deposit_amount_paid || 0), 0));
    const eligibleRewards = round2(deposits.filter(d => d.status === "eligible").reduce((s, d) => s + Number(d.eligible_reward_amount || 0), 0));
    const claimedRewards = round2(deposits.filter(d => d.status === "claimed").reduce((s, d) => s + Number(d.eligible_reward_amount || 0), 0));
    const pendingRewards = round2(deposits.filter(d => d.status === "pending").reduce((s, d) => s + Number(d.eligible_reward_amount || 0), 0));

    return {
        wallet: {
            available_balance: round2(wallet.available_balance),
            total_credits: round2(wallet.total_credits),
            total_debits: round2(wallet.total_debits),
            pending_rewards: round2(pendingRewards + eligibleRewards + Number(cashback.available_cashback || 0)),
            claimed_rewards: round2(claimedRewards + Number(cashback.claimed_total || 0)),
            transactions: walletTxns
        },
        loyalty: {
            available_points: Number(loyalty.available_points || 0),
            total_earned: Number(loyalty.total_earned || 0),
            total_redeemed: Number(loyalty.total_redeemed || 0),
            total_expired: Number(loyalty.total_expired || 0),
            point_value_inr: round2(Number(loyalty.available_points || 0) * Number(loyaltyCfg.redemption_value_per_point || 1)),
            transactions: loyaltyTxns
        },
        cashback: {
            earned_total: round2(cashback.earned_total),
            available_cashback: round2(cashback.available_cashback),
            claimed_total: round2(cashback.claimed_total),
            redeemed_total: round2(cashback.redeemed_total),
            transactions: cashbackTxns
        },
        deposits: {
            total_deposits_paid: totalDepositsPaid,
            eligible_rewards: eligibleRewards,
            claimed_rewards: claimedRewards,
            pending_rewards: pendingRewards,
            records: deposits
        },
        configs: {
            loyalty: {
                is_enabled: Boolean(loyaltyCfg.is_enabled),
                earn_rate_points: Number(loyaltyCfg.earn_rate_points || 0),
                earn_per_amount: Number(loyaltyCfg.earn_per_amount || 100),
                min_order_amount: Number(loyaltyCfg.min_order_amount || 0),
                max_points_per_order: Number(loyaltyCfg.max_points_per_order || 0),
                points_expiry_days: Number(loyaltyCfg.points_expiry_days || 0),
                min_redemption_points: Number(loyaltyCfg.min_redemption_points || 0),
                redemption_value_per_point: Number(loyaltyCfg.redemption_value_per_point || 1),
                max_redemption_per_order: Number(loyaltyCfg.max_redemption_per_order || 0)
            },
            cashback: {
                is_enabled: Boolean(cashbackCfg.is_enabled),
                mode: cashbackCfg.mode,
                cashback_percentage: Number(cashbackCfg.cashback_percentage || 0),
                fixed_cashback_amount: Number(cashbackCfg.fixed_cashback_amount || 0),
                min_purchase_amount: Number(cashbackCfg.min_purchase_amount || 0),
                max_cashback_amount: Number(cashbackCfg.max_cashback_amount || 0),
                expiry_days: Number(cashbackCfg.expiry_days || 0)
            },
            deposit: {
                is_enabled: Boolean(depositCfg.is_enabled),
                default_reward_amount: Number(depositCfg.default_reward_amount || 0),
                container_rules: depositCfg.container_rules || {},
                claim_condition: depositCfg.claim_condition || "on_payment",
                return_refund_rule: depositCfg.return_refund_rule || "keep_wallet_reward"
            }
        }
    };
}

async function listAllDeposits(limit = 100) {
    if (isDbOnline()) {
        const res = await pool.query("SELECT * FROM deposit_records ORDER BY created_at DESC LIMIT $1", [limit]);
        return res.rows;
    }
    return readStore().deposit_records.slice(0, limit);
}

async function listAuditLogs(limit = 100) {
    if (isDbOnline()) {
        const res = await pool.query("SELECT * FROM admin_audit_logs ORDER BY created_at DESC LIMIT $1", [limit]);
        return res.rows;
    }
    return readStore().admin_audit_logs.slice(0, limit);
}

async function adjustDepositRecord(depositId, { status, eligible_reward_amount, notes }, admin) {
    if (isDbOnline()) {
        const curRes = await pool.query("SELECT * FROM deposit_records WHERE id=$1", [depositId]);
        const before = curRes.rows[0];
        if (!before) throw new Error("Deposit record not found");
        const nextStatus = status || before.status;
        const nextReward = eligible_reward_amount !== undefined ? round2(eligible_reward_amount) : before.eligible_reward_amount;
        const nextNotes = notes !== undefined ? notes : before.notes;
        const upd = await pool.query(
            "UPDATE deposit_records SET status=$1, eligible_reward_amount=$2, notes=$3, updated_at=CURRENT_TIMESTAMP WHERE id=$4 RETURNING *",
            [nextStatus, nextReward, nextNotes, depositId]
        );
        await recordAuditLog({
            adminId: admin?.id,
            adminEmail: admin?.email,
            module: "deposit",
            action: "adjust_deposit_record",
            targetUserId: before.user_id,
            reason: notes || `Adjusted deposit #${depositId}`,
            beforeState: before,
            afterState: upd.rows[0]
        });
        return upd.rows[0];
    }

    let before = null;
    let after = null;
    await withLock(async () => {
        const store = readStore();
        const rec = store.deposit_records.find(r => String(r.id) === String(depositId));
        if (!rec) throw new Error("Deposit record not found");
        before = { ...rec };
        if (status) rec.status = status;
        if (eligible_reward_amount !== undefined) rec.eligible_reward_amount = round2(eligible_reward_amount);
        if (notes !== undefined) rec.notes = notes;
        rec.updated_at = new Date().toISOString();
        after = { ...rec };
        writeStore(store);
    });

    await recordAuditLog({
        adminId: admin?.id,
        adminEmail: admin?.email,
        module: "deposit",
        action: "adjust_deposit_record",
        targetUserId: before.user_id,
        reason: notes || `Adjusted deposit #${depositId}`,
        beforeState: before,
        afterState: after
    });
    return after;
}

module.exports = {
    getLoyaltyConfig,
    getCashbackConfig,
    getDepositConfig,
    updateLoyaltyConfig,
    updateCashbackConfig,
    updateDepositConfig,
    creditWallet,
    debitWallet,
    previewLoyaltyRedemption,
    awardLoyaltyPoints,
    redeemLoyaltyPoints,
    reverseLoyaltyForOrder,
    awardCashbackForOrder,
    claimCashbackToWallet,
    createDepositRecord,
    claimDepositReward,
    getCustomerRewardsSummary,
    listAllDeposits,
    listAuditLogs,
    adjustDepositRecord,
    recordAuditLog
};

