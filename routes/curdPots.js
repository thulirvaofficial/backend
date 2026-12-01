const express = require("express");
const curdPotService = require("../services/curdPotService");
const { authenticateToken, adminOnly } = require("../middleware/auth");

const router = express.Router();

router.get("/config", async (req, res) => {
    try {
        const config = await curdPotService.getConfig();
        res.json({ success: true, config });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.get("/my-deposits", authenticateToken, async (req, res) => {
    try {
        const deposits = await curdPotService.listDeposits({ userId: req.user.id });
        res.json({ success: true, deposits });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/:id/request-return", authenticateToken, async (req, res) => {
    try {
        const deposit = await curdPotService.requestPotReturn(req.params.id, req.user.id);
        res.json({ success: true, deposit });
    } catch (err) {
        res.status(400).json({ success: false, message: err.message });
    }
});

router.get("/admin/config", authenticateToken, adminOnly, async (req, res) => {
    try {
        const config = await curdPotService.getConfig();
        res.json({ success: true, config });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.put("/admin/config", authenticateToken, adminOnly, async (req, res) => {
    try {
        const config = await curdPotService.updateConfig(req.body, req.user?.id || "admin");
        res.json({ success: true, config });
    } catch (err) {
        res.status(400).json({ success: false, message: err.message });
    }
});

router.get("/admin/deposits", authenticateToken, adminOnly, async (req, res) => {
    try {
        const deposits = await curdPotService.listDeposits({ status: req.query.status || "all" });
        res.json({ success: true, deposits });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/admin/deposits/:id/verify", authenticateToken, adminOnly, async (req, res) => {
    try {
        const result = await curdPotService.verifyPotReturn(req.params.id, req.user?.id || "admin");
        res.json({ success: true, ...result });
    } catch (err) {
        res.status(400).json({ success: false, message: err.message });
    }
});

router.post("/admin/deposits/:id/reject", authenticateToken, adminOnly, async (req, res) => {
    try {
        const deposit = await curdPotService.rejectPotReturn(req.params.id, req.body.reason, req.user?.id || "admin");
        res.json({ success: true, deposit });
    } catch (err) {
        res.status(400).json({ success: false, message: err.message });
    }
});

module.exports = router;
