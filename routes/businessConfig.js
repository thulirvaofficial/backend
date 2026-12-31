const express = require("express");
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const { authenticateToken, adminOnly } = require("../middleware/auth");
const { pool } = require("../config/database");
const { getCrossServiceConfig, updateCrossServiceConfig, checkFreeKcDeliveryEligibility } = require("../services/crossServiceBenefitService");
const { getIO } = require("../services/socketService");
const {
    getDeliveryConfig,
    updateDeliveryConfig,
    calculateDeliveryCharge,
    simulateDeliveryFinancials,
    checkDeliveryAvailability,
    getLaunchBanner,
    verifyQrSecurityPassword,
    setQrSecurityPassword,
    getActivePaymentQr,
    getPaymentQrHistory,
    uploadAndActivatePaymentQr,
    togglePaymentQrStatus
} = require("../services/businessConfigService");

const router = express.Router();

// Multer storage for payment QR image uploads
const uploadDir = path.resolve(__dirname, "..", "public", "uploads", "payments");
if (!fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir, { recursive: true });
}
// Multer storage for centralized dynamic KC branding/logo uploads
const brandingDir = path.resolve(__dirname, "..", "public", "uploads", "branding");
if (!fs.existsSync(brandingDir)) {
    fs.mkdirSync(brandingDir, { recursive: true });
}
const brandingUpload = multer({
    storage: multer.diskStorage({
        destination: (_req, _file, cb) => cb(null, brandingDir),
        filename: (_req, file, cb) => {
            const rawExt = path.extname(file.originalname || "").toLowerCase();
            const safeExt = [".png", ".jpg", ".jpeg", ".webp"].includes(rawExt) ? rawExt : ".png";
            cb(null, `kc_logo_${Date.now()}${safeExt}`);
        }
    }),
    limits: { fileSize: 5 * 1024 * 1024 },
    fileFilter: (_req, file, cb) => {
        const ext = path.extname(file.originalname || "").toLowerCase();
        if (![".png", ".jpg", ".jpeg", ".webp"].includes(ext)) {
            return cb(new Error("Only PNG, JPG, JPEG, or WebP logo files are permitted."));
        }
        cb(null, true);
    }
});

const DEFAULT_KC_BRANDING = {
    brand_name: "Kari & Catch",
    tagline: "QUALITY IN EVERY CUT",
    desktop_logo_url: "/assets/images/kari_and_catch_logo.png",
    mobile_logo_url: "/assets/images/kari_and_catch_logo.png",
    app_logo_url: "/assets/images/kari_and_catch_logo.png",
    desktop_enabled: true,
    mobile_enabled: true,
    app_enabled: true,
    default_logo_url: "/assets/images/kari_and_catch_logo.png",
    version: 1
};

async function getKcBrandingConfig() {
    try {
        const r = await pool.query("SELECT setting_value FROM system_settings WHERE setting_key = 'kc_branding_config' LIMIT 1");
        if (r.rows[0]?.setting_value && typeof r.rows[0].setting_value === "object") {
            return { ...DEFAULT_KC_BRANDING, ...r.rows[0].setting_value };
        }
    } catch (_) {}
    return { ...DEFAULT_KC_BRANDING };
}

function versionBrandingUrl(url, ver) {
    if (!url || typeof url !== "string") return DEFAULT_KC_BRANDING.default_logo_url;
    const base = url.split("?")[0];
    return `${base}?v=${encodeURIComponent(String(ver || 1))}-20261231b`;
}

function extractOptionalUserId(req) {
    const authHeader = req.headers.authorization || "";
    if (!authHeader.startsWith("Bearer ")) return null;
    try {
        const { verifyToken } = require("../utils/jwtConfig");
        const dec = verifyToken(authHeader.slice(7));
        return dec?.id || null;
    } catch (_) {
        return null;
    }
}

const storage = multer.diskStorage({
    destination: (req, file, cb) => cb(null, uploadDir),
    filename: (req, file, cb) => {
        const ext = path.extname(file.originalname) || ".jpg";
        cb(null, `payment_qr_v${Date.now()}${ext}`);
    }
});
const upload = multer({
    storage,
    limits: { fileSize: 10 * 1024 * 1024 } // 10MB
});

/* =========================================================================
   PUBLIC / CUSTOMER CONFIGURATION ENDPOINTS
========================================================================= */

// 1. GET /api/config/delivery - Full Delivery Configuration
router.get(["/delivery", "/"], async (req, res) => {
    try {
        res.set("Cache-Control", "no-cache, no-store, must-revalidate");
        res.set("Pragma", "no-cache");
        res.set("Expires", "0");
        const config = await getDeliveryConfig();
        const availability = await checkDeliveryAvailability({ zone: req.query.zone });
        res.json({
            success: true,
            config,
            availability
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// 2. POST /api/config/delivery/calculate-charge - Calculate authoritative delivery fee (incl. Cross-Service Free KC Delivery!)
router.post(["/delivery/calculate-charge", "/calculate-charge"], async (req, res) => {
    try {
        res.set("Cache-Control", "no-cache, no-store, must-revalidate");
        const { subtotal = 0, order_type = "delivery", zone = null, distance_km = null, address = null, coupon_code = null, coupon_discount = 0, service_type = "daily_essentials" } = req.body || {};
        const result = await calculateDeliveryCharge({ subtotal, order_type, zone, distance_km, address, coupon_code, coupon_discount });

        // Never trust frontend user_id — strictly inspect verified JWT token
        const authUserId = extractOptionalUserId(req);
        const normSvc = String(service_type || "").toLowerCase();
        if (authUserId && (normSvc === "meat_seafood" || normSvc === "kc" || normSvc === "kari_and_catch") && order_type !== "pickup" && Number(result.delivery_fee || 0) > 0) {
            const elig = await checkFreeKcDeliveryEligibility({ userId: authUserId, subtotal });
            if (elig.eligible) {
                result.original_delivery_fee = result.delivery_fee;
                result.delivery_fee = 0;
                result.delivery_charge = 0;
                result.customer_delivery_fee = 0;
                result.is_free = true;
                result.is_free_delivery = true;
                result.cross_service_benefit_applied = true;
                result.reason = elig.label;
                result.delivery_waiver_reason = elig.label;
                if (result.breakdown) result.breakdown.customer_delivery_fee = 0;
            }
        }
        res.json({
            success: true,
            ...result
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// 2b. POST /api/config/delivery/simulate - Dynamic Live Financial Simulation
router.post(["/delivery/simulate", "/simulate", "/admin/delivery/simulate"], async (req, res) => {
    try {
        res.set("Cache-Control", "no-cache, no-store, must-revalidate");
        const { subtotal = 350, order_type = "delivery", zone = null, distance_km = 0, customer_delivery_fee = null } = req.body;
        const result = await simulateDeliveryFinancials({ subtotal, order_type, zone, distance_km, customer_delivery_fee });
        res.json({
            success: true,
            ...result
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// 3. GET /api/config/delivery/availability - Check real-time morning/evening/24-7 delivery slot
router.get(["/delivery/availability", "/availability"], async (req, res) => {
    try {
        const result = await checkDeliveryAvailability({ zone: req.query.zone });
        res.json({
            success: true,
            ...result
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// 4. GET /api/config/launch-banner - Dynamic Promotional / Launch Banner & Active Announcements
router.get(["/launch-banner", "/banner"], async (req, res) => {
    try {
        const { getActiveAnnouncements } = require("../services/announcementService");
        const banner = await getLaunchBanner(req.query.zone);
        let announcements = [];
        try {
            announcements = await getActiveAnnouncements();
        } catch (_) {}
        res.json({
            success: true,
            banner,
            announcements: announcements.filter(a => a.is_active && a.is_published)
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// 5. GET /api/config/payment-qr - Dynamic Active Payment QR for Customer App
router.get(["/payment-qr", "/qr"], async (req, res) => {
    try {
        const qr = await getActivePaymentQr();
        res.json({
            success: true,
            qr
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// 5b. GET /api/config/cod - Public COD Status for Customer Apps & Checkout
router.get(["/cod", "/cod-status"], async (req, res) => {
    try {
        const config = await getDeliveryConfig();
        res.json({
            success: true,
            cod_enabled: Boolean(config.cod_enabled !== false),
            cod_holding_limit: Number(config.cod_holding_limit || 1000)
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// 5c. POST /api/admin/config/cod - Admin Toggle for Master COD Control
router.post(["/admin/cod", "/cod/toggle"], authenticateToken, adminOnly, async (req, res) => {
    try {
        const { cod_enabled, cod_holding_limit } = req.body || {};
        const adminName = req.body.admin_name || req.headers["x-admin-name"] || req.user?.admin_name || req.user?.name || "Super Admin";
        const updates = {};
        if (cod_enabled !== undefined) updates.cod_enabled = Boolean(cod_enabled);
        if (cod_holding_limit !== undefined) updates.cod_holding_limit = Number(cod_holding_limit);
        const updated = await updateDeliveryConfig(updates, adminName);
        res.json({
            success: true,
            message: `COD Master Switch is now ${updated.cod_enabled ? "ENABLED" : "DISABLED"} (Holding Limit: ₹${updated.cod_holding_limit || 1000})`,
            cod_enabled: updated.cod_enabled,
            cod_holding_limit: updated.cod_holding_limit
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

/* =========================================================================
   ADMIN CONFIGURATION ENDPOINTS
========================================================================= */

// 6. PUT or POST /api/admin/config/delivery - Update delivery & business configuration
router.all(["/admin/delivery", "/delivery/update", "/delivery", "/update"], authenticateToken, adminOnly, async (req, res) => {
    if (req.method !== "POST" && req.method !== "PUT") {
        return res.status(405).json({ success: false, message: "Method Not Allowed" });
    }
    try {
        const b = req.body || {};
        const adminName = b.admin_name || req.headers["x-admin-name"] || req.user?.admin_name || req.user?.name || "Super Admin";
        const updated = await updateDeliveryConfig(b, adminName);
        res.json({
            success: true,
            message: "Delivery & Business configuration successfully updated.",
            config: updated
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// 7. POST /api/admin/payment-qr/verify-password - Verify Dedicated Security Password
router.post(["/payment-qr/verify-password", "/verify-password", "/payment-qr/verify-security-password", "/verify-security-password"], authenticateToken, adminOnly, async (req, res) => {
    try {
        const { password } = req.body || {};
        const result = await verifyQrSecurityPassword(password);
        if (!result.verified) {
            return res.status(401).json({
                success: false,
                ...result
            });
        }
        res.json({
            success: true,
            ...result
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// 8. POST /api/admin/payment-qr/set-password - Update/Reset Dedicated Security Password
router.post(["/payment-qr/set-password", "/set-password"], authenticateToken, adminOnly, async (req, res) => {
    try {
        const { current_password, new_password, admin_name = "Super Admin" } = req.body || {};

        // If a current password was provided, verify it first
        if (current_password) {
            const chk = await verifyQrSecurityPassword(current_password);
            if (!chk.verified) {
                return res.status(401).json({ success: false, message: "Current security password incorrect." });
            }
        }

        const safeAdminName = admin_name || req.headers["x-admin-name"] || req.user?.name || "Super Admin";
        const result = await setQrSecurityPassword(new_password, safeAdminName);
        if (!result.success) {
            return res.status(400).json(result);
        }
        res.json(result);
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// 9. GET /api/admin/payment-qr/history - View QR Version History & Audit Trail
router.get(["/payment-qr/history", "/history"], authenticateToken, adminOnly, async (req, res) => {
    try {
        const history = await getPaymentQrHistory();
        res.json({
            success: true,
            history
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// 10. POST /api/admin/payment-qr/upload - Upload, Replace & Publish New Payment QR
router.post(["/payment-qr/upload", "/upload"], authenticateToken, adminOnly, upload.single("qr_image"), async (req, res) => {
    try {
        const { security_password, upi_id, merchant_name, notes, admin_name = "Super Admin", qr_image_base64 } = req.body || {};

        // Strict Security Password Validation
        const authCheck = await verifyQrSecurityPassword(security_password);
        if (!authCheck.verified) {
            // Clean up uploaded file if password failed
            if (req.file) {
                try { fs.unlinkSync(req.file.path); } catch (_) {}
            }
            return res.status(401).json({
                success: false,
                message: authCheck.message || "Unauthorized: Valid QR Security Password is required."
            });
        }

        let relativeUrl = "";
        if (req.file) {
            relativeUrl = `/api/uploads/payments/${req.file.filename}`;
        } else if (qr_image_base64) {
            const matches = qr_image_base64.match(/^data:([A-Za-z-+\/]+);base64,(.+)$/);
            const ext = (matches && matches[1].includes("png")) ? ".png" : ".jpg";
            const filename = `payment_qr_v${Date.now()}${ext}`;
            const targetPath = path.join(uploadDir, filename);
            const buffer = Buffer.from(matches ? matches[2] : qr_image_base64, "base64");
            fs.writeFileSync(targetPath, buffer);
            relativeUrl = `/api/uploads/payments/${filename}`;
        } else {
            return res.status(400).json({ success: false, message: "Payment QR image file or base64 is required." });
        }

        const safeAdminName = admin_name || req.headers["x-admin-name"] || req.user?.name || "Super Admin";
        const result = await uploadAndActivatePaymentQr({
            qr_image_url: relativeUrl,
            upi_id,
            merchant_name,
            notes,
            adminName: safeAdminName
        });

        res.json(result);
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// 11. POST /api/admin/payment-qr/status - Activate or Deactivate QR Code
router.post(["/payment-qr/status", "/status"], authenticateToken, adminOnly, async (req, res) => {
    try {
        const { security_password, is_active, admin_name = "Super Admin" } = req.body || {};

        const authCheck = await verifyQrSecurityPassword(security_password);
        if (!authCheck.verified) {
            return res.status(401).json({
                success: false,
                message: authCheck.message || "Unauthorized: Valid QR Security Password is required."
            });
        }

        const safeAdminName = admin_name || req.headers["x-admin-name"] || req.user?.name || "Super Admin";
        const result = await togglePaymentQrStatus({ is_active, adminName: safeAdminName });
        res.json(result);
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

/* =========================================================================
   CROSS-SERVICE SUBSCRIPTION BENEFIT (Active Thulirva Sub -> Free KC Delivery)
========================================================================= */
router.get("/cross-service-benefits", async (_req, res) => {
    res.set("Cache-Control", "no-store, no-cache, must-revalidate");
    const config = await getCrossServiceConfig();
    res.json({ success: true, config });
});

router.get("/cross-service-benefits/eligibility", authenticateToken, async (req, res) => {
    res.set("Cache-Control", "no-store, no-cache, must-revalidate");
    const subtotal = Number(req.query.subtotal || 0);
    const result = await checkFreeKcDeliveryEligibility({ userId: req.user?.id, subtotal });
    res.json({ success: true, ...result });
});

router.put("/admin/cross-service-benefits", authenticateToken, adminOnly, async (req, res) => {
    try {
        const actor = req.user?.email || req.user?.name || "admin";
        const updated = await updateCrossServiceConfig(req.body || {}, actor);
        try { getIO()?.emit("config:updated", { section: "cross_service_benefits", config: updated }); } catch (_) {}
        res.json({ success: true, message: "Cross-service subscriber benefit updated.", config: updated });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

/* =========================================================================
   DYNAMIC KARI & CATCH BRANDING & LOGO MANAGEMENT
========================================================================= */
router.get("/branding", async (_req, res) => {
    res.set("Cache-Control", "no-store, no-cache, must-revalidate");
    const cfg = await getKcBrandingConfig();
    const ver = cfg.version || 1;
    res.json({
        success: true,
        kc: {
            ...cfg,
            desktop_logo_url: cfg.desktop_enabled !== false ? versionBrandingUrl(cfg.desktop_logo_url, ver) : versionBrandingUrl(cfg.default_logo_url, ver),
            mobile_logo_url: cfg.mobile_enabled !== false ? versionBrandingUrl(cfg.mobile_logo_url, ver) : versionBrandingUrl(cfg.default_logo_url, ver),
            app_logo_url: cfg.app_enabled !== false ? versionBrandingUrl(cfg.app_logo_url, ver) : versionBrandingUrl(cfg.default_logo_url, ver)
        },
        thulirva: {
            brand_name: "Thulirva",
            tagline: "ROOTED IN NATURE",
            logo_url: "/assets/images/thulirva-favicon-512.png"
        }
    });
});

router.put("/admin/branding", authenticateToken, adminOnly, async (req, res) => {
    try {
        const cur = await getKcBrandingConfig();
        const b = req.body || {};
        const next = {
            ...cur,
            tagline: b.tagline !== undefined && String(b.tagline).trim() ? String(b.tagline).trim() : cur.tagline,
            desktop_logo_url: b.desktop_logo_url ? String(b.desktop_logo_url).split("?")[0] : cur.desktop_logo_url,
            mobile_logo_url: b.mobile_logo_url ? String(b.mobile_logo_url).split("?")[0] : cur.mobile_logo_url,
            app_logo_url: b.app_logo_url ? String(b.app_logo_url).split("?")[0] : cur.app_logo_url,
            desktop_enabled: b.desktop_enabled !== undefined ? Boolean(b.desktop_enabled) : cur.desktop_enabled,
            mobile_enabled: b.mobile_enabled !== undefined ? Boolean(b.mobile_enabled) : cur.mobile_enabled,
            app_enabled: b.app_enabled !== undefined ? Boolean(b.app_enabled) : cur.app_enabled,
            version: Number(cur.version || 1) + 1,
            updated_at: new Date().toISOString(),
            updated_by: req.user?.email || "admin"
        };
        await pool.query(
            `INSERT INTO system_settings (setting_key, setting_value, description, updated_by, updated_at)
             VALUES ('kc_branding_config', $1::jsonb, 'Centralized dynamic Kari & Catch branding and logo configuration', $2, CURRENT_TIMESTAMP)
             ON CONFLICT (setting_key)
             DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_by = EXCLUDED.updated_by, updated_at = CURRENT_TIMESTAMP`,
            [JSON.stringify(next), next.updated_by]
        );
        try { getIO()?.emit("branding:updated", { service_type: "meat_seafood", version: next.version, tagline: next.tagline }); } catch (_) {}
        res.json({ success: true, message: "KC branding updated.", kc: next });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/admin/branding/upload-logo", authenticateToken, adminOnly, brandingUpload.single("logo"), async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ success: false, message: "Please select a PNG, JPG, or WebP logo file." });
        }
        const variant = String(req.body?.variant || "all").toLowerCase(); // desktop | mobile | app | all
        const relUrl = `/uploads/branding/${req.file.filename}`;
        const cur = await getKcBrandingConfig();
        const next = {
            ...cur,
            desktop_logo_url: (variant === "desktop" || variant === "all") ? relUrl : cur.desktop_logo_url,
            mobile_logo_url: (variant === "mobile" || variant === "all") ? relUrl : cur.mobile_logo_url,
            app_logo_url: (variant === "app" || variant === "all") ? relUrl : cur.app_logo_url,
            version: Number(cur.version || 1) + 1,
            updated_at: new Date().toISOString(),
            updated_by: req.user?.email || "admin"
        };
        await pool.query(
            `INSERT INTO system_settings (setting_key, setting_value, description, updated_by, updated_at)
             VALUES ('kc_branding_config', $1::jsonb, 'Centralized dynamic Kari & Catch branding and logo configuration', $2, CURRENT_TIMESTAMP)
             ON CONFLICT (setting_key)
             DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_by = EXCLUDED.updated_by, updated_at = CURRENT_TIMESTAMP`,
            [JSON.stringify(next), next.updated_by]
        );
        try { getIO()?.emit("branding:updated", { service_type: "meat_seafood", version: next.version, logo_url: versionBrandingUrl(relUrl, next.version) }); } catch (_) {}
        res.json({ success: true, url: versionBrandingUrl(relUrl, next.version), raw_url: relUrl, kc: next });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/admin/branding/restore-default", authenticateToken, adminOnly, async (req, res) => {
    try {
        const cur = await getKcBrandingConfig();
        const next = {
            ...DEFAULT_KC_BRANDING,
            version: Number(cur.version || 1) + 1,
            updated_at: new Date().toISOString(),
            updated_by: req.user?.email || "admin"
        };
        await pool.query(
            `INSERT INTO system_settings (setting_key, setting_value, description, updated_by, updated_at)
             VALUES ('kc_branding_config', $1::jsonb, 'Centralized dynamic Kari & Catch branding and logo configuration', $2, CURRENT_TIMESTAMP)
             ON CONFLICT (setting_key)
             DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_by = EXCLUDED.updated_by, updated_at = CURRENT_TIMESTAMP`,
            [JSON.stringify(next), next.updated_by]
        );
        try { getIO()?.emit("branding:updated", { service_type: "meat_seafood", version: next.version, restored: true }); } catch (_) {}
        res.json({ success: true, message: "Default KC logo and tagline restored.", kc: next });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

module.exports = router;
