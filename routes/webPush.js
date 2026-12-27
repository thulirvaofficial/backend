const express = require("express");
const jwt = require("jsonwebtoken");
const { authenticateToken } = require("../middleware/auth");
const {
    getPublicVapidKey,
    saveWebPushSubscription,
    removeWebPushSubscription,
    sendWebPushToUser
} = require("../services/webPushService");

const router = express.Router();

router.get("/vapid-public-key", (req, res) => {
    res.json({ success: true, publicKey: getPublicVapidKey() });
});

router.post("/subscribe", async (req, res) => {
    try {
        let userId = req.body.user_id || null;
        let role = req.body.role || "customer";
        const authHeader = req.headers.authorization;
        if (authHeader && authHeader.startsWith("Bearer ")) {
            try {
                const { verifyToken } = require("../utils/jwtConfig");
                const decoded = verifyToken(authHeader.slice(7));
                userId = decoded.partner_id || decoded.id || userId;
                role = decoded.role || role;
            } catch (_) {}
        }

        const saved = await saveWebPushSubscription({
            userId,
            role,
            subscription: req.body.subscription || req.body,
            platform: req.body.platform || "web",
            userAgent: req.headers["user-agent"] || ""
        });

        res.json({ success: true, message: "Web Push subscription registered.", subscription: saved });
    } catch (err) {
        res.status(400).json({ success: false, message: err.message });
    }
});

router.post("/unsubscribe", async (req, res) => {
    try {
        await removeWebPushSubscription(req.body.endpoint);
        res.json({ success: true, message: "Web Push subscription deactivated." });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/test", authenticateToken, async (req, res) => {
    try {
        const userId = req.user.partner_id || req.user.id;
        const result = await sendWebPushToUser({
            userId,
            role: req.user.role || "customer",
            title: req.body.title || "THULIRVA Notifications Active",
            message: req.body.message || "You will receive real-time updates for your orders and deliveries.",
            url: req.body.url || "/pages/account.html",
            serviceType: req.body.service_type || "daily_essentials"
        });
        res.json({ success: true, ...result });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

module.exports = router;

