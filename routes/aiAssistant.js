const express = require("express");
const jwt = require("jsonwebtoken");
const aiAssistantService = require("../services/aiAssistantService");
const { authenticateToken, adminOnly, JWT_SECRET } = require("../middleware/auth");

const router = express.Router();

function optionalAuth(req, res, next) {
    const authHeader = req.headers.authorization || "";
    const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : null;
    if (token) {
        try {
            req.user = jwt.verify(token, JWT_SECRET);
        } catch {
            req.user = null;
        }
    }
    next();
}

router.get("/config", async (req, res) => {
    try {
        const config = await aiAssistantService.getConfig();
        res.json({
            success: true,
            config: {
                is_enabled: config.is_enabled,
                assistant_name: config.assistant_name,
                welcome_message: config.welcome_message,
                escalation_enabled: config.escalation_enabled,
                suggested_questions: config.suggested_questions || []
            }
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.get("/history/:sessionId", optionalAuth, async (req, res) => {
    try {
        const messages = await aiAssistantService.getSessionHistory(req.params.sessionId, req.user?.id || null);
        res.json({ success: true, messages });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/chat", optionalAuth, async (req, res) => {
    try {
        const { session_id, message } = req.body;
        if (!message || !String(message).trim()) {
            return res.status(400).json({ success: false, message: "Message is required" });
        }
        const result = await aiAssistantService.chat({
            sessionId: session_id,
            message: String(message).trim(),
            user: req.user || null
        });
        res.json({ success: true, ...result });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/escalate", authenticateToken, async (req, res) => {
    try {
        const { session_id, subject, description } = req.body;
        const ticket = await aiAssistantService.escalateToTicket({
            sessionId: session_id,
            user: req.user,
            subject,
            description
        });
        res.json({ success: true, ticket });
    } catch (err) {
        res.status(400).json({ success: false, message: err.message });
    }
});

router.get("/admin/config", authenticateToken, adminOnly, async (req, res) => {
    try {
        const config = await aiAssistantService.getConfig();
        res.json({ success: true, config });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.put("/admin/config", authenticateToken, adminOnly, async (req, res) => {
    try {
        const config = await aiAssistantService.updateConfig(req.body, req.user?.id || "admin");
        res.json({ success: true, config });
    } catch (err) {
        res.status(400).json({ success: false, message: err.message });
    }
});

router.get("/admin/conversations", authenticateToken, adminOnly, async (req, res) => {
    try {
        const conversations = await aiAssistantService.listAdminConversations();
        res.json({ success: true, conversations });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.get("/admin/conversations/:sessionId", authenticateToken, adminOnly, async (req, res) => {
    try {
        const messages = await aiAssistantService.getSessionHistory(req.params.sessionId, null);
        res.json({ success: true, messages });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

module.exports = router;
