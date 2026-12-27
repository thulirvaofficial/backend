const express = require("express");
const fs = require("fs");
const path = require("path");
const { pool, isDbOnline } = require("../config/database");
const { authenticateToken, adminOnly } = require("../middleware/auth");
const rewardsService = require("../services/rewardsService");

const customerRouter = express.Router();
const adminRouter = express.Router();

function sanitizeRewardsError(err, fallback = "Wallet & Rewards service is temporarily unavailable. Please try again.") {
    const msg = String(err?.message || "");
    if (!msg) return fallback;
    if (/relation\s+"|column\s+"|syntax error|constraint|pg_|ECONN|timeout|does not exist|duplicate key|invalid input syntax/i.test(msg)) {
        console.error("[REWARDS DB ERROR]", msg);
        return fallback;
    }
    return msg;
}

// ---------------------------------------------------------------------------
// CUSTOMER ENDPOINTS (ALL AUTHENTICATED — USER ID FROM VERIFIED JWT ONLY)
// ---------------------------------------------------------------------------
customerRouter.get("/summary", authenticateToken, async (req, res) => {
    try {
        const summary = await rewardsService.getCustomerRewardsSummary(req.user.id);
        return res.json({ success: true, ...summary });
    } catch (err) {
        return res.status(500).json({ success: false, message: sanitizeRewardsError(err) });
    }
});

customerRouter.get("/wallet", authenticateToken, async (req, res) => {
    try {
        const summary = await rewardsService.getCustomerRewardsSummary(req.user.id);
        return res.json({ success: true, wallet: summary.wallet });
    } catch (err) {
        return res.status(500).json({ success: false, message: sanitizeRewardsError(err) });
    }
});

customerRouter.get("/loyalty", authenticateToken, async (req, res) => {
    try {
        const summary = await rewardsService.getCustomerRewardsSummary(req.user.id);
        return res.json({ success: true, loyalty: summary.loyalty, config: summary.configs.loyalty });
    } catch (err) {
        return res.status(500).json({ success: false, message: sanitizeRewardsError(err) });
    }
});

customerRouter.post("/loyalty/preview-redeem", authenticateToken, async (req, res) => {
    try {
        const { points, order_total } = req.body;
        const preview = await rewardsService.previewLoyaltyRedemption(req.user.id, points, order_total ?? null);
        return res.json({ success: true, ...preview });
    } catch (err) {
        return res.status(400).json({ success: false, message: sanitizeRewardsError(err, "Unable to preview redemption.") });
    }
});

customerRouter.post("/loyalty/redeem", authenticateToken, async (req, res) => {
    try {
        const { points, idempotency_key } = req.body;
        const result = await rewardsService.redeemLoyaltyPoints({
            userId: req.user.id,
            points,
            creditToWallet: true,
            idempotencyKey: idempotency_key || null
        });
        const summary = await rewardsService.getCustomerRewardsSummary(req.user.id);
        return res.json({ success: true, redemption: result, ...summary });
    } catch (err) {
        return res.status(400).json({ success: false, message: sanitizeRewardsError(err, "Unable to redeem loyalty points.") });
    }
});

customerRouter.get("/cashback", authenticateToken, async (req, res) => {
    try {
        const summary = await rewardsService.getCustomerRewardsSummary(req.user.id);
        return res.json({ success: true, cashback: summary.cashback, config: summary.configs.cashback });
    } catch (err) {
        return res.status(500).json({ success: false, message: sanitizeRewardsError(err) });
    }
});

customerRouter.post("/cashback/claim", authenticateToken, async (req, res) => {
    try {
        const { amount } = req.body || {};
        const result = await rewardsService.claimCashbackToWallet(req.user.id, amount ?? null);
        const summary = await rewardsService.getCustomerRewardsSummary(req.user.id);
        return res.json({ success: true, ...result, ...summary });
    } catch (err) {
        return res.status(400).json({ success: false, message: sanitizeRewardsError(err, "Unable to claim cashback.") });
    }
});

customerRouter.get("/deposits", authenticateToken, async (req, res) => {
    try {
        const summary = await rewardsService.getCustomerRewardsSummary(req.user.id);
        return res.json({ success: true, deposits: summary.deposits, config: summary.configs.deposit });
    } catch (err) {
        return res.status(500).json({ success: false, message: sanitizeRewardsError(err) });
    }
});

customerRouter.post("/deposits/:id/claim", authenticateToken, async (req, res) => {
    try {
        const result = await rewardsService.claimDepositReward(req.user.id, req.params.id);
        const summary = await rewardsService.getCustomerRewardsSummary(req.user.id);
        return res.json({ success: true, claimed: result, ...summary });
    } catch (err) {
        return res.status(400).json({ success: false, message: sanitizeRewardsError(err, "Unable to claim deposit reward.") });
    }
});

// ---------------------------------------------------------------------------
// ADMIN ENDPOINTS (ALL PROTECTED BY authenticateToken + adminOnly)
// ---------------------------------------------------------------------------
adminRouter.use(authenticateToken, adminOnly);

adminRouter.get("/configs", async (req, res) => {
    try {
        const [loyalty, cashback, deposit] = await Promise.all([
            rewardsService.getLoyaltyConfig(),
            rewardsService.getCashbackConfig(),
            rewardsService.getDepositConfig()
        ]);
        return res.json({ success: true, loyalty, cashback, deposit });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

adminRouter.put("/loyalty/config", async (req, res) => {
    try {
        const updated = await rewardsService.updateLoyaltyConfig(req.body || {}, req.user);
        return res.json({ success: true, config: updated });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

adminRouter.put("/cashback/config", async (req, res) => {
    try {
        const updated = await rewardsService.updateCashbackConfig(req.body || {}, req.user);
        return res.json({ success: true, config: updated });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

adminRouter.put("/deposit/config", async (req, res) => {
    try {
        const updated = await rewardsService.updateDepositConfig(req.body || {}, req.user);
        return res.json({ success: true, config: updated });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

adminRouter.get("/deposits", async (req, res) => {
    try {
        const records = await rewardsService.listAllDeposits(200);
        return res.json({ success: true, records });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

adminRouter.post("/deposits/record", async (req, res) => {
    try {
        const { user_id, order_id, product_id, container_type, deposit_amount_paid, eligible_reward_amount, reference_code, status, notes } = req.body;
        if (!user_id || deposit_amount_paid === undefined) {
            return res.status(400).json({ success: false, message: "user_id and deposit_amount_paid are required" });
        }
        const created = await rewardsService.createDepositRecord({
            userId: user_id,
            orderId: order_id || null,
            productId: product_id || null,
            containerType: container_type || "glass_bottle_1l",
            depositAmountPaid: deposit_amount_paid,
            eligibleRewardAmount: eligible_reward_amount ?? null,
            referenceCode: reference_code || null,
            status: status || "eligible",
            notes: notes || "Recorded by admin"
        });
        await rewardsService.recordAuditLog({
            adminId: req.user.id,
            adminEmail: req.user.email,
            module: "deposit",
            action: "create_deposit_record",
            targetUserId: user_id,
            reason: notes || "Admin recorded container deposit",
            afterState: created.record
        });
        return res.json({ success: true, ...created });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

adminRouter.post("/deposits/:id/adjust", async (req, res) => {
    try {
        const updated = await rewardsService.adjustDepositRecord(req.params.id, req.body || {}, req.user);
        return res.json({ success: true, record: updated });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

adminRouter.post("/wallet/adjust", async (req, res) => {
    try {
        const { user_id, type, amount, reason } = req.body;
        if (!user_id || !["credit", "debit"].includes(type) || !amount || Number(amount) <= 0) {
            return res.status(400).json({ success: false, message: "user_id, type (credit|debit), and positive amount are required" });
        }
        if (!reason || String(reason).trim().length < 3) {
            return res.status(400).json({ success: false, message: "Adjustment reason is required for audit trail" });
        }
        const op = type === "credit"
            ? await rewardsService.creditWallet({
                userId: user_id,
                amount,
                sourceType: "admin_adjust",
                referenceId: `ADMIN_${req.user.id}_${Date.now()}`,
                description: `Admin credit: ${reason}`
            })
            : await rewardsService.debitWallet({
                userId: user_id,
                amount,
                sourceType: "admin_adjust",
                referenceId: `ADMIN_${req.user.id}_${Date.now()}`,
                description: `Admin debit: ${reason}`
            });
        await rewardsService.recordAuditLog({
            adminId: req.user.id,
            adminEmail: req.user.email,
            module: "wallet",
            action: `admin_wallet_${type}`,
            targetUserId: user_id,
            reason,
            afterState: { amount, balance_after: op.account.available_balance, txn_ref: op.transaction.txn_ref }
        });
        return res.json({ success: true, ...op });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

adminRouter.get("/customers/:id", async (req, res) => {
    try {
        const targetId = req.params.id;
        const summary = await rewardsService.getCustomerRewardsSummary(targetId);

        let profile = null;
        let orders = [];
        let subscriptions = [];

        if (isDbOnline()) {
            const [uRes, oRes, sRes] = await Promise.all([
                pool.query("SELECT id, name, email, phone, address, city, pincode, role, created_at FROM users WHERE id=$1", [targetId]),
                pool.query("SELECT id, total AS total_amount, total, order_status AS status, order_status, payment_status, payment_method, created_at FROM orders WHERE user_id=$1 ORDER BY created_at DESC LIMIT 20", [targetId]),
                pool.query("SELECT * FROM subscriptions WHERE user_id=$1 ORDER BY created_at DESC LIMIT 20", [targetId]).catch(() => ({ rows: [] }))
            ]);
            profile = uRes.rows[0] || null;
            orders = oRes.rows;
            subscriptions = sRes.rows;
        } else {
            const readDisk = (f) => {
                try {
                    const p = path.resolve(__dirname, "..", "data", f);
                    return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, "utf-8")) : [];
                } catch (_) { return []; }
            };
            const users = readDisk("users.json");
            const u = users.find(x => String(x.id) === String(targetId));
            if (u) {
                const { password, ...safeUser } = u;
                profile = safeUser;
            }
            orders = readDisk("orders.json").filter(o => String(o.user_id) === String(targetId)).slice(0, 20);
            subscriptions = readDisk("subscriptions.json").filter(s => String(s.user_id) === String(targetId)).slice(0, 20);
        }

        return res.json({ success: true, profile, orders, subscriptions, ...summary });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

adminRouter.get("/audit-logs", async (req, res) => {
    try {
        const logs = await rewardsService.listAuditLogs(150);
        return res.json({ success: true, logs });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

module.exports = { customerRouter, adminRouter };

