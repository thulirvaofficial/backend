const express = require("express");
const path = require("path");
const fs = require("fs");
const multer = require("multer");
const { pool } = require("../config/database");
const { authenticateToken, adminOnly } = require("../middleware/auth");

const router = express.Router();

const bannerUploadDir = path.join(__dirname, "../uploads/banners");
if (!fs.existsSync(bannerUploadDir)) {
    fs.mkdirSync(bannerUploadDir, { recursive: true });
}

const storage = multer.diskStorage({
    destination: (req, file, cb) => cb(null, bannerUploadDir),
    filename: (req, file, cb) => {
        const ext = path.extname(file.originalname || ".png").toLowerCase();
        cb(null, `banner_${Date.now()}_${Math.random().toString(36).slice(2, 7)}${ext}`);
    }
});

const upload = multer({
    storage,
    limits: { fileSize: 10 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
        if (/^image\/(jpeg|jpg|png|webp|gif|svg\+xml)$/i.test(file.mimetype)) return cb(null, true);
        cb(new Error("Only image files are allowed"));
    }
});

const DEFAULT_BANNER = {
    id: 1,
    title: "Pure Goodness From Our Farms",
    subtitle: "ORGANIC DAIRY & FARM FRESH",
    description: "Fresh, naturally nourishing dairy and farm products, delivered straight from our farms to your home.",
    image: "/assets/images/thulirva_banner.jpg",
    mobile_image: "/assets/images/thulirva_banner.jpg",
    bottle_image: "/assets/images/logo/thulirva-logo-transparent.png",
    button_label: "Shop Now",
    destination: "/pages/shop.html",
    cta_secondary_label: "Explore Our Story",
    cta_secondary_destination: "/pages/about.html",
    is_active: true,
    sort_order: 1,
    starts_at: null,
    expires_at: null
};

/* GET ACTIVE SCHEDULED BANNERS (PUBLIC) */
router.get("/", async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT * FROM banners
             WHERE is_active = true
               AND (starts_at IS NULL OR starts_at <= NOW())
               AND (expires_at IS NULL OR expires_at >= NOW())
             ORDER BY sort_order ASC, created_at DESC`
        );
        if (result.rows.length > 0) {
            return res.json({ success: true, banners: result.rows });
        }
    } catch (err) {
        console.warn("[BANNERS] DB fetch fallback:", err.message);
    }
    res.json({ success: true, banners: [DEFAULT_BANNER] });
});

/* ADMIN: GET ALL BANNERS (INCLUDING INACTIVE/SCHEDULED) */
router.get("/admin/all", authenticateToken, adminOnly, async (req, res) => {
    try {
        const result = await pool.query("SELECT * FROM banners ORDER BY sort_order ASC, created_at DESC");
        res.json({ success: true, banners: result.rows });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

/* ADMIN: UPLOAD BANNER OR BOTTLE IMAGE */
router.post("/upload", authenticateToken, adminOnly, upload.single("image"), (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ success: false, message: "No image file provided" });
        }
        const imageUrl = `/uploads/banners/${req.file.filename}`;
        res.json({ success: true, url: imageUrl, filename: req.file.filename });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

/* ADMIN: CREATE BANNER */
router.post("/", authenticateToken, adminOnly, async (req, res) => {
    try {
        const {
            title, subtitle, description, image, mobile_image, bottle_image,
            button_label, destination, cta_secondary_label, cta_secondary_destination,
            is_active, sort_order, starts_at, expires_at
        } = req.body;

        if (!title || !String(title).trim()) {
            return res.status(400).json({ success: false, message: "Banner headline/title is required" });
        }

        const result = await pool.query(
            `INSERT INTO banners (
                title, subtitle, description, image, mobile_image, bottle_image,
                button_label, destination, cta_secondary_label, cta_secondary_destination,
                is_active, sort_order, starts_at, expires_at
             )
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
            [
                String(title).trim(),
                subtitle || "ORGANIC DAIRY & FARM FRESH",
                description || "",
                image || "/assets/images/thulirva_banner.jpg",
                mobile_image || image || null,
                bottle_image || null,
                button_label || "Shop Now",
                destination || "/pages/shop.html",
                cta_secondary_label || "Explore Our Story",
                cta_secondary_destination || "/pages/about.html",
                is_active !== false,
                Number(sort_order) || 1,
                starts_at || null,
                expires_at || null
            ]
        );
        res.json({ success: true, banner: result.rows[0] });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

/* ADMIN: UPDATE BANNER */
router.put("/:id", authenticateToken, adminOnly, async (req, res) => {
    try {
        const id = parseInt(req.params.id, 10);
        const {
            title, subtitle, description, image, mobile_image, bottle_image,
            button_label, destination, cta_secondary_label, cta_secondary_destination,
            is_active, sort_order, starts_at, expires_at
        } = req.body;

        const result = await pool.query(
            `UPDATE banners SET
                title = COALESCE($1, title),
                subtitle = COALESCE($2, subtitle),
                description = COALESCE($3, description),
                image = COALESCE($4, image),
                mobile_image = COALESCE($5, mobile_image),
                bottle_image = COALESCE($6, bottle_image),
                button_label = COALESCE($7, button_label),
                destination = COALESCE($8, destination),
                cta_secondary_label = COALESCE($9, cta_secondary_label),
                cta_secondary_destination = COALESCE($10, cta_secondary_destination),
                is_active = COALESCE($11, is_active),
                sort_order = COALESCE($12, sort_order),
                starts_at = $13,
                expires_at = $14,
                updated_at = NOW()
             WHERE id = $15 RETURNING *`,
            [
                title ?? null,
                subtitle ?? null,
                description ?? null,
                image ?? null,
                mobile_image ?? null,
                bottle_image ?? null,
                button_label ?? null,
                destination ?? null,
                cta_secondary_label ?? null,
                cta_secondary_destination ?? null,
                is_active ?? null,
                sort_order !== undefined ? Number(sort_order) : null,
                starts_at === "" ? null : (starts_at ?? null),
                expires_at === "" ? null : (expires_at ?? null),
                id
            ]
        );
        if (result.rows.length === 0) {
            return res.status(404).json({ success: false, message: "Banner not found" });
        }
        res.json({ success: true, banner: result.rows[0] });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

/* ADMIN: DELETE BANNER */
router.delete("/:id", authenticateToken, adminOnly, async (req, res) => {
    try {
        const id = parseInt(req.params.id, 10);
        await pool.query("DELETE FROM banners WHERE id = $1", [id]);
        res.json({ success: true, message: "Banner deleted" });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

module.exports = router;
