const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { pool, isDbOnline } = require("../config/database");
const rewardsService = require("./rewardsService");

const AI_STORE_FILE = path.resolve(__dirname, "..", "data", "ai_support_store.json");
const PRODUCTS_FILE = path.resolve(__dirname, "..", "data", "products.json");
const ORDERS_FILE = path.resolve(__dirname, "..", "data", "orders.json");
const LOCATIONS_FILE = path.resolve(__dirname, "..", "data", "locations.json");
const DELIVERY_SETTINGS_FILE = path.resolve(__dirname, "..", "data", "delivery_settings.json");
const PLANS_FILE = path.resolve(__dirname, "..", "data", "subscription_plans.json");
const SUBSCRIPTIONS_FILE = path.resolve(__dirname, "..", "data", "subscriptions.json");
const COUPONS_FILE = path.resolve(__dirname, "..", "data", "coupons.json");

function defaultAiStore() {
    return {
        config: {
            id: 1,
            is_enabled: true,
            supported_languages: ["en", "ta"],
            human_escalation_phone: "+91 93606 71533",
            human_escalation_email: "support@thulirva.com",
            welcome_message_en: "Vanakkam! I am THULIRVA AI Assistant. Ask me about fresh milk, ghee, prices, delivery areas, orders, wallet, loyalty points, or refunds.",
            welcome_message_ta: "வணக்கம்! நான் துளிர்வா AI உதவியாளர். பால், நெய், விலைகள், டெலிவரி பகுதிகள், ஆர்டர்கள், வாலட் மற்றும் புள்ளிகள் பற்றி கேளுங்கள்.",
            custom_knowledge: "",
            updated_by: null,
            updated_at: new Date().toISOString()
        },
        conversations: []
    };
}

function readAiStore() {
    try {
        if (fs.existsSync(AI_STORE_FILE)) {
            return { ...defaultAiStore(), ...JSON.parse(fs.readFileSync(AI_STORE_FILE, "utf-8")) };
        }
    } catch (_) {}
    return defaultAiStore();
}

function writeAiStore(store) {
    const dir = path.dirname(AI_STORE_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const tmp = AI_STORE_FILE + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2), "utf-8");
    fs.renameSync(tmp, AI_STORE_FILE);
}

function readJsonSafe(filePath, fallback = []) {
    try {
        if (fs.existsSync(filePath)) return JSON.parse(fs.readFileSync(filePath, "utf-8"));
    } catch (_) {}
    return fallback;
}

async function getAiConfig() {
    if (isDbOnline()) {
        const res = await pool.query("SELECT * FROM ai_support_configs WHERE id = 1");
        if (res.rows[0]) return res.rows[0];
    }
    return readAiStore().config;
}

async function updateAiConfig(updates, admin) {
    const before = await getAiConfig();
    const next = {
        ...before,
        is_enabled: updates.is_enabled !== undefined ? Boolean(updates.is_enabled) : Boolean(before.is_enabled),
        supported_languages: Array.isArray(updates.supported_languages) && updates.supported_languages.length
            ? updates.supported_languages
            : (before.supported_languages || ["en", "ta"]),
        human_escalation_phone: String(updates.human_escalation_phone || before.human_escalation_phone || "+91 93606 71533"),
        human_escalation_email: String(updates.human_escalation_email || before.human_escalation_email || "support@thulirva.com"),
        welcome_message_en: String(updates.welcome_message_en || before.welcome_message_en),
        welcome_message_ta: String(updates.welcome_message_ta || before.welcome_message_ta),
        custom_knowledge: updates.custom_knowledge !== undefined ? String(updates.custom_knowledge) : (before.custom_knowledge || ""),
        updated_by: admin?.email || String(admin?.id || "admin"),
        updated_at: new Date().toISOString()
    };

    if (isDbOnline()) {
        await pool.query(
            `UPDATE ai_support_configs SET
                is_enabled=$1, supported_languages=$2, human_escalation_phone=$3, human_escalation_email=$4,
                welcome_message_en=$5, welcome_message_ta=$6, custom_knowledge=$7, updated_by=$8, updated_at=CURRENT_TIMESTAMP
             WHERE id=1`,
            [
                next.is_enabled, JSON.stringify(next.supported_languages), next.human_escalation_phone,
                next.human_escalation_email, next.welcome_message_en, next.welcome_message_ta,
                next.custom_knowledge, next.updated_by
            ]
        );
    } else {
        const store = readAiStore();
        store.config = next;
        writeAiStore(store);
    }

    await rewardsService.recordAuditLog({
        adminId: admin?.id,
        adminEmail: admin?.email,
        module: "ai_assistant",
        action: "update_ai_config",
        reason: updates.reason || "Updated AI Assistant configuration",
        beforeState: before,
        afterState: next
    });

    return next;
}

async function getLiveProducts() {
    if (isDbOnline()) {
        try {
            const res = await pool.query(`
                SELECT p.id, p.name, COALESCE(NULLIF(p.category, ''), c.name, 'General') AS category,
                       p.price, COALESCE(NULLIF(p.weight, ''), '1 Unit') AS unit, p.stock, p.status,
                       p.description, p.ingredients, p.storage_instructions, p.usage_instructions, p.shelf_life
                FROM products p
                LEFT JOIN categories c ON p.category_id = c.id
                WHERE p.status = 'active'
                ORDER BY p.id ASC LIMIT 200
            `);
            if (res.rows.length) return res.rows;
        } catch (_) {}
    }
    const raw = readJsonSafe(PRODUCTS_FILE, []);
    return Array.isArray(raw) ? raw.filter(p => p.status === "active" && p.is_active !== false) : [];
}

async function getLiveCoupons() {
    if (isDbOnline()) {
        try {
            const res = await pool.query(
                "SELECT code, title, description, discount_type, discount_value, min_order_amount, valid_until FROM coupons WHERE status = 'active' ORDER BY id ASC LIMIT 20"
            );
            if (res.rows.length) return res.rows;
        } catch (_) {}
    }
    const raw = readJsonSafe(COUPONS_FILE, []);
    return Array.isArray(raw) ? raw.filter(c => c.status === "active") : [];
}

async function getUserSubscriptions(userId, userEmail = null) {
    if (!userId && !userEmail) return [];
    if (isDbOnline()) {
        try {
            const res = await pool.query(
                `SELECT s.id, s.plan_name, s.product_name, s.status, s.frequency, s.time_period,
                        s.price, s.total_amount, s.start_date, s.end_date, s.next_delivery_date, s.quantity
                 FROM subscriptions s
                 WHERE s.user_id::text = $1 OR ($2 <> '' AND LOWER(COALESCE(s.customer_email, '')) = LOWER($2))
                 ORDER BY s.created_at DESC LIMIT 10`,
                [String(userId || ""), userEmail || ""]
            );
            return res.rows || [];
        } catch (_) {}
    }
    const raw = readJsonSafe(SUBSCRIPTIONS_FILE, []);
    return Array.isArray(raw)
        ? raw.filter(s =>
            (userId && String(s.user_id || s.customer_id) === String(userId)) ||
            (userEmail && String(s.customer_email || "").toLowerCase() === String(userEmail).toLowerCase())
        ).slice(0, 10)
        : [];
}

async function getConversationHistory(sessionId) {
    if (!sessionId) return [];
    if (isDbOnline()) {
        try {
            const res = await pool.query("SELECT messages FROM ai_conversations WHERE session_id = $1", [sessionId]);
            if (res.rows[0] && Array.isArray(res.rows[0].messages)) {
                return res.rows[0].messages.slice(-8);
            }
        } catch (_) {}
    }
    const conv = readAiStore().conversations.find(c => c.session_id === sessionId);
    return conv && Array.isArray(conv.messages) ? conv.messages.slice(-8) : [];
}

async function getLiveLocations() {
    if (isDbOnline()) {
        try {
            const res = await pool.query("SELECT id, area_name AS name, area_name AS area, pincode, is_active FROM serviceable_areas WHERE COALESCE(is_active, true) = true LIMIT 100");
            if (res.rows.length) return res.rows;
        } catch (_) {}
        try {
            const res2 = await pool.query("SELECT id, name, name AS area, is_active FROM delivery_locations WHERE COALESCE(is_active, true) = true LIMIT 100");
            if (res2.rows.length) return res2.rows;
        } catch (_) {}
    }
    const raw = readJsonSafe(LOCATIONS_FILE, []);
    return Array.isArray(raw) ? raw.filter(l => l.is_active !== false) : [];
}

async function getLiveDeliverySettings() {
    if (isDbOnline()) {
        const res = await pool.query("SELECT * FROM delivery_settings LIMIT 1").catch(() => ({ rows: [] }));
        if (res.rows[0]) return res.rows[0];
    }
    return readJsonSafe(DELIVERY_SETTINGS_FILE, null);
}

async function getUserRecentOrders(userId, userEmail = null, specificQuery = null) {
    if (!userId && !userEmail) return [];
    let orders = [];
    if (isDbOnline()) {
        try {
            const res = await pool.query(
                `SELECT id, order_number, customer_id, customer_name, customer_email, customer_phone,
                        order_type, delivery_type, order_status, payment_status, payment_method,
                        subtotal, delivery_charge, discount_amount, total,
                        address, city, pincode, delivery_slot, pickup_location_name, pickup_slot, created_at
                 FROM orders
                 WHERE customer_id = $1 OR ($2 <> '' AND LOWER(COALESCE(customer_email, '')) = LOWER($2))
                 ORDER BY created_at DESC LIMIT 10`,
                [userId || -1, userEmail || ""]
            );
            orders = res.rows || [];
            for (const o of orders) {
                const itemsRes = await pool.query(
                    "SELECT product_name, quantity, price, total, weight FROM order_items WHERE order_id = $1 ORDER BY id ASC",
                    [o.id]
                ).catch(() => ({ rows: [] }));
                o.items = itemsRes.rows || [];
            }
        } catch (_) {}
    }
    if (!orders.length) {
        const raw = readJsonSafe(ORDERS_FILE, []);
        orders = raw
            .filter(o =>
                (userId && (String(o.customer_id) === String(userId) || String(o.user_id) === String(userId))) ||
                (userEmail && String(o.customer_email || "").toLowerCase() === String(userEmail).toLowerCase())
            )
            .sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0))
            .slice(0, 10);
    }

    if (specificQuery) {
        const m = String(specificQuery).match(/#?([A-Za-z0-9-]*\d{2,})/);
        if (m) {
            const needle = m[1].toLowerCase();
            const matched = orders.filter(o =>
                String(o.id) === needle ||
                String(o.order_number || "").toLowerCase().includes(needle) ||
                String(o.order_number || o.id).slice(-4) === needle
            );
            if (matched.length > 0) return matched;
        }
    }
    return orders.slice(0, 5);
}

function formatOrderDetailText(o, lang = "en") {
    const orderNum = o.order_number || `#${o.id}`;
    const totalAmt = Number(o.total ?? o.total_amount ?? o.total_price ?? 0).toFixed(2);
    const status = (o.order_status || o.status || "pending").replace(/_/g, " ").toUpperCase();
    const payStatus = o.payment_status || "Pending";
    const payMethod = o.payment_method || "Online / COD";
    const isPickup = String(o.order_type || o.delivery_type || "").toLowerCase() === "pickup" || o.is_pickup === true;
    const code4 = String(o.order_number || o.id).slice(-4).padStart(4, "0");
    const dateStr = o.created_at ? new Date(o.created_at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) : "Recent";

    const itemsList = Array.isArray(o.items) && o.items.length
        ? o.items.map(it => {
            const nm = it.product_name || it.name || "Product";
            const wt = it.weight ? ` (${it.weight})` : "";
            const qty = Number(it.quantity || 1);
            const prc = Number(it.price || 0).toFixed(0);
            return `   - ${nm}${wt} × ${qty} = ₹${(qty * Number(it.price || 0)).toFixed(0)} (₹${prc}/ea)`;
        }).join("\n")
        : "   - Items summary available in My Orders";

    const fulfillment = isPickup
        ? (lang === "ta"
            ? `   📍 பிக்கப் ஸ்டால்: ${o.pickup_location_name || "Apartment Stall"} (${o.pickup_slot || "Scheduled Slot"})\n   🔑 4-இலக்க பிக்கப் குறியீடு: ${code4}`
            : `   📍 Pickup Stall: ${o.pickup_location_name || "Apartment Stall"} (${o.pickup_slot || "Scheduled Slot"})\n   🔑 4-Digit Pickup Code: ${code4}`)
        : (lang === "ta"
            ? `   🚚 டெலிவரி முகவரி: ${[o.address, o.city, o.pincode].filter(Boolean).join(", ") || "Saved Address"}`
            : `   🚚 Delivery Address: ${[o.address, o.city, o.pincode].filter(Boolean).join(", ") || "Saved Address"}`);

    if (lang === "ta") {
        return `📦 ஆர்டர் ${orderNum} (${dateStr})\n   நிலை: ${status} | கட்டணம்: ${payStatus} (${payMethod})\n${fulfillment}\n   பொருட்கள்:\n${itemsList}\n   மொத்தம்: ₹${totalAmt}`;
    }
    return `📦 Order ${orderNum} (${dateStr})\n   Status: ${status} | Payment: ${payStatus} (${payMethod})\n${fulfillment}\n   Items:\n${itemsList}\n   Total: ₹${totalAmt}`;
}

function detectLanguage(message, requestedLang) {
    if (requestedLang === "ta" || requestedLang === "en") return requestedLang;
    if (/[\u0B80-\u0BFF]/.test(message || "")) return "ta";
    return "en";
}

function matchProducts(message, products, history = []) {
    const q = (message || "").toLowerCase();
    const tamilMap = {
        "பால்": "milk",
        "நெய்": "ghee",
        "பன்னீர்": "paneer",
        "தயிர்": "curd",
        "வெண்ணெய்": "butter",
        "எண்ணெய்": "oil",
        "காய்கறி": "vegetable",
        "கீரை": "keerai",
        "பழம்": "fruit",
        "மசாலா": "masala",
        "காளான்": "mushroom"
    };
    let expanded = q;
    for (const [ta, en] of Object.entries(tamilMap)) {
        if (q.includes(ta)) expanded += " " + en;
    }

    // If follow-up asks about storage/ingredients/usage/1 litre without repeating product name, borrow last user turn
    if (/(storage|store|keep|ingredient|usage|use|shelf|expiry|1\s*l|1\s*lit|500\s*ml|price of it|that)/.test(expanded) && history.length > 0) {
        const prevUsers = history.filter(h => h.role === "user").slice(-2).map(h => h.text || "").join(" ").toLowerCase();
        expanded += " " + prevUsers;
    }

    const coreKeywords = ["milk", "ghee", "paneer", "curd", "butter", "oil", "honey", "keerai", "tomato", "onion", "mushroom"];
    const tokens = expanded.split(/[\s,?.!]+/).filter(t =>
        t.length >= 3 && !["price", "cost", "rate", "what", "how", "much", "available", "product", "products", "tell", "about", "buy", "order", "fresh", "the", "for", "and", "with", "storage", "ingredients"].includes(t)
    );
    const keywords = [...tokens];
    coreKeywords.forEach(k => {
        if (expanded.includes(k) && !keywords.includes(k)) keywords.push(k);
    });

    if (/(all product|what product|available product|catalog|menu|பொருட்கள்)/.test(q) && keywords.length === 0) {
        return products.slice(0, 8);
    }
    if (keywords.length === 0) return [];

    let matches = products.filter(p => {
        const hay = `${p.name || ""} ${p.category || ""} ${p.unit || ""}`.toLowerCase();
        return keywords.some(k => hay.includes(k));
    });

    // Narrow by size if user explicitly asked for 500ml or 1L/1 litre
    if (/500\s*ml/.test(expanded)) {
        const sized = matches.filter(p => /500\s*ml/i.test(`${p.name} ${p.unit}`));
        if (sized.length) matches = sized;
    } else if (/(1\s*l|1\s*lit|1000\s*ml)/.test(expanded)) {
        const sized = matches.filter(p => /(1\s*l|1\s*lit|1000\s*ml)/i.test(`${p.name} ${p.unit}`));
        if (sized.length) matches = sized;
    }
    return matches.slice(0, 6);
}

async function saveConversationTurn({ sessionId, userId, language, userMessage, assistantReply, escalated = false, ticketId = null }) {
    const sid = sessionId || `ai_${crypto.randomBytes(6).toString("hex")}`;
    const turnUser = { role: "user", text: userMessage, ts: new Date().toISOString() };
    const turnBot = { role: "assistant", text: assistantReply, ts: new Date().toISOString() };

    if (isDbOnline()) {
        const existing = await pool.query("SELECT * FROM ai_conversations WHERE session_id = $1", [sid]);
        if (existing.rows[0]) {
            const msgs = Array.isArray(existing.rows[0].messages) ? existing.rows[0].messages : [];
            msgs.push(turnUser, turnBot);
            await pool.query(
                "UPDATE ai_conversations SET messages=$1, language=$2, escalated_to_human=COALESCE($3, escalated_to_human), ticket_id=COALESCE($4, ticket_id), updated_at=CURRENT_TIMESTAMP WHERE session_id=$5",
                [JSON.stringify(msgs.slice(-40)), language, escalated || null, ticketId, sid]
            );
        } else {
            await pool.query(
                "INSERT INTO ai_conversations (session_id, user_id, language, messages, escalated_to_human, ticket_id) VALUES ($1,$2,$3,$4,$5,$6)",
                [sid, userId || null, language, JSON.stringify([turnUser, turnBot]), Boolean(escalated), ticketId]
            );
        }
        return sid;
    }

    const store = readAiStore();
    let conv = store.conversations.find(c => c.session_id === sid);
    if (!conv) {
        conv = {
            id: (store.conversations[0]?.id || 0) + 1,
            session_id: sid,
            user_id: userId || null,
            language,
            messages: [],
            escalated_to_human: false,
            ticket_id: null,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString()
        };
        store.conversations.unshift(conv);
    }
    conv.language = language;
    conv.messages.push(turnUser, turnBot);
    if (conv.messages.length > 40) conv.messages = conv.messages.slice(-40);
    if (escalated) conv.escalated_to_human = true;
    if (ticketId) conv.ticket_id = ticketId;
    conv.updated_at = new Date().toISOString();
    if (store.conversations.length > 200) store.conversations.length = 200;
    writeAiStore(store);
    return sid;
}

async function handleChat({ message, language = null, sessionId = null, user = null }) {
    const cfg = await getAiConfig();
    const lang = detectLanguage(message, language);

    if (!cfg.is_enabled) {
        return {
            enabled: false,
            session_id: sessionId,
            language: lang,
            reply: lang === "ta"
                ? `AI உதவி தற்போது நிறுத்தி வைக்கப்பட்டுள்ளது. தயவுசெய்து ${cfg.human_escalation_phone} அல்லது ${cfg.human_escalation_email} வழியாக தொடர்பு கொள்ளவும்.`
                : `AI Support is currently disabled by admin. Please contact our support team at ${cfg.human_escalation_phone} or ${cfg.human_escalation_email}.`,
            can_escalate: true
        };
    }

    const q = (message || "").trim().toLowerCase();
    const history = await getConversationHistory(sessionId);
    let reply = "";
    let suggestEscalate = false;
    let quickActions = [];

    // 1. Human escalation intent
    if (/(human|agent|call|talk to|person|complaint|refund|issue|problem|damaged|spoiled|பேச|புகார்|பணம் திரும்ப|மனிதர்)/.test(q)) {
        suggestEscalate = true;
        if (/(refund|complaint|damaged|spoiled|பணம் திரும்ப|புகார்)/.test(q)) {
            reply = lang === "ta"
                ? `உங்கள் சிரமத்திற்கு வருந்துகிறோம். ரீஃபண்ட் அல்லது ஆர்டர் புகார்களுக்கு, கீழே உள்ள "Connect to Human Support" பொத்தானை அழுத்தி ஆதரவு டிக்கெட் உருவாக்கலாம் அல்லது ${cfg.human_escalation_phone} / ${cfg.human_escalation_email} ஐ தொடர்பு கொள்ளலாம்.`
                : `I'm sorry you experienced an issue. For refunds or order complaints, tap "Connect to Human Support" below to open a support ticket with screenshots, or contact us at ${cfg.human_escalation_phone} (${cfg.human_escalation_email}).`;
        } else {
            reply = lang === "ta"
                ? `நிச்சயமாக! எங்கள் வாடிக்கையாளர் சேவை குழுவை ${cfg.human_escalation_phone} அல்லது ${cfg.human_escalation_email} வழியாக தொடர்பு கொள்ளலாம், அல்லது கீழே "Connect to Human Support" என்பதைத் தேர்ந்தெடுக்கவும்.`
                : `You can reach our support team at ${cfg.human_escalation_phone} or ${cfg.human_escalation_email}, or tap "Connect to Human Support" below to create a support ticket.`;
        }
        quickActions = [{ label: lang === "ta" ? "மனித உதவி டிக்கெட்" : "Open Support Tickets", action: "support" }];
    }
    // 2. Coupons & Offers intent
    else if (/(coupon|offer|promo|discount|code|கூப்பன்|சலுகை|தள்ளுபடி)/.test(q)) {
        const coupons = await getLiveCoupons();
        if (!coupons.length) {
            reply = lang === "ta"
                ? "தற்போது செயலில் உள்ள கூப்பன்கள் எதுவும் இல்லை. புதிய சலுகைகளுக்கு Offers பக்கத்தைப் பார்க்கவும்."
                : "There are no active coupon codes right now. Check the Offers section or earn loyalty points on every order.";
        } else {
            const lines = coupons.slice(0, 6).map(c => {
                const disc = c.discount_type === "percentage" ? `${c.discount_value}% OFF` : `₹${c.discount_value} OFF`;
                const minOrd = Number(c.min_order_amount || 0) > 0 ? ` (Min order ₹${c.min_order_amount})` : "";
                return `• ${c.code}: ${disc}${minOrd}${c.title ? ` — ${c.title}` : ""}`;
            });
            reply = (lang === "ta" ? "தற்போதுள்ள கூப்பன்கள் & சலுகைகள்:\n" : "Active THULIRVA Coupons & Offers:\n") + lines.join("\n");
        }
        quickActions = [{ label: lang === "ta" ? "சலுகைகளைப் பார்க்க" : "View Offers", action: "offers" }];
    }
    // 3. Wallet / Loyalty / Cashback / Deposit Rewards intent
    else if (/(wallet|balance|point|loyalty|cashback|deposit|bottle|redeem|reward|வாலட்|புள்ளி|கேஷ்பேக்|டெபாசிட்|பாட்டில்)/.test(q)) {
        if (!user || !user.id) {
            reply = lang === "ta"
                ? "உங்கள் வாலட் இருப்பு, லாயல்டி புள்ளிகள், கேஷ்பேக் மற்றும் பாட்டில் டெபாசிட் வெகுமதிகளைப் பார்க்க தயவுசெய்து உள்நுழையவும் (Login)."
                : "Please sign in to view your live THULIRVA Wallet balance, Loyalty Points, Cashback, and Bottle Deposit Rewards. Once signed in, you can claim rewards and redeem points at checkout.";
            quickActions = [{ label: lang === "ta" ? "உள்நுழைக" : "Sign In", action: "login" }];
        } else {
            const sum = await rewardsService.getCustomerRewardsSummary(user.id);
            const lCfg = sum.configs.loyalty;
            const earnNote = lCfg.is_enabled && lCfg.earn_rate_points > 0
                ? (lang === "ta" ? `ஒவ்வொரு ₹${lCfg.earn_per_amount} ஆர்டருக்கும் ${lCfg.earn_rate_points} புள்ளிகள் (1 புள்ளி = ₹${lCfg.redemption_value_per_point}).` : `Earn ${lCfg.earn_rate_points} pts per ₹${lCfg.earn_per_amount} spent (1 pt = ₹${lCfg.redemption_value_per_point}).`)
                : (lang === "ta" ? "லாயல்டி புள்ளிகள் சம்பாதிப்பு தற்போது நிர்வாகியால் இயக்கப்படவில்லை." : "Loyalty point earning is currently inactive until configured by admin.");
            reply = lang === "ta"
                ? `உங்கள் நேரடி வெகுமதி விவரம்:\n• வாலட் இருப்பு: ₹${sum.wallet.available_balance.toFixed(2)}\n• லாயல்டி புள்ளிகள்: ${sum.loyalty.available_points} pts (மதிப்பு ₹${sum.loyalty.point_value_inr.toFixed(2)})\n• கிடைக்கும் கேஷ்பேக்: ₹${sum.cashback.available_cashback.toFixed(2)}\n• பாட்டில் டெபாசிட் வெகுமதி: ₹${sum.deposits.eligible_rewards.toFixed(2)}\n\n${earnNote}`
                : `Here is your live THULIRVA Rewards summary:\n• Wallet Balance: ₹${sum.wallet.available_balance.toFixed(2)}\n• Loyalty Points: ${sum.loyalty.available_points} pts (worth ₹${sum.loyalty.point_value_inr.toFixed(2)})\n• Available Cashback: ₹${sum.cashback.available_cashback.toFixed(2)}\n• Claimable Bottle Deposit Rewards: ₹${sum.deposits.eligible_rewards.toFixed(2)}\n\n${earnNote}`;
            quickActions = [{ label: lang === "ta" ? "என் வாலட் & வெகுமதிகள்" : "Open Wallet & Rewards", action: "rewards" }];
        }
    }
    // 4. Order status, Payment status, Cancellation & Full Order Details intent
    else if (/(order|status|track|detail|item|receipt|invoice|pickup|code|payment|paid|delivered|cancel|ஆர்டர்|நிலை|விவரம்|பணம்|ரத்து)/.test(q)) {
        if (!user || !user.id) {
            reply = lang === "ta"
                ? "உங்கள் ஆர்டர் நிலை மற்றும் முழு ஆர்டர் விவரங்களைப் பார்க்க தயவுசெய்து உள்நுழையவும்."
                : "Please sign in so I can check your live order status, ordered items, pickup code, and payment details directly from your account.";
            quickActions = [{ label: lang === "ta" ? "உள்நுழைக" : "Sign In", action: "login" }];
        } else {
            const orders = await getUserRecentOrders(user.id, user.email, message);
            if (!orders.length) {
                reply = lang === "ta"
                    ? "உங்கள் கணக்கில் இதுவரை எந்த ஆர்டரும் இல்லை. எங்கள் புதிய பால் மற்றும் பண்ணைப் பொருட்களை ஆர்டர் செய்ய Shop பக்கத்திற்குச் செல்லுங்கள்!"
                    : "You don't have any orders on your account yet. Visit our Shop to place your first farm-fresh order!";
                quickActions = [{ label: lang === "ta" ? "பொருட்களைப் பார்க்க" : "Browse Shop", action: "shop" }];
            } else {
                const detailedBlocks = orders.slice(0, 3).map(o => formatOrderDetailText(o, lang));
                const cancelHint = /(cancel|ரத்து)/.test(q)
                    ? (lang === "ta" ? "\n\nகுறிப்பு: 'Pending' அல்லது 'Confirmed' நிலையில் உள்ள ஆர்டர்களை My Orders பக்கத்தில் ரத்து செய்யலாம்." : "\n\nNote: Orders in Pending/Confirmed status can be cancelled directly from the My Orders screen.")
                    : "";
                reply = (lang === "ta" ? "உங்கள் நேரடி ஆர்டர் விவரங்கள்:\n\n" : "Your live THULIRVA order status & full details:\n\n") + detailedBlocks.join("\n\n") + cancelHint;
                quickActions = [{ label: lang === "ta" ? "என் ஆர்டர்கள்" : "Open My Orders", action: "orders" }];
            }
        }
    }
    // 5. Delivery areas, PIN code check & charges intent
    else if (/(delivery|area|pincode|pin code|charge|shipping|chennai|kanchipuram|where|location|டெலிவரி|பகுதி|கட்டணம்|இடம்)/.test(q) || /\b\d{6}\b/.test(q)) {
        const [locs, dSet] = await Promise.all([getLiveLocations(), getLiveDeliverySettings()]);
        const pinMatch = q.match(/\b(\d{6})\b/);
        const areaNames = locs.slice(0, 12).map(l => l.name || l.area).filter(Boolean);
        const chargeText = dSet && dSet.delivery_charge !== undefined
            ? `Standard delivery charge: ₹${dSet.delivery_charge} (Free above ₹${dSet.free_delivery_above || dSet.free_delivery_threshold || 500}).`
            : "Morning doorstep delivery before 7:00 AM.";

        if (pinMatch) {
            const pin = pinMatch[1];
            const matchedLoc = locs.find(l => String(l.pincode || "").trim() === pin);
            if (matchedLoc) {
                reply = lang === "ta"
                    ? `ஆம்! ${pin} (${matchedLoc.name || matchedLoc.area}) பகுதிக்கு காலை டெலிவரி உள்ளது. ${chargeText}`
                    : `Yes! Morning delivery is available for PIN code ${pin} (${matchedLoc.name || matchedLoc.area}). ${chargeText}`;
            } else {
                reply = lang === "ta"
                    ? `மன்னிக்கவும், ${pin} இன்னும் எங்கள் நேரடி சேவைப் பட்டியலில் இல்லை. செயலில் உள்ள பகுதிகள்: ${areaNames.join(", ")}. ${chargeText}`
                    : `PIN code ${pin} is not currently in our active delivery list. Active areas include: ${areaNames.join(", ")}. ${chargeText}`;
            }
        } else {
            reply = lang === "ta"
                ? `நாங்கள் சென்னை மற்றும் காஞ்சிபுரம் பகுதிகளில் தினமும் காலை 7:00 மணிக்குள் டெலிவரி செய்கிறோம்.\nசேவை பகுதிகள்: ${areaNames.length ? areaNames.join(", ") : "சென்னை & காஞ்சிபுரம்"}\n${chargeText}`
                : `We deliver fresh every morning across Chennai & Kanchipuram.\nActive areas: ${areaNames.length ? areaNames.join(", ") : "Chennai & Kanchipuram"}.\n${chargeText}`;
        }
    }
    // 6. Customer Subscriptions & Plans intent
    else if (/(subscri|plan|daily|monthly|morning|expir|pause|resume|சந்தா|திட்டம்|தினமும்)/.test(q)) {
        let userSubs = [];
        if (user && user.id) {
            userSubs = await getUserSubscriptions(user.id, user.email);
        }
        let plans = [];
        if (isDbOnline()) {
            const pRes = await pool.query("SELECT id, product_name, frequency, time_period, price FROM subscription_plans WHERE is_active = true AND COALESCE(is_archived, false) = false ORDER BY id ASC LIMIT 6").catch(() => ({ rows: [] }));
            plans = pRes.rows || [];
        }
        if (!plans.length) plans = readJsonSafe(PLANS_FILE, []);

        const parts = [];
        if (userSubs.length > 0) {
            const subLines = userSubs.slice(0, 3).map(s => {
                const nm = s.plan_name || s.product_name || "Milk Subscription";
                const exp = s.end_date ? String(s.end_date).slice(0, 10) : "Active";
                return `• ${nm} — Status: ${String(s.status || "active").toUpperCase()} | Next: ${s.next_delivery_date ? String(s.next_delivery_date).slice(0, 10) : "Morning"} | Ends: ${exp}`;
            });
            parts.push((lang === "ta" ? "உங்கள் சந்தாக்கள்:\n" : "Your Active Subscriptions:\n") + subLines.join("\n"));
        } else if (/(my sub|expir|pause|resume|என் சந்தா)/.test(q) && (!user || !user.id)) {
            parts.push(lang === "ta" ? "உங்கள் சந்தா விவரங்களைப் பார்க்க தயவுசெய்து உள்நுழையவும்." : "Please sign in to view your active subscriptions and expiry dates.");
        }

        if (Array.isArray(plans) && plans.length) {
            const planLines = plans.slice(0, 4).map(p => {
                const pTitle = p.product_name || p.name || p.title || "THULIRVA Milk Plan";
                const pFreq = p.time_period || p.frequency || "Monthly";
                return `• ${pTitle} (${pFreq}): ₹${Number(p.price || p.monthly_price || 0).toFixed(0)}`;
            }).join("\n");
            parts.push((lang === "ta" ? "கிடைக்கும் சந்தா திட்டங்கள்:\n" : "Available Subscription Plans:\n") + planLines);
        }
        reply = parts.join("\n\n") + (lang === "ta"
            ? "\n\nMy Subscriptions பக்கத்தில் சந்தாவை Pause, Resume அல்லது Cancel செய்யலாம்."
            : "\n\nYou can pause, resume, or cancel eligible subscriptions from My Subscriptions.");
        quickActions = [{ label: lang === "ta" ? "சந்தா திட்டங்கள்" : "View Subscriptions", action: "subscriptions" }];
    }
    // 7. Product price, ingredients, storage & availability lookup
    else {
        const products = await getLiveProducts();
        const matched = matchProducts(message, products, history);
        if (matched.length > 0) {
            const wantsDetails = /(storage|store|keep|ingredient|usage|use|shelf|detail|விவரம்|சேமி)/.test(q);
            const lines = matched.map(p => {
                const avail = (p.stock === undefined || Number(p.stock) > 0) ? (lang === "ta" ? "கையிருப்பில் உள்ளது" : "In Stock") : (lang === "ta" ? "கையிருப்பு இல்லை" : "Out of Stock");
                let line = `• ${p.name} (${p.unit || "unit"}): ₹${Number(p.price).toFixed(2)} — ${avail}`;
                if (wantsDetails) {
                    if (p.ingredients) line += `\n  Ingredients: ${p.ingredients}`;
                    if (p.storage_instructions) line += `\n  Storage: ${p.storage_instructions}`;
                    if (p.usage_instructions) line += `\n  Usage: ${p.usage_instructions}`;
                    if (p.shelf_life) line += `\n  Shelf life: ${p.shelf_life}`;
                }
                return line;
            });
            reply = (lang === "ta" ? "நேரடி பொருள் விவரம்:\n" : "Live THULIRVA catalog results:\n") + lines.join("\n");
            quickActions = [{ label: lang === "ta" ? "இப்போது வாங்க" : "Shop Now", action: "shop" }];
        } else if (/(hi|hello|vanakkam|வணக்கம்|help|உதவி)/.test(q)) {
            reply = lang === "ta" ? cfg.welcome_message_ta : cfg.welcome_message_en;
        } else {
            reply = lang === "ta"
                ? `மன்னிக்கவும், இதற்கான துல்லியமான தகவலைப் பெற பொருளின் பெயர், ஆர்டர் நிலை, சந்தா, டெலிவரி PIN குறியீடு, கூப்பன் அல்லது வாலட் எனக் குறிப்பிட்டு கேளுங்கள் — அல்லது "Connect to Human Support" ஐ அழுத்தவும்.`
                : `I can help with live product prices & stock, ingredients/storage, delivery PIN availability, subscriptions, order & payment status, coupons, wallet, and loyalty points. Please ask specifically or tap "Connect to Human Support".`;
            suggestEscalate = true;
        }
    }

    if (cfg.custom_knowledge && q.includes("policy")) {
        reply += `\n\n${cfg.custom_knowledge}`;
    }

    const savedSid = await saveConversationTurn({
        sessionId,
        userId: user?.id || null,
        language: lang,
        userMessage: message,
        assistantReply: reply,
        escalated: false
    });

    return {
        enabled: true,
        session_id: savedSid,
        language: lang,
        reply,
        can_escalate: suggestEscalate || true,
        quick_actions: quickActions,
        human_support: {
            phone: cfg.human_escalation_phone,
            email: cfg.human_escalation_email
        }
    };
}

async function listConversations(limit = 50) {
    if (isDbOnline()) {
        const res = await pool.query("SELECT id, session_id, user_id, language, escalated_to_human, ticket_id, created_at, updated_at, jsonb_array_length(messages) as message_count FROM ai_conversations ORDER BY updated_at DESC LIMIT $1", [limit]);
        return res.rows;
    }
    return readAiStore().conversations.slice(0, limit).map(c => ({
        id: c.id,
        session_id: c.session_id,
        user_id: c.user_id,
        language: c.language,
        escalated_to_human: c.escalated_to_human,
        ticket_id: c.ticket_id,
        message_count: (c.messages || []).length,
        created_at: c.created_at,
        updated_at: c.updated_at
    }));
}

module.exports = {
    getAiConfig,
    updateAiConfig,
    handleChat,
    saveConversationTurn,
    listConversations
};

