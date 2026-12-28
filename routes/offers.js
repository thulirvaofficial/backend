const express = require("express");
const { pool } = require("../config/database");
const { authenticateToken, adminOnly } = require("../middleware/auth");
const { sendNotification } = require("../services/notificationService");
const { DAILY_SERVICE, normalizeServiceType } = require("../utils/serviceIsolation");

const router = express.Router();

const DEFAULT_OFFER = {
    id: 1,
    title: "Special Thulirva Offer! 🎉",
    description: "Get 10% off on monthly milk subscriptions and dairy products. Limited time only!",
    code: "THULIRVA10",
    discount_percent: 10,
    discount_amount: 0,
    banner_image: "/assets/images/home_hero_banner.jpg",
    is_active: true,
    is_published: true,
    created_at: new Date().toISOString()
};

/* GET ALL ACTIVE OFFERS */
router.get("/", async (req, res) => {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0");
    try {
        const rawSvc = req.query.service_type !== undefined ? req.query.service_type : req.query.serviceType;
        const svc = normalizeServiceType(rawSvc, DAILY_SERVICE, true);
        const result = svc !== "all"
            ? await pool.query(
                "SELECT * FROM offers WHERE is_active = true AND is_published = true AND COALESCE(service_type, 'daily_essentials') = $1 ORDER BY created_at DESC",
                [svc]
            )
            : await pool.query(
                "SELECT * FROM offers WHERE is_active = true AND is_published = true ORDER BY created_at DESC"
            );
        return res.json({ success: true, offers: result.rows || [] });
    } catch {}
    res.json({ success: true, offers: [] });
});

/* ADMIN: DELETE OFFER */
router.delete("/:id", authenticateToken, adminOnly, async (req, res) => {
    try {
        const id = parseInt(req.params.id, 10);
        await pool.query("DELETE FROM offers WHERE id = $1", [id]);
        try { req.app.get("io")?.emit("offers:updated"); } catch (_) {}
        res.json({ success: true, message: "Offer deleted" });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

/* ADMIN: CREATE AND PUBLISH OFFER */
router.post("/", authenticateToken, adminOnly, async (req, res) => {
    try {
        const { title, description, code, discount_percent, discount_amount, banner_image, is_active, is_published, expires_at, service_type } = req.body;
        const normSvc = normalizeServiceType(service_type, DAILY_SERVICE, false);
        const result = await pool.query(
            `INSERT INTO offers (title, description, code, discount_percent, discount_amount, banner_image, is_active, is_published, expires_at, service_type)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
            [title, description, code, discount_percent || 0, discount_amount || 0, banner_image, is_active !== false, is_published !== false, expires_at, normSvc]
        );

        // If published, also record and broadcast offer notification with matching service_type
        if (is_published !== false) {
            sendNotification({
                title: `Special Offer: ${title}`,
                message: description || `Special Offer! Use code ${code || ''} for discounts.`,
                type: "offer",
                serviceType: normSvc,
                targetId: result.rows[0]?.id ? result.rows[0].id.toString() : "",
                forAdmin: false
            }).catch(() => {});
        }

        res.json({ success: true, offer: result.rows[0] });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

/* ADMIN: UPDATE OFFER */
router.put("/:id", authenticateToken, adminOnly, async (req, res) => {
    try {
        const id = parseInt(req.params.id);
        const { title, description, code, discount_percent, discount_amount, banner_image, is_active, is_published, service_type } = req.body;
        const normSvc = service_type !== undefined ? normalizeServiceType(service_type, DAILY_SERVICE, false) : null;
        const result = await pool.query(
            `UPDATE offers SET
                title = COALESCE($1, title),
                description = COALESCE($2, description),
                code = COALESCE($3, code),
                discount_percent = COALESCE($4, discount_percent),
                discount_amount = COALESCE($5, discount_amount),
                banner_image = COALESCE($6, banner_image),
                is_active = COALESCE($7, is_active),
                is_published = COALESCE($8, is_published),
                service_type = COALESCE($9, service_type)
             WHERE id = $10 RETURNING *`,
            [title, description, code, discount_percent, discount_amount, banner_image, is_active, is_published, normSvc, id]
        );
        res.json({ success: true, offer: result.rows[0] });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

module.exports = router;
