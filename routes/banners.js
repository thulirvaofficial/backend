const express = require("express");
const path = require("path");
const fs = require("fs");
const multer = require("multer");
const { pool } = require("../config/database");
const { authenticateToken, adminOrEmployee } = require("../middleware/auth");
const { hasPermission, logEmployeeAudit } = require("../middleware/rbac");
const { DAILY_SERVICE, MEAT_SERVICE, normalizeServiceType } = require("../utils/serviceIsolation");

const router = express.Router();

const BANNERS_UPLOAD_DIR = path.resolve(__dirname, "..", "public", "uploads", "banners");
const ALLOWED_IMG_EXT = new Set([".jpg", ".jpeg", ".png", ".webp"]);

if (!fs.existsSync(BANNERS_UPLOAD_DIR)) {
    fs.mkdirSync(BANNERS_UPLOAD_DIR, { recursive: true });
}

const bannerUpload = multer({
    storage: multer.diskStorage({
        destination: (_req, _file, cb) => cb(null, BANNERS_UPLOAD_DIR),
        filename: (_req, file, cb) => {
            const ext = path.extname(file.originalname || "").toLowerCase();
            cb(null, `banner_${Date.now()}_${Math.floor(Math.random() * 1000)}${ALLOWED_IMG_EXT.has(ext) ? ext : ".jpg"}`);
        }
    }),
    limits: { fileSize: 8 * 1024 * 1024 },
    fileFilter: (_req, file, cb) => {
        const ext = path.extname(file.originalname || "").toLowerCase();
        if (!ALLOWED_IMG_EXT.has(ext) || !/^image\/(jpeg|jpg|png|webp)$/i.test(file.mimetype || "")) {
            return cb(new Error("Only JPG, JPEG, PNG, or WebP banner images are allowed."));
        }
        cb(null, true);
    }
}).single("image");

function requireBannerAdmin(req, res, next) {
    const role = String(req.user?.role || "").toLowerCase();
    if (role === "super_admin" || role === "admin" || hasPermission(req.user, "settings", "edit") || hasPermission(req.user, "marketing", "edit") || hasPermission(req.user, "banners", "edit")) {
        return next();
    }
    return res.status(403).json({ success: false, message: "Access denied: banner management permission required." });
}

function emitBannersUpdated(serviceType = "all") {
    try {
        const { getIO } = require("../services/socketService");
        getIO()?.emit("banners:updated", { service_type: serviceType, timestamp: new Date().toISOString() });
    } catch (_) {}
}

const DEFAULT_BANNER = {
    id: "default-thulirva-banner",
    title: "THULIRVA - Agro & Dairy Products",
    description: "Fresh cow milk, hand-churned ghee, vegan, masala and cold pressed oils directly to your doorstep.",
    image: "/assets/images/thulirva_official_banner.png",
    button_label: "Shop Now",
    destination: "/pages/shop.html",
    service_type: "daily_essentials",
    aspect_ratio: "1:1",
    recommended_size: "1080x1080",
    is_active: true,
    is_default: true,
    sort_order: 1
};

const DEFAULT_KC_BANNER = {
    id: "default-kc-banner",
    title: "Fresh Cuts & Coastal Catch",
    description: "Custom cuts, hygienically cleaned, and delivered in your scheduled pre-order slot.",
    image: "/assets/images/banners/kc_hero_banner.jpg",
    button_label: "Pre-Order Now",
    destination: "/kc/shop.html",
    service_type: "meat_seafood",
    aspect_ratio: "1:1",
    recommended_size: "1080x1080",
    is_active: true,
    is_default: true,
    sort_order: 1
};

/* GET ACTIVE SCHEDULED BANNERS (Public storefront — ALWAYS falls back to permanent default banner!) */
router.get("/", async (req, res) => {
    res.set("Cache-Control", "no-store, no-cache, must-revalidate");
    const rawSvc = req.query.service_type !== undefined ? req.query.service_type : req.query.serviceType;
    const svc = normalizeServiceType(rawSvc, DAILY_SERVICE, true);
    try {
        const result = svc !== "all"
            ? await pool.query(
                `SELECT * FROM banners
                 WHERE is_active = true
                   AND COALESCE(service_type, 'daily_essentials') = $1
                   AND (starts_at IS NULL OR starts_at <= NOW())
                   AND (expires_at IS NULL OR expires_at >= NOW())
                 ORDER BY sort_order ASC, id DESC`,
                [svc]
            )
            : await pool.query(
                `SELECT * FROM banners
                 WHERE is_active = true
                   AND (starts_at IS NULL OR starts_at <= NOW())
                   AND (expires_at IS NULL OR expires_at >= NOW())
                 ORDER BY sort_order ASC, id DESC`
            );
        const validRows = (result.rows || []).filter(r => r && r.image && String(r.image).trim().length > 0);
        if (validRows.length > 0) {
            return res.json({ success: true, service_type: svc, is_default: false, banners: validRows });
        }
    } catch (_) {}
    if (svc === MEAT_SERVICE) {
        return res.json({ success: true, service_type: svc, is_default: true, banners: [DEFAULT_KC_BANNER] });
    }
    if (svc === "all") {
        return res.json({ success: true, service_type: svc, is_default: true, banners: [DEFAULT_BANNER, DEFAULT_KC_BANNER] });
    }
    return res.json({ success: true, service_type: svc, is_default: true, banners: [DEFAULT_BANNER] });
});

/* Explicit default fallback route (for apps/website on API/image error) */
router.get("/default", (req, res) => {
    const rawSvc = req.query.service_type !== undefined ? req.query.service_type : req.query.serviceType;
    const svc = normalizeServiceType(rawSvc, DAILY_SERVICE, false);
    return res.json({
        success: true,
        service_type: svc,
        is_default: true,
        banner: svc === MEAT_SERVICE ? DEFAULT_KC_BANNER : DEFAULT_BANNER
    });
});

/* ADMIN: LIST ALL BANNERS (incl. inactive & scheduled) */
router.get("/admin/all", authenticateToken, adminOrEmployee, async (req, res) => {
    try {
        const rawSvc = req.query.service_type !== undefined ? req.query.service_type : req.query.serviceType;
        const svc = rawSvc ? normalizeServiceType(rawSvc, DAILY_SERVICE, true) : "all";
        const result = svc !== "all"
            ? await pool.query(
                "SELECT * FROM banners WHERE COALESCE(service_type, 'daily_essentials') = $1 ORDER BY sort_order ASC, id DESC",
                [svc]
            )
            : await pool.query("SELECT * FROM banners ORDER BY service_type ASC, sort_order ASC, id DESC");
        return res.json({ success: true, count: result.rows.length, banners: result.rows });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

/* ADMIN: UPLOAD BANNER IMAGE */
router.post("/upload", authenticateToken, adminOrEmployee, requireBannerAdmin, (req, res) => {
    bannerUpload(req, res, (err) => {
        if (err) return res.status(400).json({ success: false, message: err.message });
        if (!req.file) return res.status(400).json({ success: false, message: "No banner image uploaded." });
        return res.json({
            success: true,
            image: `/uploads/banners/${req.file.filename}`,
            url: `/uploads/banners/${req.file.filename}`
        });
    });
});

/* ADMIN: BULK REORDER BANNERS */
router.put("/reorder", authenticateToken, adminOrEmployee, requireBannerAdmin, async (req, res) => {
    try {
        const { items, service_type } = req.body || {};
        if (!Array.isArray(items) || !items.length) {
            return res.status(400).json({ success: false, message: "items array ([{id, sort_order}]) is required." });
        }
        const client = await pool.connect();
        try {
            await client.query("BEGIN");
            for (let i = 0; i < items.length; i++) {
                const it = items[i];
                const bid = parseInt(it.id, 10);
                const ord = Number.isFinite(Number(it.sort_order)) ? parseInt(it.sort_order, 10) : (i + 1);
                if (bid > 0) {
                    await client.query("UPDATE banners SET sort_order = $1, updated_at = NOW() WHERE id = $2", [ord, bid]);
                }
            }
            await client.query("COMMIT");
        } catch (txErr) {
            await client.query("ROLLBACK");
            throw txErr;
        } finally {
            client.release();
        }
        emitBannersUpdated(service_type || "all");
        return res.json({ success: true, message: "Banner order updated." });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

/* ADMIN: CREATE BANNER */
router.post("/", authenticateToken, adminOrEmployee, requireBannerAdmin, async (req, res) => {
    try {
        const {
            title, description, image, button_label, destination,
            is_active, sort_order, starts_at, expires_at, service_type, serviceType
        } = req.body || {};
        if (!title || !String(title).trim()) {
            return res.status(400).json({ success: false, message: "Banner title is required." });
        }
        const normSvc = normalizeServiceType(service_type !== undefined ? service_type : serviceType, DAILY_SERVICE, false);
        const startVal = starts_at ? new Date(starts_at) : null;
        const expVal = expires_at ? new Date(expires_at) : null;
        if (startVal && expVal && expVal < startVal) {
            return res.status(400).json({ success: false, message: "Expiration date cannot be before start date." });
        }
        const result = await pool.query(
            `INSERT INTO banners (title, description, image, button_label, destination, is_active, sort_order, starts_at, expires_at, service_type, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW()) RETURNING *`,
            [
                String(title).trim(),
                description || "",
                image || (normSvc === MEAT_SERVICE ? "/assets/images/banners/kc_hero_banner.jpg" : "/assets/images/thulirva_official_banner.png"),
                button_label || (normSvc === MEAT_SERVICE ? "Pre-Order Now" : "Shop Now"),
                destination || (normSvc === MEAT_SERVICE ? "/kc/shop.html" : "/shop"),
                is_active !== false,
                Number.isFinite(Number(sort_order)) ? parseInt(sort_order, 10) : 1,
                startVal && !isNaN(startVal.getTime()) ? startVal.toISOString() : null,
                expVal && !isNaN(expVal.getTime()) ? expVal.toISOString() : null,
                normSvc
            ]
        );
        await logEmployeeAudit({ req, module: "banners", action: "create", serviceType: normSvc, targetId: String(result.rows[0]?.id) });
        emitBannersUpdated(normSvc);
        return res.status(201).json({ success: true, banner: result.rows[0] });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

/* ADMIN: TOGGLE BANNER ENABLED */
router.patch("/:id/toggle", authenticateToken, adminOrEmployee, requireBannerAdmin, async (req, res) => {
    try {
        const id = parseInt(req.params.id, 10);
        const explicit = typeof req.body?.is_active === "boolean" ? req.body.is_active : null;
        const result = explicit !== null
            ? await pool.query("UPDATE banners SET is_active = $1, updated_at = NOW() WHERE id = $2 RETURNING *", [explicit, id])
            : await pool.query("UPDATE banners SET is_active = NOT COALESCE(is_active, true), updated_at = NOW() WHERE id = $1 RETURNING *", [id]);
        if (!result.rows[0]) return res.status(404).json({ success: false, message: "Banner not found." });
        emitBannersUpdated(result.rows[0].service_type || "all");
        return res.json({ success: true, banner: result.rows[0] });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

/* ADMIN: UPDATE BANNER */
router.put("/:id", authenticateToken, adminOrEmployee, requireBannerAdmin, async (req, res) => {
    try {
        const id = parseInt(req.params.id, 10);
        const {
            title, description, image, button_label, destination,
            is_active, sort_order, starts_at, expires_at, clear_schedule, service_type, serviceType
        } = req.body || {};
        const rawSvc = service_type !== undefined ? service_type : serviceType;
        const normSvc = rawSvc !== undefined ? normalizeServiceType(rawSvc, null, false) : null;
        const startVal = starts_at !== undefined ? (starts_at ? new Date(starts_at) : null) : undefined;
        const expVal = expires_at !== undefined ? (expires_at ? new Date(expires_at) : null) : undefined;
        const result = await pool.query(
            `UPDATE banners SET
                title = COALESCE($1, title),
                description = COALESCE($2, description),
                image = COALESCE($3, image),
                button_label = COALESCE($4, button_label),
                destination = COALESCE($5, destination),
                is_active = COALESCE($6, is_active),
                sort_order = COALESCE($7, sort_order),
                service_type = COALESCE($8, service_type),
                starts_at = CASE WHEN $9::boolean THEN NULL WHEN $10::timestamp IS NOT NULL THEN $10::timestamp ELSE starts_at END,
                expires_at = CASE WHEN $9::boolean THEN NULL WHEN $11::timestamp IS NOT NULL THEN $11::timestamp ELSE expires_at END,
                updated_at = NOW()
             WHERE id = $12 RETURNING *`,
            [
                title, description, image, button_label, destination, is_active, sort_order, normSvc,
                Boolean(clear_schedule),
                startVal && !isNaN(startVal.getTime()) ? startVal.toISOString() : null,
                expVal && !isNaN(expVal.getTime()) ? expVal.toISOString() : null,
                id
            ]
        );
        if (!result.rows[0]) return res.status(404).json({ success: false, message: "Banner not found." });
        await logEmployeeAudit({ req, module: "banners", action: "update", serviceType: result.rows[0].service_type, targetId: String(id) });
        emitBannersUpdated(result.rows[0].service_type || "all");
        return res.json({ success: true, banner: result.rows[0] });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

/* ADMIN: DELETE BANNER */
router.delete("/:id", authenticateToken, adminOrEmployee, requireBannerAdmin, async (req, res) => {
    try {
        const id = parseInt(req.params.id, 10);
        const del = await pool.query("DELETE FROM banners WHERE id = $1 RETURNING service_type", [id]);
        if (!del.rows[0]) return res.status(404).json({ success: false, message: "Banner not found." });
        await logEmployeeAudit({ req, module: "banners", action: "delete", serviceType: del.rows[0].service_type, targetId: String(id) });
        emitBannersUpdated(del.rows[0].service_type || "all");
        return res.json({ success: true, message: "Banner deleted" });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

module.exports = router;
