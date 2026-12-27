const express = require("express");
const { pool } = require("../config/database");
const { authenticateToken, adminOnly } = require("../middleware/auth");
const { DAILY_SERVICE, MEAT_SERVICE, normalizeServiceType } = require("../utils/serviceIsolation");

const router = express.Router();

const DEFAULT_BANNER = {
    id: 1,
    title: "Pure Goodness from Our Pastures",
    description: "Fresh cow milk, hand-churned ghee and natural dairy directly to your doorstep.",
    image: "/assets/images/home_clean_bg.png",
    button_label: "Shop Now",
    destination: "/shop",
    service_type: "daily_essentials",
    is_active: true,
    sort_order: 1
};

/* GET ACTIVE BANNERS */
router.get("/", async (req, res) => {
    try {
        const rawSvc = req.query.service_type !== undefined ? req.query.service_type : req.query.serviceType;
        const svc = normalizeServiceType(rawSvc, DAILY_SERVICE, true);
        const result = svc !== "all"
            ? await pool.query(
                "SELECT * FROM banners WHERE is_active = true AND COALESCE(service_type, 'daily_essentials') = $1 ORDER BY sort_order ASC, created_at DESC",
                [svc]
            )
            : await pool.query(
                "SELECT * FROM banners WHERE is_active = true ORDER BY sort_order ASC, created_at DESC"
            );
        if (result.rows.length > 0) {
            return res.json({ success: true, banners: result.rows });
        }
        if (svc === MEAT_SERVICE) {
            return res.json({
                success: true,
                banners: [{
                    id: 2,
                    title: "Fresh Cuts & Coastal Catch",
                    description: "Custom cuts, hygienically cleaned, and delivered in your scheduled pre-order slot.",
                    image: "/assets/images/kari_and_catch_logo.png",
                    button_label: "Pre-Order Now",
                    destination: "/kc/shop.html",
                    service_type: "meat_seafood",
                    is_active: true,
                    sort_order: 1
                }]
            });
        }
    } catch {}
    if (normalizeServiceType(req.query.service_type || req.query.serviceType, DAILY_SERVICE, true) === MEAT_SERVICE) {
        return res.json({
            success: true,
            banners: [{
                id: 2,
                title: "Fresh Cuts & Coastal Catch",
                description: "Custom cuts, hygienically cleaned, and delivered in your scheduled pre-order slot.",
                image: "/assets/images/kari_and_catch_logo.png",
                button_label: "Pre-Order Now",
                destination: "/kc/shop.html",
                service_type: "meat_seafood",
                is_active: true,
                sort_order: 1
            }]
        });
    }
    res.json({ success: true, banners: [DEFAULT_BANNER] });
});

/* ADMIN: CREATE BANNER */
router.post("/", authenticateToken, adminOnly, async (req, res) => {
    try {
        const { title, description, image, button_label, destination, is_active, sort_order, service_type, serviceType } = req.body;
        const normSvc = normalizeServiceType(service_type !== undefined ? service_type : serviceType, DAILY_SERVICE, false);
        const result = await pool.query(
            `INSERT INTO banners (title, description, image, button_label, destination, is_active, sort_order, service_type)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
            [title, description, image || (normSvc === "meat_seafood" ? "/assets/images/kari_and_catch_logo.png" : "/assets/images/home_clean_bg.png"), button_label || "Shop Now", destination || (normSvc === "meat_seafood" ? "/kc/shop.html" : "/shop"), is_active !== false, sort_order || 1, normSvc]
        );
        res.json({ success: true, banner: result.rows[0] });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

/* ADMIN: UPDATE BANNER */
router.put("/:id", authenticateToken, adminOnly, async (req, res) => {
    try {
        const id = parseInt(req.params.id);
        const { title, description, image, button_label, destination, is_active, sort_order, service_type, serviceType } = req.body;
        const rawSvc = service_type !== undefined ? service_type : serviceType;
        const normSvc = rawSvc !== undefined ? normalizeServiceType(rawSvc, null, false) : null;
        const result = await pool.query(
            `UPDATE banners SET
                title = COALESCE($1, title),
                description = COALESCE($2, description),
                image = COALESCE($3, image),
                button_label = COALESCE($4, button_label),
                destination = COALESCE($5, destination),
                is_active = COALESCE($6, is_active),
                sort_order = COALESCE($7, sort_order),
                service_type = COALESCE($8, service_type)
             WHERE id = $9 RETURNING *`,
            [title, description, image, button_label, destination, is_active, sort_order, normSvc, id]
        );
        res.json({ success: true, banner: result.rows[0] });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

/* ADMIN: DELETE BANNER */
router.delete("/:id", authenticateToken, adminOnly, async (req, res) => {
    try {
        const id = parseInt(req.params.id);
        await pool.query("DELETE FROM banners WHERE id = $1", [id]);
        res.json({ success: true, message: "Banner deleted" });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

module.exports = router;
