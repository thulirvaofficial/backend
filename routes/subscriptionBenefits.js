const express = require("express");
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const { pool } = require("../config/database");
const { authenticateToken, adminOnly } = require("../middleware/auth");
const benefitsService = require("../services/subscriptionBenefitsService");
const rewardsService = require("../services/rewardsService");
const { DAILY_SERVICE, normalizeServiceType } = require("../utils/serviceIsolation");

const bannerUploadDir = path.resolve(__dirname, "..", "public", "uploads", "announcements");
if (!fs.existsSync(bannerUploadDir)) fs.mkdirSync(bannerUploadDir, { recursive: true });
const bannerUpload = multer({
    storage: multer.diskStorage({
        destination: (_req, _file, cb) => cb(null, bannerUploadDir),
        filename: (_req, file, cb) => cb(null, `benefit_${Date.now()}_${Math.floor(Math.random() * 1000)}${path.extname(file.originalname) || ".jpg"}`)
    }),
    limits: { fileSize: 5 * 1024 * 1024 },
    fileFilter: (_req, file, cb) => file.mimetype.startsWith("image/") ? cb(null, true) : cb(new Error("Only JPG, PNG, WebP images are allowed."))
});

const customerRouter = express.Router();
const adminRouter = express.Router();

/* =========================================================================
   PUBLIC & CUSTOMER ROUTES (/api/benefits)
========================================================================= */

// Public active announcements filtered strictly by service_type
customerRouter.get("/announcements", async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
        await benefitsService.expireStaleRecords();
        const svc = normalizeServiceType(req.query.service_type || req.query.serviceType, DAILY_SERVICE, false);
        const r = await pool.query(
            `SELECT id, offer_id, title, description, banner_image, offer_type, service_scope, published_at, expires_at
             FROM benefit_announcements
             WHERE status = 'published'
               AND (scheduled_at IS NULL OR scheduled_at <= CURRENT_TIMESTAMP)
               AND (expires_at IS NULL OR expires_at >= CURRENT_TIMESTAMP)
               AND (service_scope = $1 OR service_scope = 'both')
             ORDER BY published_at DESC NULLS LAST, id DESC
             LIMIT 20`,
            [svc]
        );
        return res.json({ success: true, service_type: svc, announcements: r.rows });
    } catch (err) {
        return res.status(500).json({ success: false, message: "Unable to load announcements." });
    }
});

// Authenticated customer "MY MEMBERSHIP BENEFITS"
customerRouter.get("/my", authenticateToken, async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
        const svc = normalizeServiceType(req.query.service_type || req.query.serviceType, DAILY_SERVICE, false);
        const data = await benefitsService.getCustomerMembershipBenefits(req.user.id, svc);
        return res.json({ success: true, ...data });
    } catch (err) {
        console.error("[BENEFITS MY ERR]", err.message);
        return res.status(500).json({ success: false, message: "Unable to load membership benefits." });
    }
});

// Evaluate eligible entitlements for a cart/checkout (backend source of truth)
customerRouter.post("/evaluate-cart", authenticateToken, async (req, res) => {
    try {
        const { service_type, subtotal, delivery_fee } = req.body || {};
        const data = await benefitsService.evaluateBenefitsForCart({
            userId: req.user.id,
            serviceType: service_type || DAILY_SERVICE,
            subtotal: Number(subtotal || 0),
            deliveryFee: Number(delivery_fee || 0)
        });
        return res.json({ success: true, ...data });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

// Customer redeem validation preview (never lets client alter wallet directly)
customerRouter.post("/redeem/:entitlementId", authenticateToken, async (req, res) => {
    try {
        const entId = parseInt(req.params.entitlementId, 10);
        const svc = normalizeServiceType(req.body?.service_type, DAILY_SERVICE, false);
        const cur = await pool.query(
            "SELECT * FROM benefit_entitlements WHERE id = $1 AND user_id = $2 LIMIT 1",
            [entId, req.user.id]
        );
        const ent = cur.rows[0];
        if (!ent) return res.status(404).json({ success: false, message: "Benefit not found." });
        if (!benefitsService.isServiceEligible(ent.service_type, svc)) {
            return res.status(403).json({ success: false, message: "This benefit belongs to the other service." });
        }
        if (!["available", "partially_used"].includes(ent.status) || Number(ent.remaining_uses) <= 0) {
            return res.status(400).json({ success: false, message: `Benefit is ${ent.status}.` });
        }
        if (ent.expires_at && new Date(ent.expires_at) < new Date()) {
            return res.status(400).json({ success: false, message: "This benefit has expired." });
        }
        if (ent.requires_active_subscription) {
            const sub = await benefitsService.getActiveSubscriptionForUser(req.user.id);
            if (!sub) return res.status(403).json({ success: false, message: "Active subscription required to redeem this benefit." });
        }
        return res.json({
            success: true,
            message: "Benefit is valid and ready to apply at checkout.",
            entitlement: ent
        });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

/* =========================================================================
   ADMIN ROUTES (/api/admin/benefits — ALL PROTECTED)
========================================================================= */
adminRouter.use(authenticateToken, adminOnly);

// Analytics Dashboard
adminRouter.get("/analytics", async (req, res) => {
    try {
        const data = await benefitsService.getAnalytics({
            from: req.query.from || null,
            to: req.query.to || null,
            offerType: req.query.offer_type || null,
            planId: req.query.plan_id || null,
            serviceType: req.query.service_type || null
        });
        return res.json({ success: true, analytics: data });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

// List all offers
adminRouter.get("/offers", async (req, res) => {
    try {
        await benefitsService.expireStaleRecords();
        const conds = ["1=1"];
        const params = [];
        if (req.query.service_scope && req.query.service_scope !== "all") {
            params.push(benefitsService.normalizeScope(req.query.service_scope, DAILY_SERVICE));
            conds.push(`service_scope = $${params.length}`);
        }
        if (req.query.offer_type && req.query.offer_type !== "all") {
            params.push(req.query.offer_type);
            conds.push(`offer_type = $${params.length}`);
        }
        if (req.query.status && req.query.status !== "all") {
            params.push(req.query.status);
            conds.push(`status = $${params.length}`);
        }
        const r = await pool.query(
            `SELECT * FROM benefit_offers WHERE ${conds.join(" AND ")} ORDER BY created_at DESC LIMIT 200`,
            params
        );
        return res.json({ success: true, total: r.rows.length, offers: r.rows });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

// Create offer
adminRouter.post("/offers", async (req, res) => {
    try {
        const result = await benefitsService.createOffer(req.body || {}, req.user);
        req.app.get("io")?.emit("benefit:offer_updated", result.offer);
        return res.status(201).json({ success: true, ...result });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

// Update / Pause / Expire / Activate offer
adminRouter.put("/offers/:id", async (req, res) => {
    try {
        const id = parseInt(req.params.id, 10);
        const b = req.body || {};
        const validStatuses = ["draft", "scheduled", "active", "paused", "expired", "cancelled"];
        const nextStatus = b.status && validStatuses.includes(b.status) ? b.status : null;
        const r = await pool.query(
            `UPDATE benefit_offers SET
                title = COALESCE($1, title),
                description = COALESCE($2, description),
                status = COALESCE($3, status),
                expires_at = COALESCE($4, expires_at),
                min_order_value = COALESCE($5, min_order_value),
                terms = COALESCE($6, terms),
                updated_at = CURRENT_TIMESTAMP
             WHERE id = $7 RETURNING *`,
            [
                b.title || null,
                b.description !== undefined ? b.description : null,
                nextStatus,
                b.expires_at ? new Date(b.expires_at).toISOString() : null,
                b.min_order_value !== undefined ? Math.max(0, Number(b.min_order_value || 0)) : null,
                b.terms !== undefined ? b.terms : null,
                id
            ]
        );
        if (!r.rows[0]) return res.status(404).json({ success: false, message: "Offer not found." });
        await rewardsService.recordAuditLog({
            adminId: req.user.id,
            adminEmail: req.user.email,
            module: "subscription_benefits",
            action: "update_offer",
            reason: `Updated offer #${id}${nextStatus ? ` -> ${nextStatus}` : ""}`,
            afterState: r.rows[0]
        }).catch(() => {});
        req.app.get("io")?.emit("benefit:offer_updated", r.rows[0]);
        return res.json({ success: true, offer: r.rows[0] });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

// Manually assign an offer to target customers / selected users
adminRouter.post("/offers/:id/assign", async (req, res) => {
    try {
        const result = await benefitsService.assignOfferToEligibleUsers(req.params.id, {
            userIdsOverride: req.body?.user_ids || null,
            admin: req.user,
            sendAlerts: req.body?.send_notification === true,
            suffix: req.body?.campaign_key || new Date().toISOString().slice(0, 10)
        });
        return res.json({ success: true, ...result });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

// Announcements CRUD + Banner Upload + Publish/Pause/Cancel
adminRouter.get("/announcements", async (req, res) => {
    try {
        await benefitsService.expireStaleRecords();
        const r = await pool.query("SELECT * FROM benefit_announcements ORDER BY created_at DESC LIMIT 100");
        return res.json({ success: true, announcements: r.rows });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

adminRouter.post("/announcements", async (req, res) => {
    try {
        const b = req.body || {};
        if (!b.title || !String(b.title).trim()) {
            return res.status(400).json({ success: false, message: "Announcement title is required." });
        }
        const scope = benefitsService.normalizeScope(b.service_scope || b.service_type, DAILY_SERVICE);
        const status = b.publish_now ? "draft" : (b.scheduled_at ? "scheduled" : "draft");
        const r = await pool.query(
            `INSERT INTO benefit_announcements (
                offer_id, title, description, banner_image, offer_type, service_scope,
                target_type, target_plan_ids, target_user_ids, target_group_key,
                scheduled_at, expires_at, status, created_by
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10,$11,$12,$13,$14)
            RETURNING *`,
            [
                b.offer_id ? Number(b.offer_id) : null,
                String(b.title).trim(),
                b.description || null,
                b.banner_image || null,
                b.offer_type || null,
                scope,
                b.target_type || "all_active_subscribers",
                JSON.stringify(Array.isArray(b.target_plan_ids) ? b.target_plan_ids.map(Number) : []),
                JSON.stringify(Array.isArray(b.target_user_ids) ? b.target_user_ids.map(Number) : []),
                b.target_group_key || null,
                b.scheduled_at ? new Date(b.scheduled_at).toISOString() : null,
                b.expires_at ? new Date(b.expires_at).toISOString() : null,
                status,
                req.user.email || String(req.user.id)
            ]
        );
        let pubResult = null;
        if (b.publish_now === true) {
            pubResult = await benefitsService.publishAnnouncement(r.rows[0].id, req.user, req.app.get("io"));
        }
        return res.status(201).json({
            success: true,
            announcement: pubResult ? pubResult.announcement : r.rows[0],
            delivery: pubResult ? { sent: pubResult.sent, failed: pubResult.failed, targeted: pubResult.targeted } : null
        });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

adminRouter.post("/announcements/:id/publish", async (req, res) => {
    try {
        const result = await benefitsService.publishAnnouncement(req.params.id, req.user, req.app.get("io"));
        return res.json({ success: true, ...result });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

adminRouter.put("/announcements/:id/status", async (req, res) => {
    try {
        const next = String(req.body?.status || "").toLowerCase();
        if (!["paused", "cancelled", "draft", "published"].includes(next)) {
            return res.status(400).json({ success: false, message: "Invalid announcement status." });
        }
        if (next === "published") {
            const result = await benefitsService.publishAnnouncement(req.params.id, req.user, req.app.get("io"));
            return res.json({ success: true, ...result });
        }
        const r = await pool.query(
            "UPDATE benefit_announcements SET status = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2 RETURNING *",
            [next, parseInt(req.params.id, 10)]
        );
        if (!r.rows[0]) return res.status(404).json({ success: false, message: "Announcement not found." });
        req.app.get("io")?.emit("benefit:announcement", { service_scope: r.rows[0].service_scope, announcement: r.rows[0] });
        return res.json({ success: true, announcement: r.rows[0] });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

// Redemption History
adminRouter.get("/redemptions", async (req, res) => {
    try {
        const conds = ["1=1"];
        const params = [];
        if (req.query.service_type && req.query.service_type !== "all") {
            params.push(normalizeServiceType(req.query.service_type, DAILY_SERVICE, false));
            conds.push(`r.service_type = $${params.length}`);
        }
        if (req.query.offer_type && req.query.offer_type !== "all") {
            params.push(req.query.offer_type);
            conds.push(`r.redemption_type = $${params.length}`);
        }
        const q = await pool.query(
            `SELECT r.*, o.title AS offer_title, u.name AS customer_name, u.email AS customer_email
             FROM benefit_redemptions r
             LEFT JOIN benefit_offers o ON o.id = r.offer_id
             LEFT JOIN users u ON u.id = r.user_id
             WHERE ${conds.join(" AND ")}
             ORDER BY r.created_at DESC
             LIMIT 200`,
            params
        );
        return res.json({ success: true, redemptions: q.rows });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

// Active Subscribers helper list for Admin panel
adminRouter.get("/subscribers", async (req, res) => {
    try {
        const r = await pool.query(`
            SELECT s.id, s.user_id, s.plan_id, s.plan_name, s.status, s.start_date, s.expiry_date, s.price,
                   u.name AS customer_name, u.email AS customer_email, u.phone AS customer_phone,
                   COALESCE((SELECT COUNT(*)::int FROM benefit_entitlements e WHERE e.user_id::text = s.user_id::text AND e.status IN ('available','partially_used')), 0) AS active_benefits_count
            FROM subscriptions s
            LEFT JOIN users u ON u.id::text = s.user_id::text
            ORDER BY s.created_at DESC
            LIMIT 200
        `);
        return res.json({ success: true, subscribers: r.rows });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

// Upload promotional banner for offers / announcements
adminRouter.post("/upload-banner", bannerUpload.single("banner"), (req, res) => {
    if (!req.file) return res.status(400).json({ success: false, message: "No image uploaded." });
    const url = `/uploads/announcements/${req.file.filename}`;
    return res.json({ success: true, url, image_url: url, filename: req.file.filename });
});

module.exports = { customerRouter, adminRouter };
