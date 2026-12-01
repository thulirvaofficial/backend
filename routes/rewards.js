const express = require("express");
const rewardsService = require("../services/rewardsService");
const { pool } = require("../config/database");
const { authenticateToken, adminOnly } = require("../middleware/auth");

const router = express.Router();

router.get("/", async (req, res) => {
    try {
        const rewards = await rewardsService.listRewards({ activeOnly: true });
        res.json({ success: true, rewards });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.get("/my-redemptions", authenticateToken, async (req, res) => {
    try {
        const redemptions = await rewardsService.getMyRedemptions(req.user.id);
        res.json({ success: true, redemptions });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/redeem", authenticateToken, async (req, res) => {
    try {
        const { reward_id, idempotency_key } = req.body;
        if (!reward_id) return res.status(400).json({ success: false, message: "reward_id is required" });
        const result = await rewardsService.redeemReward(req.user.id, reward_id, idempotency_key);
        res.json({ success: true, ...result });
    } catch (err) {
        res.status(400).json({ success: false, message: err.message });
    }
});

router.post("/validate", authenticateToken, async (req, res) => {
    try {
        const { coupon_code, subtotal = 0 } = req.body;
        const r = await pool.query(
            `SELECT rr.*, rc.min_order_value, rc.max_discount
             FROM reward_redemptions rr
             LEFT JOIN rewards_catalog rc ON rc.id = rr.reward_id
             WHERE rr.user_id = $1 AND UPPER(rr.coupon_code) = UPPER($2) AND rr.status = 'active'`,
            [req.user.id, String(coupon_code || "").trim()]
        );
        if (r.rows.length === 0) {
            return res.status(404).json({ success: false, message: "Reward code not found or already used" });
        }
        const red = r.rows[0];
        if (red.expires_at && new Date(red.expires_at) < new Date()) {
            return res.status(400).json({ success: false, message: "This reward has expired" });
        }
        if (Number(subtotal) < Number(red.min_order_value || 0)) {
            return res.status(400).json({
                success: false,
                message: `Minimum order value of ₹${Number(red.min_order_value).toFixed(0)} required for this reward`
            });
        }
        let discount = 0;
        if (red.reward_type === "discount_percent") {
            discount = (Number(subtotal) * Number(red.discount_value || 0)) / 100;
            if (Number(red.max_discount || 0) > 0) discount = Math.min(discount, Number(red.max_discount));
        } else if (red.reward_type === "discount_fixed" || red.reward_type === "custom" || red.reward_type === "curd_pot_return") {
            discount = Number(red.discount_value || 0);
        } else if (red.reward_type === "free_delivery") {
            discount = 0;
        }
        res.json({
            success: true,
            redemption: red,
            discount_amount: Number(Math.min(Number(subtotal), discount).toFixed(2)),
            free_delivery: red.reward_type === "free_delivery"
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.get("/admin/all", authenticateToken, adminOnly, async (req, res) => {
    try {
        const rewards = await rewardsService.listRewards({ activeOnly: false });
        res.json({ success: true, rewards });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/admin", authenticateToken, adminOnly, async (req, res) => {
    try {
        const reward = await rewardsService.createReward(req.body, req.user?.id || "admin");
        res.json({ success: true, reward });
    } catch (err) {
        res.status(400).json({ success: false, message: err.message });
    }
});

router.put("/admin/:id", authenticateToken, adminOnly, async (req, res) => {
    try {
        const reward = await rewardsService.updateReward(req.params.id, req.body, req.user?.id || "admin");
        res.json({ success: true, reward });
    } catch (err) {
        res.status(400).json({ success: false, message: err.message });
    }
});

router.delete("/admin/:id", authenticateToken, adminOnly, async (req, res) => {
    try {
        await rewardsService.deleteReward(req.params.id);
        res.json({ success: true, message: "Reward deleted" });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

module.exports = router;
