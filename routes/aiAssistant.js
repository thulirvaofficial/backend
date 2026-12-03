const express = require("express");
const jwt = require("jsonwebtoken");
const { authenticateToken, adminOnly } = require("../middleware/auth");
const aiAssistantService = require("../services/aiAssistantService");

const publicRouter = express.Router();
const adminRouter = express.Router();

function extractOptionalUser(req) {
    try {
        const auth = req.headers.authorization;
        if (!auth || !auth.startsWith("Bearer ")) return null;
        const token = auth.split(" ")[1];
        if (!token) return null;
        const secret = process.env.JWT_SECRET || "thulirva_secret_key_change_in_prod";
        return jwt.verify(token, secret);
    } catch (_) {
        return null;
    }
}

publicRouter.get("/config", async (req, res) => {
    try {
        const cfg = await aiAssistantService.getAiConfig();
        return res.json({
            success: true,
            config: {
                is_enabled: Boolean(cfg.is_enabled),
                supported_languages: cfg.supported_languages || ["en", "ta"],
                human_escalation_phone: cfg.human_escalation_phone,
                human_escalation_email: cfg.human_escalation_email,
                welcome_message_en: cfg.welcome_message_en,
                welcome_message_ta: cfg.welcome_message_ta
            }
        });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

publicRouter.post("/chat", async (req, res) => {
    try {
        const { message, language, session_id } = req.body || {};
        if (!message || typeof message !== "string" || !message.trim()) {
            return res.status(400).json({ success: false, message: "Message is required" });
        }
        const user = extractOptionalUser(req);
        const result = await aiAssistantService.handleChat({
            message: message.trim(),
            language: language || null,
            sessionId: session_id || null,
            user
        });
        return res.json({ success: true, ...result });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

publicRouter.post("/escalate", async (req, res) => {
    try {
        const { session_id, subject, message, language } = req.body || {};
        const user = extractOptionalUser(req);
        const cfg = await aiAssistantService.getAiConfig();
        const ticketRef = `SUP-AI-${Date.now()}`;

        await aiAssistantService.saveConversationTurn({
            sessionId: session_id,
            userId: user?.id || null,
            language: language || "en",
            userMessage: `[Human Escalation] ${subject || "Support Request"}: ${message || "Requested human agent"}`,
            assistantReply: `Escalated to human support (${ticketRef}). Contact: ${cfg.human_escalation_phone}`,
            escalated: true,
            ticketId: ticketRef
        });

        return res.json({
            success: true,
            ticket_id: ticketRef,
            human_support: {
                phone: cfg.human_escalation_phone,
                email: cfg.human_escalation_email
            },
            message: language === "ta"
                ? `உங்கள் கோரிக்கை (${ticketRef}) மனித உதவி குழுவுக்கு அனுப்பப்பட்டது.`
                : `Your request (${ticketRef}) has been escalated to our human support team.`
        });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

adminRouter.use(authenticateToken, adminOnly);

adminRouter.get("/config", async (req, res) => {
    try {
        const cfg = await aiAssistantService.getAiConfig();
        return res.json({ success: true, config: cfg });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

adminRouter.put("/config", async (req, res) => {
    try {
        const cfg = await aiAssistantService.updateAiConfig(req.body || {}, req.user);
        return res.json({ success: true, config: cfg });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

adminRouter.get("/conversations", async (req, res) => {
    try {
        const conversations = await aiAssistantService.listConversations(100);
        return res.json({ success: true, conversations });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

module.exports = { publicRouter, adminRouter };

