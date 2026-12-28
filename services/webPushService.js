const fs = require("fs");
const path = require("path");
const webpush = require("web-push");
const { pool } = require("../config/database");

const DATA_DIR = path.resolve(__dirname, "..", "data");
const VAPID_FILE = path.join(DATA_DIR, "vapid_keys.json");
const SUBS_FILE = path.join(DATA_DIR, "web_push_subscriptions.json");

function getOrCreateVapidKeys() {
    if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
        return {
            publicKey: process.env.VAPID_PUBLIC_KEY.trim(),
            privateKey: process.env.VAPID_PRIVATE_KEY.trim()
        };
    }
    if (process.env.NODE_ENV === "production") {
        console.warn("[SECURITY WARN] VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY env vars are not set in production. Move keys out of data/vapid_keys.json immediately.");
    }
    try {
        if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
        if (fs.existsSync(VAPID_FILE)) {
            const parsed = JSON.parse(fs.readFileSync(VAPID_FILE, "utf-8"));
            if (parsed.publicKey && parsed.privateKey) return parsed;
        }
        const keys = webpush.generateVAPIDKeys();
        if (process.env.NODE_ENV !== "production") {
            fs.writeFileSync(VAPID_FILE, JSON.stringify(keys, null, 2), "utf-8");
        }
        return keys;
    } catch (e) {
        console.warn("[WEBPUSH VAPID WARN]:", e.message);
        return webpush.generateVAPIDKeys();
    }
}

const vapidKeys = getOrCreateVapidKeys();
try {
    webpush.setVapidDetails(
        process.env.VAPID_SUBJECT || "mailto:support@thulirva.com",
        vapidKeys.publicKey,
        vapidKeys.privateKey
    );
} catch (e) {
    console.warn("[WEBPUSH INIT WARN]:", e.message);
}

function loadLocalSubs() {
    try {
        if (fs.existsSync(SUBS_FILE)) {
            return JSON.parse(fs.readFileSync(SUBS_FILE, "utf-8"));
        }
    } catch (_) {}
    return [];
}

function saveLocalSubs(subs) {
    try {
        if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
        fs.writeFileSync(SUBS_FILE, JSON.stringify(subs, null, 2), "utf-8");
    } catch (_) {}
}

function getPublicVapidKey() {
    return vapidKeys.publicKey;
}

async function saveWebPushSubscription({ userId = null, role = "customer", subscription, platform = "web", userAgent = "" }) {
    if (!subscription || !subscription.endpoint || !subscription.keys?.p256dh || !subscription.keys?.auth) {
        throw new Error("Invalid Web Push subscription payload.");
    }

    const endpoint = subscription.endpoint;
    const p256dh = subscription.keys.p256dh;
    const auth = subscription.keys.auth;

    try {
        await pool.query(
            `INSERT INTO web_push_subscriptions (user_id, role, endpoint, p256dh, auth, platform, user_agent, is_active, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, true, CURRENT_TIMESTAMP)
             ON CONFLICT (endpoint) DO UPDATE SET
                user_id = COALESCE(EXCLUDED.user_id, web_push_subscriptions.user_id),
                role = EXCLUDED.role,
                p256dh = EXCLUDED.p256dh,
                auth = EXCLUDED.auth,
                platform = EXCLUDED.platform,
                user_agent = EXCLUDED.user_agent,
                is_active = true,
                updated_at = CURRENT_TIMESTAMP`,
            [userId ? String(userId) : null, role, endpoint, p256dh, auth, platform, userAgent]
        );
    } catch (_) {}

    const subs = loadLocalSubs();
    const idx = subs.findIndex(s => s.endpoint === endpoint);
    const record = {
        user_id: userId ? String(userId) : null,
        role,
        endpoint,
        p256dh,
        auth,
        platform,
        user_agent: userAgent,
        is_active: true,
        updated_at: new Date().toISOString()
    };
    if (idx >= 0) subs[idx] = record;
    else subs.push(record);
    saveLocalSubs(subs);
    return record;
}

async function removeWebPushSubscription(endpoint) {
    if (!endpoint) return;
    try {
        await pool.query("UPDATE web_push_subscriptions SET is_active = false, updated_at = CURRENT_TIMESTAMP WHERE endpoint = $1", [endpoint]);
    } catch (_) {}
    const subs = loadLocalSubs().map(s => (s.endpoint === endpoint ? { ...s, is_active: false } : s));
    saveLocalSubs(subs);
}

async function sendWebPushToUser({ userId = null, role = "customer", title, message, url = "/", serviceType = "daily_essentials", orderId = null }) {
    let subs = [];
    try {
        if (userId) {
            const res = await pool.query(
                "SELECT endpoint, p256dh, auth FROM web_push_subscriptions WHERE user_id = $1 AND is_active = true",
                [String(userId)]
            );
            subs = res.rows || [];
        } else {
            const res = await pool.query(
                "SELECT endpoint, p256dh, auth FROM web_push_subscriptions WHERE role = $1 AND is_active = true LIMIT 200",
                [role]
            );
            subs = res.rows || [];
        }
    } catch (_) {
        subs = loadLocalSubs().filter(s => s.is_active && (!userId || String(s.user_id) === String(userId)));
    }

    if (!subs.length) return { sent: 0, failed: 0 };

    const isMeat = serviceType === "meat_seafood";
    const defaultIcon = isMeat ? "/thulirva-meat-favicon-192.png" : "/thulirva-favicon-192.png";
    const payload = JSON.stringify({
        title: title || (isMeat ? "Kari & Catch Update" : "THULIRVA Update"),
        body: message || "",
        icon: defaultIcon,
        badge: defaultIcon,
        data: {
            url: url || (isMeat
                ? (orderId ? `/kc/orders.html?order=${orderId}` : "/kc/account.html")
                : (orderId ? `/pages/account.html?order=${orderId}` : "/")),
            service_type: serviceType,
            order_id: orderId
        }
    });

    let sent = 0;
    let failed = 0;
    for (const s of subs) {
        try {
            await webpush.sendNotification(
                { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
                payload
            );
            sent++;
        } catch (err) {
            failed++;
            if (err.statusCode === 404 || err.statusCode === 410) {
                await removeWebPushSubscription(s.endpoint);
            }
        }
    }
    return { sent, failed };
}

module.exports = {
    getPublicVapidKey,
    saveWebPushSubscription,
    removeWebPushSubscription,
    sendWebPushToUser
};

