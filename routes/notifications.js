const express = require("express");
const { pool } = require("../config/database");
const { authenticateToken, adminOnly } = require("../middleware/auth");
const { normalizeServiceType } = require("../utils/serviceIsolation");
const { IN_APP_NOTIFICATIONS, sendNotification, NOTIFICATION_DISPATCH_LOGS } = require("../services/notificationService");
const { DEVICE_TOKENS, addDeviceToken, getDeviceTokens, normalizeRoleAndAppType } = require("../services/tokenStore");

const router = express.Router();

// Fallback in-memory stores
let REAL_NOTIFICATIONS = [];
let IN_MEMORY_ANNOUNCEMENTS = [
    {
        id: 1,
        title: "🌾 Fresh Morning Milking Dispatched Daily",
        message: "Direct from our Kanchipuram pasture farms to your doorstep every morning by 7:00 AM. 100% pure, unadulterated & chilled fresh cow milk.",
        badge: "Farm Update",
        target_role: "all",
        is_published: true,
        created_by: "Admin",
        created_at: new Date(Date.now() - 86400000).toISOString()
    },
    {
        id: 2,
        title: "🧈 Traditional Bilona Cow Ghee Available",
        message: "Handcrafted Bilona cow ghee prepared from curd-churned butter is now in stock. Pure aroma, golden granules & rich in vitamins.",
        badge: "Special Release",
        target_role: "all",
        is_published: true,
        created_by: "Admin",
        created_at: new Date().toISOString()
    }
];

const SENT_EXPIRY_REMINDERS = new Set();

/* GET USER NOTIFICATIONS (REAL BACKEND NOTIFICATIONS ONLY, service_type aware) */
router.get("/user/:identifier", async (req, res) => {
    const ident = req.params.identifier.trim().toLowerCase();
    const rawSvc = req.query.service_type !== undefined ? req.query.service_type : req.query.serviceType;
    const svc = rawSvc && String(rawSvc).toLowerCase().trim() !== "all"
        ? normalizeServiceType(rawSvc, null, true)
        : null;
    try {
        const result = svc
            ? await pool.query(
                `SELECT * FROM notifications
                 WHERE (LOWER(COALESCE(user_id::text, ''))=$1 OR $1='all')
                   AND (service_type = $2 OR ($2 = 'daily_essentials' AND (service_type IS NULL OR service_type = '')))
                 ORDER BY created_at DESC`,
                [ident, svc]
            )
            : await pool.query(
                "SELECT * FROM notifications WHERE LOWER(COALESCE(user_id::text, ''))=$1 OR $1='all' ORDER BY created_at DESC",
                [ident]
            );
        if (result.rows && result.rows.length) {
            return res.json({ success: true, service_type: svc || "all", notifications: result.rows });
        }
    } catch {}

    const source = (IN_APP_NOTIFICATIONS && IN_APP_NOTIFICATIONS.length) ? IN_APP_NOTIFICATIONS : REAL_NOTIFICATIONS;
    const userNotifs = source.filter(n => {
        if (ident !== "all") {
            const nUid = (n.user_id || "").toString().toLowerCase().trim();
            if (nUid !== ident) return false;
        }
        if (svc) {
            const nSvc = normalizeServiceType(n.service_type, "daily_essentials", false);
            if (nSvc !== svc) return false;
        }
        return true;
    });

    res.json({
        success: true,
        service_type: svc || "all",
        notifications: userNotifs
    });
});

/* GET ANNOUNCEMENTS (PUBLIC / APP HOMESCREEN / NEWS, service_type aware) */
router.get("/announcements", async (req, res) => {
    const rawSvc = req.query.service_type !== undefined ? req.query.service_type : req.query.serviceType;
    const svc = rawSvc && String(rawSvc).toLowerCase().trim() !== "all"
        ? normalizeServiceType(rawSvc, "daily_essentials", true)
        : null;
    try {
        const result = svc
            ? await pool.query(
                `SELECT * FROM announcements
                 WHERE is_published = true
                   AND (COALESCE(service_type, 'daily_essentials') = 'all' OR COALESCE(service_type, 'daily_essentials') = $1)
                 ORDER BY created_at DESC`,
                [svc]
            )
            : await pool.query(
                "SELECT * FROM announcements WHERE is_published = true ORDER BY created_at DESC"
            );
        if (result.rows.length) {
            return res.json({ success: true, service_type: svc || "all", announcements: result.rows });
        }
    } catch {}

    const filtered = IN_MEMORY_ANNOUNCEMENTS.filter(a => {
        if (!a.is_published) return false;
        if (!svc) return true;
        const aSvc = String(a.service_type || "daily_essentials").toLowerCase();
        return aSvc === "all" || normalizeServiceType(aSvc, "daily_essentials", false) === svc;
    });
    res.json({
        success: true,
        service_type: svc || "all",
        announcements: filtered
    });
});

/* MARK NOTIFICATION AS READ */
router.put("/:id/read", async (req, res) => {
    const id = req.params.id;
    try {
        await pool.query("UPDATE notifications SET is_read = true WHERE id = $1", [id]);
    } catch {}

    const notif = IN_APP_NOTIFICATIONS.find(n => n.id === id) || REAL_NOTIFICATIONS.find(n => n.id === id);
    if (notif) notif.is_read = true;

    res.json({ success: true, message: "Notification marked as read" });
});

/* MARK ALL AS READ FOR USER (optionally scoped by service_type) */
router.put("/user/:identifier/read-all", async (req, res) => {
    const ident = req.params.identifier.trim().toLowerCase();
    const rawSvc = req.query.service_type !== undefined ? req.query.service_type : (req.body && req.body.service_type);
    const svc = rawSvc && String(rawSvc).toLowerCase().trim() !== "all"
        ? normalizeServiceType(rawSvc, null, true)
        : null;
    try {
        if (svc) {
            await pool.query(
                `UPDATE notifications SET is_read = true
                 WHERE LOWER(user_id::text) = $1
                   AND (service_type = $2 OR ($2 = 'daily_essentials' AND (service_type IS NULL OR service_type = '')))`,
                [ident, svc]
            );
        } else {
            await pool.query("UPDATE notifications SET is_read = true WHERE LOWER(user_id::text) = $1", [ident]);
        }
    } catch {}

    IN_APP_NOTIFICATIONS.forEach(n => {
        if ((n.user_id || "").toString().toLowerCase() === ident || ident === "all") {
            if (!svc || normalizeServiceType(n.service_type, "daily_essentials", false) === svc) {
                n.is_read = true;
            }
        }
    });

    res.json({ success: true, message: "All notifications marked as read" });
});

/* REGISTER FCM / APNS DEVICE TOKEN */
router.post("/register-token", async (req, res) => {
    const { token, platform, user_id, role, app_type, appType, device_id, deviceId } = req.body;
    if (!token) {
        return res.status(400).json({ success: false, message: "Token is required" });
    }

    const norm = normalizeRoleAndAppType(role, app_type || appType, user_id);
    const resolvedDeviceId = device_id || deviceId || null;

    try {
        await pool.query(
            `INSERT INTO device_tokens (token, device_type, user_id, role, app_type, device_id, is_active, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, true, CURRENT_TIMESTAMP)
             ON CONFLICT (token) DO UPDATE
             SET user_id = EXCLUDED.user_id,
                 role = EXCLUDED.role,
                 app_type = EXCLUDED.app_type,
                 device_id = COALESCE(EXCLUDED.device_id, device_tokens.device_id),
                 is_active = true,
                 updated_at = CURRENT_TIMESTAMP`,
            [token, platform || 'android', user_id ? user_id.toString() : null, norm.role, norm.app_type, resolvedDeviceId]
        );
    } catch (dbErr) {
        // Fallback for minimal schema
        await pool.query(
            `INSERT INTO device_tokens (token, device_type, user_id, role, is_active, updated_at)
             VALUES ($1, $2, $3, $4, true, CURRENT_TIMESTAMP)
             ON CONFLICT (token) DO UPDATE
             SET user_id = EXCLUDED.user_id, role = EXCLUDED.role, is_active = true, updated_at = CURRENT_TIMESTAMP`,
            [token, platform || 'android', user_id ? user_id.toString() : null, norm.role]
        ).catch(() => {});
    }

    // Synchronize to shared token store
    addDeviceToken({
        token,
        platform: platform || "android",
        user_id: user_id ? user_id.toString() : null,
        role: norm.role,
        app_type: norm.app_type,
        device_id: resolvedDeviceId
    });

    console.log(`✓ [TOKEN REGISTERED] Device push token saved for ${norm.role} [${norm.app_type}] (user_id: ${user_id || 'guest'})`);
    res.json({
        success: true,
        message: "Device push token registered successfully",
        role: norm.role,
        app_type: norm.app_type
    });
});

/* UPDATE NOTIFICATION PREFERENCE (PUSH / MORNING REMINDER) */
router.post("/update-preference", async (req, res) => {
    const { token, user_id, push_enabled, morning_reminder } = req.body;
    try {
        if (token) {
            await pool.query(
                "UPDATE device_tokens SET is_active = $1, updated_at = CURRENT_TIMESTAMP WHERE token = $2",
                [push_enabled !== false, token]
            ).catch(() => {});
        }
        if (user_id) {
            await pool.query(
                "UPDATE device_tokens SET is_active = $1, updated_at = CURRENT_TIMESTAMP WHERE user_id = $2",
                [push_enabled !== false, user_id]
            ).catch(() => {});
        }
        console.log(`✓ [NOTIFICATION PREFERENCE] push_enabled=${push_enabled} for user=${user_id || 'guest'}`);
        res.json({ success: true, message: "Notification preferences updated successfully" });
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});

/* ============================================================
   ADMIN NEWS & NOTIFICATION MANAGEMENT (REQUIREMENT 4)
============================================================ */

/* GET ALL ANNOUNCEMENTS & BROADCASTS (ADMIN) */
router.get("/admin/all", authenticateToken, adminOnly, async (req, res) => {
    try {
        const result = await pool.query("SELECT * FROM announcements ORDER BY created_at DESC");
        if (result.rows.length) {
            return res.json({ success: true, announcements: result.rows });
        }
    } catch {}

    res.json({ success: true, announcements: IN_MEMORY_ANNOUNCEMENTS });
});

/* PUBLISH NEW ANNOUNCEMENT / BROADCAST PUSH NOTIFICATION */
router.post("/admin/broadcast", authenticateToken, adminOnly, async (req, res) => {
    const { title, message, badge, target_role, send_push, service_type, serviceType } = req.body;
    if (!title || !message) {
        return res.status(400).json({ success: false, message: "Title and message are required" });
    }
    const { normalizeServiceType } = require("../utils/serviceIsolation");
    const normSvc = normalizeServiceType(service_type !== undefined ? service_type : serviceType, "all", true);

    let createdAnnouncement = null;

    try {
        const result = await pool.query(
            `INSERT INTO announcements (title, message, badge, target_role, service_type, is_published, created_by)
             VALUES ($1, $2, $3, $4, $5, true, $6)
             RETURNING *`,
            [title, message, badge || 'Announcement', target_role || 'all', normSvc, req.user?.name || 'Admin']
        );
        createdAnnouncement = result.rows[0];
    } catch (err) {
        const newAnn = {
            id: IN_MEMORY_ANNOUNCEMENTS.length + 1,
            title,
            message,
            badge: badge || 'Announcement',
            target_role: target_role || 'all',
            service_type: normSvc,
            is_published: true,
            created_by: req.user?.name || 'Admin',
            created_at: new Date().toISOString()
        };
        IN_MEMORY_ANNOUNCEMENTS.unshift(newAnn);
        createdAnnouncement = newAnn;
    }

    const role = (target_role || 'all').toLowerCase();

    // 1. Broadcast notification to customers
    if (role === 'all' || role === 'customer') {
        await sendNotification({
            userId: null,
            title: `📢 ${title}`,
            message,
            type: "announcement",
            targetId: createdAnnouncement.id,
            serviceType: normSvc,
            forAdmin: false
        }).catch(() => {});
    }

    // 2. Broadcast alert to admins
    if (role === 'all' || role === 'admin') {
        await sendNotification({
            userId: null,
            title: `📢 Admin Announcement: ${title}`,
            message,
            type: "announcement",
            targetId: createdAnnouncement.id,
            serviceType: normSvc,
            forAdmin: true
        }).catch(() => {});
    }

    res.json({
        success: true,
        message: "Announcement published and broadcast sent to registered customers",
        announcement: createdAnnouncement
    });
});

/* EDIT ANNOUNCEMENT */
router.put("/admin/:id", authenticateToken, adminOnly, async (req, res) => {
    const id = parseInt(req.params.id);
    const { title, message, badge, is_published } = req.body;

    try {
        const result = await pool.query(
            `UPDATE announcements SET
                title = COALESCE($1, title),
                message = COALESCE($2, message),
                badge = COALESCE($3, badge),
                is_published = COALESCE($4, is_published),
                updated_at = CURRENT_TIMESTAMP
             WHERE id = $5
             RETURNING *`,
            [title, message, badge, is_published, id]
        );
        if (result.rows.length) {
            return res.json({ success: true, announcement: result.rows[0] });
        }
    } catch {}

    const idx = IN_MEMORY_ANNOUNCEMENTS.findIndex(a => a.id === id);
    if (idx !== -1) {
        IN_MEMORY_ANNOUNCEMENTS[idx] = { ...IN_MEMORY_ANNOUNCEMENTS[idx], ...req.body };
        return res.json({ success: true, announcement: IN_MEMORY_ANNOUNCEMENTS[idx] });
    }

    res.status(404).json({ success: false, message: "Announcement not found" });
});

/* DELETE ANNOUNCEMENT */
router.delete("/admin/:id", authenticateToken, adminOnly, async (req, res) => {
    const id = parseInt(req.params.id);
    try {
        await pool.query("DELETE FROM announcements WHERE id = $1", [id]);
    } catch {}

    IN_MEMORY_ANNOUNCEMENTS = IN_MEMORY_ANNOUNCEMENTS.filter(a => a.id !== id);
    res.json({ success: true, message: "Announcement deleted" });
});

/* ============================================================
   SUBSCRIPTION EXPIRY SCHEDULER
============================================================ */
async function checkSubscriptionExpiryScheduler() {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const dateStr = today.toISOString().split("T")[0];

    let subscriptions = [];
    try {
        const res = await pool.query("SELECT * FROM subscriptions WHERE LOWER(status) = 'active'");
        subscriptions = res.rows || [];
    } catch (_) {}

    const subRoute = require("./subscriptions");
    const memSubs = (typeof subRoute.getSubscriptions === "function" ? subRoute.getSubscriptions() : null) || [];
    const dbIds = new Set(subscriptions.map(s => s.id.toString()));
    for (const m of memSubs) {
        if (!dbIds.has(m.id.toString())) subscriptions.push(m);
    }

    subscriptions.forEach(sub => {
        if (!sub.status || sub.status.toLowerCase() !== "active") return;

        let expiryDate = null;
        if (sub.expiry_date) {
            expiryDate = new Date(sub.expiry_date);
        } else if (sub.start_date) {
            const startDate = new Date(sub.start_date);
            const duration = sub.duration_days || (sub.time_period && sub.time_period.includes("15") ? 15 : 30);
            expiryDate = new Date(startDate.getTime() + duration * 24 * 60 * 60 * 1000);
        }

        if (!expiryDate || isNaN(expiryDate.getTime())) return;
        expiryDate.setHours(0, 0, 0, 0);

        const diffTime = expiryDate.getTime() - today.getTime();
        const daysRemaining = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

        if (daysRemaining >= 0 && daysRemaining <= 5) {
            const reminderKey = `${sub.id}_${dateStr}`;
            if (!SENT_EXPIRY_REMINDERS.has(reminderKey)) {
                SENT_EXPIRY_REMINDERS.add(reminderKey);

                const expiryFormatted = expiryDate.toLocaleDateString("en-IN", {
                    day: "numeric",
                    month: "short",
                    year: "numeric"
                });

                sendNotification({
                    userId: sub.user_id || sub.userId || 1,
                    title: "Subscription Expiring Soon",
                    message: daysRemaining === 0
                        ? `Your ${sub.product_name || "Milk"} subscription expires today! Renew now to ensure fresh morning delivery tomorrow.`
                        : `Your ${sub.product_name || "Milk"} subscription will expire in ${daysRemaining} day${daysRemaining > 1 ? "s" : ""} on ${expiryFormatted}. Tap to renew.`,
                    type: "subscription_expiry",
                    targetId: sub.id,
                    forAdmin: false
                }).catch(() => {});
            }
        }
    });
}

router.post("/run-expiry-check", authenticateToken, adminOnly, (req, res) => {
    checkSubscriptionExpiryScheduler();
    res.json({
        success: true,
        message: "Subscription expiry check executed successfully"
    });
});

/* DEACTIVATE / DEREGISTER FCM DEVICE TOKEN (ON LOGOUT) */
router.post("/deactivate-token", async (req, res) => {
    const { token } = req.body;
    if (!token) {
        return res.status(400).json({ success: false, message: "Token is required" });
    }
    const { deactivateToken } = require("../services/tokenStore");
    try {
        await pool.query(
            "UPDATE device_tokens SET is_active = false, user_id = null, role = 'guest', updated_at = CURRENT_TIMESTAMP WHERE token = $1",
            [token]
        );
    } catch {}
    deactivateToken(token);
    console.log(`✓ [TOKEN DEACTIVATED] Token ${token.substring(0, 15)}... marked inactive on logout`);
    res.json({ success: true, message: "Token deactivated successfully" });
});

/* NOTIFICATION DIAGNOSTIC & STATS ENDPOINT (REQUIREMENT 9) */
const diagnosticHandler = async (req, res) => {
    const fs = require("fs");
    const path = require("path");
    const defaultPath = path.join(__dirname, "..", "config", "firebase-service-account.json");
    const b64Path = path.join(__dirname, "..", "config", "firebase-service-account.b64");
    const hasDefaultKey = fs.existsSync(defaultPath);
    const hasB64Key = fs.existsSync(b64Path);
    const customKeyPath = process.env.FIREBASE_SERVICE_ACCOUNT_KEY;
    const hasCustomKey = customKeyPath ? fs.existsSync(customKeyPath) : false;
    const isJsonEnv = customKeyPath && customKeyPath.trim().startsWith("{");
    const hasB64Env = !!process.env.FIREBASE_SERVICE_ACCOUNT_BASE64;

    let serviceAccountDetails = null;
    if (hasDefaultKey) {
        try {
            const parsed = JSON.parse(fs.readFileSync(defaultPath, "utf8"));
            serviceAccountDetails = { client_email: parsed.client_email, project_id: parsed.project_id, has_key: !!parsed.private_key };
        } catch (_) {}
    } else if (hasB64Key) {
        try {
            const decoded = Buffer.from(fs.readFileSync(b64Path, "utf8").trim(), "base64").toString("utf8");
            const parsed = JSON.parse(decoded);
            serviceAccountDetails = { client_email: parsed.client_email, project_id: parsed.project_id, has_key: !!parsed.private_key };
        } catch (_) {}
    } else if (hasCustomKey) {
        try {
            const parsed = JSON.parse(fs.readFileSync(customKeyPath, "utf8"));
            serviceAccountDetails = { client_email: parsed.client_email, project_id: parsed.project_id, has_key: !!parsed.private_key };
        } catch (_) {}
    } else if (isJsonEnv) {
        try {
            const parsed = JSON.parse(customKeyPath);
            serviceAccountDetails = { client_email: parsed.client_email, project_id: parsed.project_id, has_key: !!parsed.private_key };
        } catch (_) {}
    } else if (hasB64Env) {
        try {
            const decoded = Buffer.from(process.env.FIREBASE_SERVICE_ACCOUNT_BASE64, "base64").toString("utf8");
            const parsed = JSON.parse(decoded);
            serviceAccountDetails = { client_email: parsed.client_email, project_id: parsed.project_id, has_key: !!parsed.private_key };
        } catch (_) {}
    }

    let tokenStats = { totalActive: 0, adminActive: 0, customerActive: 0, partnerActive: 0, recentTokens: [] };
    try {
        const statsRes = await pool.query(`
            SELECT 
                COUNT(*) as total,
                COUNT(*) FILTER (WHERE role = 'admin' AND is_active = true) as admin_count,
                COUNT(*) FILTER (WHERE (role IN ('partner', 'delivery_partner') OR app_type = 'partner') AND is_active = true) as partner_count,
                COUNT(*) FILTER (WHERE role = 'customer' AND (app_type = 'customer' OR app_type IS NULL) AND is_active = true) as customer_count
            FROM device_tokens
        `);
        if (statsRes.rows.length) {
            tokenStats.totalActive = parseInt(statsRes.rows[0].total || 0);
            tokenStats.adminActive = parseInt(statsRes.rows[0].admin_count || 0);
            tokenStats.partnerActive = parseInt(statsRes.rows[0].partner_count || 0);
            tokenStats.customerActive = parseInt(statsRes.rows[0].customer_count || 0);
        }
        const recentRes = await pool.query(`
            SELECT id, user_id, role, app_type, device_type, is_active, SUBSTRING(token, 1, 15) as token_prefix, updated_at
            FROM device_tokens ORDER BY updated_at DESC LIMIT 10
        `);
        tokenStats.recentTokens = recentRes.rows;
    } catch (err) {
        tokenStats.error = err.message;
        tokenStats.inMemoryCount = DEVICE_TOKENS.length;
        tokenStats.inMemoryAdmin = DEVICE_TOKENS.filter(t => t.role === 'admin' && t.is_active).length;
        tokenStats.inMemoryPartner = DEVICE_TOKENS.filter(t => (t.role === 'delivery_partner' || t.role === 'partner' || t.app_type === 'partner') && t.is_active).length;
        tokenStats.inMemoryCustomer = DEVICE_TOKENS.filter(t => (t.role === 'customer' || t.app_type === 'customer') && t.role !== 'partner' && t.role !== 'delivery_partner' && t.role !== 'admin' && t.is_active).length;
    }

    const { NOTIFICATION_DISPATCH_LOGS } = require("../services/notificationService");
    const { isFirebaseInitialized } = require("../services/firebaseAdmin");

    res.json({
        success: true,
        serverTime: new Date().toISOString(),
        firebase: {
            hasDefaultKeyFile: hasDefaultKey,
            hasB64KeyFile: hasB64Key,
            hasCustomKeyFile: hasCustomKey,
            hasJsonInEnv: !!isJsonEnv,
            hasB64InEnv: hasB64Env,
            serviceAccount: serviceAccountDetails,
            isInitialized: isFirebaseInitialized(),
            projectId: process.env.FIREBASE_PROJECT_ID || "thulirva-e9697",
            googleApplicationCredentials: process.env.GOOGLE_APPLICATION_CREDENTIALS || null
        },
        tokens: tokenStats,
        recentDispatches: (NOTIFICATION_DISPATCH_LOGS || []).slice(0, 30)
    });
};
router.get("/diagnostic", authenticateToken, adminOnly, diagnosticHandler);
router.get("/stats", authenticateToken, adminOnly, diagnosticHandler);

/* INSTALL / UPDATE FIREBASE SERVICE ACCOUNT KEY ENDPOINT */
router.post("/install-key", authenticateToken, adminOnly, async (req, res) => {
    const fs = require("fs");
    const path = require("path");
    const { initFirebaseAdmin, isFirebaseInitialized } = require("../services/firebaseAdmin");

    try {
        let saObject = null;
        if (req.body.serviceAccount && typeof req.body.serviceAccount === "object") {
            saObject = req.body.serviceAccount;
        } else if (req.body.serviceAccountJson && typeof req.body.serviceAccountJson === "string") {
            saObject = JSON.parse(req.body.serviceAccountJson);
        } else if (req.body.serviceAccountBase64 && typeof req.body.serviceAccountBase64 === "string") {
            const decoded = Buffer.from(req.body.serviceAccountBase64, "base64").toString("utf8");
            saObject = JSON.parse(decoded);
        }

        if (!saObject || !saObject.private_key || !saObject.client_email) {
            return res.status(400).json({ success: false, error: "Invalid service account structure: private_key and client_email required" });
        }

        const defaultDir = path.join(__dirname, "..", "config");
        if (!fs.existsSync(defaultDir)) {
            fs.mkdirSync(defaultDir, { recursive: true });
        }
        const defaultPath = path.join(defaultDir, "firebase-service-account.json");
        fs.writeFileSync(defaultPath, JSON.stringify(saObject, null, 2), "utf8");

        // Reinitialize Firebase Admin SDK immediately
        initFirebaseAdmin(true);

        return res.json({
            success: true,
            message: "Firebase service account successfully installed and initialized",
            projectId: saObject.project_id,
            clientEmail: saObject.client_email,
            isInitialized: isFirebaseInitialized()
        });
    } catch (err) {
        return res.status(500).json({ success: false, error: err.message });
    }
});

/* GET FCM DELIVERY LOGS (ADMIN ONLY) */
router.get("/admin/logs", authenticateToken, adminOnly, async (req, res) => {
    let logs = [];
    try {
        const result = await pool.query("SELECT * FROM notification_logs ORDER BY created_at DESC LIMIT 50");
        if (result.rows.length) {
            logs = result.rows;
        }
    } catch {}

    const { NOTIFICATION_DISPATCH_LOGS } = require("../services/notificationService");
    if (!logs.length) {
        logs = NOTIFICATION_DISPATCH_LOGS || [];
    }

    res.json({
        success: true,
        logs: logs
    });
});

/* TEST FCM DISPATCH ENDPOINT FOR VERIFICATION */
router.post("/test-dispatch", authenticateToken, adminOnly, async (req, res) => {
    const { token, title, message, forAdmin, userId, type, targetId } = req.body;
    try {
        const result = await sendNotification({
            userId: userId || null,
            title: title || "Test Notification 🔔",
            message: message || "Testing push notification dispatch",
            type: type || "test_alert",
            targetId: targetId || "TEST-01",
            forAdmin: forAdmin === true,
            token: token || null
        });
        const { NOTIFICATION_DISPATCH_LOGS } = require("../services/notificationService");
        const latestLog = (NOTIFICATION_DISPATCH_LOGS || [])[0] || null;
        res.json({
            success: true,
            message: "Test dispatch executed",
            result,
            deliveryLog: latestLog
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

/* SUBMIT CUSTOMER ENQUIRY (NOTIFIES ADMIN) */
router.post("/enquiry", async (req, res) => {
    const { name, email, phone, subject, message } = req.body;
    sendNotification({
        title: "New Customer Enquiry 📩",
        message: `${name || 'Customer'} (${phone || email || ''}): ${subject || message || 'New farm query received'}`,
        type: "customer_enquiry",
        targetId: phone || email || "",
        forAdmin: true
    }).catch(() => {});
    res.json({ success: true, message: "Enquiry submitted successfully" });
});

module.exports = {
    router,
    checkSubscriptionExpiryScheduler
};
