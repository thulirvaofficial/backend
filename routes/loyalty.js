const express = require("express");
const loyaltyService = require("../services/loyaltyService");
const { authenticateToken, adminOnly } = require("../middleware/auth");

const router = express.Router();

router.get("/config", async (req, res) => {
    try {
        const config = await loyaltyService.getConfig();
        res.json({ success: true, config });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.get("/summary", authenticateToken, async (req, res) => {
    try {
        const summary = await loyaltyService.getCustomerSummary(req.user.id);
        res.json({ success: true, ...summary });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/redeem", authenticateToken, async (req, res) => {
    try {
        const { points, idempotency_key, reference_id, description } = req.body;
        const result = await loyaltyService.redeemPoints({
            userId: req.user.id,
            pointsToRedeem: points,
            idempotencyKey: idempotency_key || null,
            referenceId: reference_id || null,
            description: description || "Points redeemed"
        });
        res.json({ success: true, ...result });
    } catch (err) {
        res.status(400).json({ success: false, message: err.message });
    }
});

router.get("/admin/config", authenticateToken, adminOnly, async (req, res) => {
    try {
        const config = await loyaltyService.getConfig();
        res.json({ success: true, config });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.put("/admin/config", authenticateToken, adminOnly, async (req, res) => {
    try {
        const config = await loyaltyService.updateConfig(req.body, req.user?.id || "admin");
        res.json({ success: true, config });
    } catch (err) {
        res.status(400).json({ success: false, message: err.message });
    }
});

router.get("/admin/accounts", authenticateToken, adminOnly, async (req, res) => {
    try {
        const accounts = await loyaltyService.listAdminAccounts(req.query.search || "");
        res.json({ success: true, accounts });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.get("/admin/accounts/:userId/transactions", authenticateToken, adminOnly, async (req, res) => {
    try {
        const summary = await loyaltyService.getCustomerSummary(parseInt(req.params.userId, 10));
        res.json({ success: true, ...summary });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/admin/accounts/:userId/adjust", authenticateToken, adminOnly, async (req, res) => {
    try {
        const userId = parseInt(req.params.userId, 10);
        const { action = "add", points = 0, reason } = req.body;
        const result = await loyaltyService.adminAdjustPoints({
            userId,
            action,
            points,
            reason,
            adminId: req.user?.id || "admin"
        });
        res.json({ success: true, ...result });
    } catch (err) {
        res.status(400).json({ success: false, message: err.message });
    }
});

module.exports = router;
