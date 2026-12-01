const { pool } = require("../config/database");
const loyaltyService = require("./loyaltyService");
const curdPotService = require("./curdPotService");
const rewardsService = require("./rewardsService");
const supportService = require("./supportService");
const businessConfigService = require("./businessConfigService");

function makeId(prefix = "ai") {
    return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

async function getConfig() {
    const res = await pool.query("SELECT * FROM ai_assistant_config WHERE id = 'default'");
    if (res.rows.length > 0) return res.rows[0];
    return {
        id: "default",
        is_enabled: true,
        assistant_name: "Thulirva Care AI",
        welcome_message: "Vanakkam! Ask me about fresh milk volumes, vegetable weights, prices, your orders, loyalty points, or curd pot deposits.",
        system_knowledge: "",
        support_policies: "100% farm fresh guarantee. Reusable curd pot deposits are credited to your reward balance once returned and verified.",
        escalation_enabled: true,
        max_messages_per_hour: 40,
        suggested_questions: [
            "What are today's milk volumes & prices?",
            "What vegetable weights do you offer?",
            "Check my order status",
            "How do curd pot deposits work?",
            "Check my loyalty points & rewards"
        ]
    };
}

async function updateConfig(data, adminId = "admin") {
    const res = await pool.query(
        `INSERT INTO ai_assistant_config (
            id, is_enabled, assistant_name, welcome_message, system_knowledge,
            support_policies, escalation_enabled, max_messages_per_hour, suggested_questions, updated_at
        ) VALUES ('default',$1,$2,$3,$4,$5,$6,$7,$8,NOW())
        ON CONFLICT (id) DO UPDATE SET
            is_enabled = COALESCE($1, ai_assistant_config.is_enabled),
            assistant_name = COALESCE($2, ai_assistant_config.assistant_name),
            welcome_message = COALESCE($3, ai_assistant_config.welcome_message),
            system_knowledge = COALESCE($4, ai_assistant_config.system_knowledge),
            support_policies = COALESCE($5, ai_assistant_config.support_policies),
            escalation_enabled = COALESCE($6, ai_assistant_config.escalation_enabled),
            max_messages_per_hour = COALESCE($7, ai_assistant_config.max_messages_per_hour),
            suggested_questions = COALESCE($8, ai_assistant_config.suggested_questions),
            updated_at = NOW()
        RETURNING *`,
        [
            data.is_enabled ?? null,
            data.assistant_name ?? null,
            data.welcome_message ?? null,
            data.system_knowledge ?? null,
            data.support_policies ?? null,
            data.escalation_enabled ?? null,
            data.max_messages_per_hour !== undefined ? parseInt(data.max_messages_per_hour, 10) : null,
            Array.isArray(data.suggested_questions) ? JSON.stringify(data.suggested_questions) : null
        ]
    );
    await pool.query(
        `INSERT INTO admin_audit_logs (admin_id, action, entity_type, entity_id, details)
         VALUES ($1, 'update_ai_config', 'ai_assistant_config', 'default', $2)`,
        [String(adminId), JSON.stringify({ is_enabled: data.is_enabled })]
    ).catch(() => {});
    return res.rows[0];
}

async function saveMessage({ sessionId, userId = null, userName = "Guest", role, message, metadata = {}, escalatedTicketId = null }) {
    const id = makeId("aimsg");
    const res = await pool.query(
        `INSERT INTO ai_conversations (id, session_id, user_id, user_name, role, message, metadata, escalated_ticket_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [id, sessionId, userId, userName, role, message, JSON.stringify(metadata || {}), escalatedTicketId]
    );
    return res.rows[0];
}

async function getSessionHistory(sessionId, userId = null) {
    if (userId) {
        const res = await pool.query(
            `SELECT * FROM ai_conversations WHERE session_id = $1 AND (user_id IS NULL OR user_id = $2) ORDER BY created_at ASC LIMIT 100`,
            [sessionId, userId]
        );
        return res.rows;
    }
    const res = await pool.query(
        `SELECT * FROM ai_conversations WHERE session_id = $1 AND user_id IS NULL ORDER BY created_at ASC LIMIT 100`,
        [sessionId]
    );
    return res.rows;
}

async function listAdminConversations() {
    const res = await pool.query(
        `SELECT session_id,
                MAX(user_id) AS user_id,
                MAX(user_name) AS user_name,
                COUNT(*) AS message_count,
                MAX(escalated_ticket_id) AS escalated_ticket_id,
                MAX(created_at) AS last_message_at,
                (ARRAY_AGG(message ORDER BY created_at DESC))[1] AS last_message
         FROM ai_conversations
         GROUP BY session_id
         ORDER BY MAX(created_at) DESC
         LIMIT 100`
    );
    return res.rows;
}

async function buildLiveContext(user) {
    const prodRes = await pool.query(
        `SELECT p.id, p.name, p.price, p.stock, p.weight, p.status, p.is_pot_product, p.pot_deposit_amount,
                c.name AS category_name, c.category_key
         FROM products p
         LEFT JOIN categories c ON c.id = p.category_id
         WHERE p.status = 'active'
         ORDER BY p.id ASC LIMIT 100`
    );
    const varRes = await pool.query(
        `SELECT pv.*, p.name AS product_name
         FROM product_variants pv
         JOIN products p ON p.id = pv.product_id
         WHERE pv.is_active = true
         ORDER BY pv.product_id ASC, pv.price ASC`
    );
    const variantsByProd = {};
    for (const v of varRes.rows) {
        if (!variantsByProd[v.product_id]) variantsByProd[v.product_id] = [];
        variantsByProd[v.product_id].push(v);
    }
    const products = prodRes.rows.map(p => ({
        ...p,
        variants: variantsByProd[p.id] || []
    }));

    const deliveryConfig = await businessConfigService.getDeliveryConfig().catch(() => ({}));
    const areasRes = await pool.query(
        "SELECT name, city, pincode FROM serviceable_areas WHERE is_active = true ORDER BY name ASC LIMIT 30"
    ).catch(() => ({ rows: [] }));
    const rewards = await rewardsService.listRewards({ activeOnly: true }).catch(() => []);
    const loyaltyConfig = await loyaltyService.getConfig().catch(() => ({}));
    const potConfig = await curdPotService.getConfig().catch(() => ({}));

    let customerData = null;
    if (user && user.id) {
        const ordersRes = await pool.query(
            `SELECT id, order_number, order_status, payment_status, total, pot_deposit_total, created_at
             FROM orders WHERE user_id = $1 ORDER BY created_at DESC LIMIT 5`,
            [user.id]
        ).catch(() => ({ rows: [] }));
        const subsRes = await pool.query(
            `SELECT id, plan_name, status, quantity, delivery_slot, start_date
             FROM subscriptions WHERE user_id = $1 ORDER BY created_at DESC LIMIT 5`,
            [user.id]
        ).catch(() => ({ rows: [] }));
        const loyalty = await loyaltyService.getCustomerSummary(user.id).catch(() => null);
        const pots = await curdPotService.listDeposits({ userId: user.id }).catch(() => []);
        customerData = {
            orders: ordersRes.rows,
            subscriptions: subsRes.rows,
            loyalty,
            pots
        };
    }

    return { products, deliveryConfig, areas: areasRes.rows, rewards, loyaltyConfig, potConfig, customerData };
}

function generateGroundedReply(query, ctx, cfg, isAuthenticated) {
    const q = String(query || "").toLowerCase().trim();
    const lines = [];
    let offerEscalation = false;

    const isPersonalOrderQuery = /\b(my order|order status|track|where is my order|recent order|delivery status)\b/i.test(q);
    const isPersonalSubQuery = /\b(my sub|subscription|pause|resume)\b/i.test(q);
    const isPersonalLoyaltyQuery = /\b(my point|loyalty|balance|reward|redeem|store credit)\b/i.test(q);
    const isPersonalPotQuery = /\b(my pot|curd pot|pot deposit|pot return)\b/i.test(q);

    if ((isPersonalOrderQuery || isPersonalSubQuery || isPersonalLoyaltyQuery || isPersonalPotQuery) && !isAuthenticated) {
        if (isPersonalPotQuery && /how|work|deposit/i.test(q)) {
            lines.push(`**Curd Pot Deposit Policy:** Reusable curd pots carry a refundable deposit (default **₹${Number(ctx.potConfig.default_deposit_amount || 20).toFixed(0)}** per pot), shown separately at checkout. Once you return the pot and it is verified, the deposit is credited to your account as **${ctx.potConfig.return_method === "loyalty_points" ? "loyalty points" : "reward credit"}**.`);
            lines.push("Please **log in** to view your personal pot deposits and return history.");
            return { reply: lines.join("\n\n"), offerEscalation: false };
        }
        return {
            reply: "To check your personal orders, subscriptions, loyalty points, or curd pot deposits, please **log in** to your THULIRVA account first so I can securely access only your records.",
            offerEscalation: false
        };
    }

    // 1. Specific product search
    const matchedProducts = ctx.products.filter(p => q.includes(p.name.toLowerCase()));
    if (matchedProducts.length > 0) {
        for (const p of matchedProducts.slice(0, 3)) {
            const stockText = Number(p.stock) > 0 ? `In Stock (${p.stock} available)` : "Out of Stock";
            if (p.variants.length > 0) {
                const varList = p.variants.map(v => `• **${v.name}**: ₹${Number(v.price).toFixed(2)}`).join("\n");
                lines.push(`**${p.name}** (${stockText}):\n${varList}`);
            } else {
                lines.push(`**${p.name}** (${p.weight || "Standard"}): **₹${Number(p.price).toFixed(2)}** — ${stockText}`);
            }
            if (p.is_pot_product && Number(p.pot_deposit_amount) > 0) {
                lines.push(`Reusable Pot Deposit: ₹${Number(p.pot_deposit_amount).toFixed(2)} (credited back upon pot return & verification).`);
            }
        }
        return { reply: lines.join("\n\n"), offerEscalation: false };
    }

    // 2. Milk volumes & prices
    if (/\b(milk|volume|litre|liter|ml)\b/i.test(q)) {
        const milkProds = ctx.products.filter(p => /milk/i.test(p.name) || /dairy/i.test(p.category_name || ""));
        if (milkProds.length === 0) {
            return { reply: "No active dairy/milk products are currently listed in the catalogue.", offerEscalation: true };
        }
        lines.push("**Fresh Dairy & Milk Options (Live Catalogue):**");
        for (const p of milkProds.slice(0, 5)) {
            if (p.variants.length > 0) {
                const vText = p.variants.map(v => `${v.name} – ₹${Number(v.price).toFixed(0)}`).join(" | ");
                lines.push(`• **${p.name}**: ${vText}`);
            } else {
                lines.push(`• **${p.name}** (${p.weight || "Standard"}): ₹${Number(p.price).toFixed(0)}`);
            }
        }
        return { reply: lines.join("\n"), offerEscalation: false };
    }

    // 3. Vegetable weights & prices
    if (/\b(veg|vegetable|tomato|potato|onion|250\s*g|500\s*g|750\s*g|weight)\b/i.test(q)) {
        const vegProds = ctx.products.filter(p => /veg/i.test(p.category_name || "") || /veg/i.test(p.category_key || ""));
        if (vegProds.length === 0) {
            return { reply: "Vegetable pack options are **250 g, 500 g, and 750 g** with admin-configured pricing. Check the Shop page for live availability.", offerEscalation: false };
        }
        lines.push("**Fresh Vegetables (Available in 250 g, 500 g & 750 g):**");
        for (const p of vegProds.slice(0, 8)) {
            if (p.variants.length > 0) {
                const vText = p.variants.map(v => `${v.name}: ₹${Number(v.price).toFixed(0)}`).join(" • ");
                lines.push(`• **${p.name}** — ${vText}`);
            } else {
                lines.push(`• **${p.name}** (${p.weight || "Standard"}): ₹${Number(p.price).toFixed(0)}`);
            }
        }
        return { reply: lines.join("\n"), offerEscalation: false };
    }

    // 4. Personal orders
    if (isPersonalOrderQuery && ctx.customerData) {
        const orders = ctx.customerData.orders;
        if (!orders.length) {
            return { reply: "You don't have any placed orders yet. Browse our fresh milk and vegetables on the Shop page!", offerEscalation: false };
        }
        lines.push("**Your Recent Orders:**");
        for (const o of orders) {
            lines.push(`• **${o.order_number}** — Status: **${o.order_status}** | Payment: ${o.payment_status} | Total: ₹${Number(o.total).toFixed(2)}`);
        }
        return { reply: lines.join("\n"), offerEscalation: true };
    }

    // 5. Personal subscriptions
    if (isPersonalSubQuery && ctx.customerData) {
        const subs = ctx.customerData.subscriptions;
        if (!subs.length) {
            return { reply: "You have no active subscriptions yet. You can start a daily morning milk subscription from the Subscriptions page!", offerEscalation: false };
        }
        lines.push("**Your Subscriptions:**");
        for (const s of subs) {
            lines.push(`• **${s.plan_name || "Milk Subscription"}** — Status: **${s.status}** | Qty: ${s.quantity || 1} | Slot: ${s.delivery_slot || "Morning"}`);
        }
        return { reply: lines.join("\n"), offerEscalation: false };
    }

    // 6. Loyalty & Rewards
    if (isPersonalLoyaltyQuery || /\b(loyalty|reward|point)\b/i.test(q)) {
        if (ctx.customerData?.loyalty) {
            const acc = ctx.customerData.loyalty.account;
            lines.push(`**Your Loyalty Balance:**\n• Available Points: **${acc.available_points} pts**\n• Reward / Store Credit: **₹${Number(acc.store_credit_balance).toFixed(2)}**\n• Lifetime Earned: ${acc.lifetime_earned} pts | Redeemed: ${acc.lifetime_redeemed} pts`);
        } else {
            lines.push(`**THULIRVA Loyalty Program:** Earn **${ctx.loyaltyConfig.points_per_rupee || 0.1} pts per ₹1** on orders above ₹${ctx.loyaltyConfig.min_order_amount || 50}.`);
        }
        if (ctx.rewards.length > 0) {
            lines.push("**Available Rewards:**\n" + ctx.rewards.slice(0, 5).map(r => `• **${r.name}** (${r.points_required} pts)`).join("\n"));
        }
        return { reply: lines.join("\n\n"), offerEscalation: false };
    }

    // 7. Curd pot deposits
    if (isPersonalPotQuery || /\b(curd|pot|deposit)\b/i.test(q)) {
        lines.push(`**Curd Pot Deposit:** Reusable curd pots carry a refundable deposit (default ₹${Number(ctx.potConfig.default_deposit_amount || 20).toFixed(0)}/pot). After returning the pot and admin verification, the deposit is credited to your reward balance.`);
        if (ctx.customerData?.pots?.length) {
            lines.push("**Your Pot Deposits:**\n" + ctx.customerData.pots.slice(0, 5).map(p => `• **${p.pot_reference}** (${p.product_name}) — ₹${Number(p.total_deposit).toFixed(0)} — Status: **${p.status}**`).join("\n"));
        }
        return { reply: lines.join("\n\n"), offerEscalation: false };
    }

    // 8. Delivery locations & charges
    if (/\b(deliver|location|area|pincode|charge|fee|slot|timing)\b/i.test(q)) {
        const fee = Number(ctx.deliveryConfig.fixed_delivery_charge ?? 40);
        const thresh = Number(ctx.deliveryConfig.free_delivery_threshold ?? 500);
        const areaNames = ctx.areas.map(a => a.name).slice(0, 8).join(", ");
        lines.push(`**Delivery Information:**\n• Standard Delivery Fee: ${ctx.deliveryConfig.delivery_charges_enabled === false ? "**Free**" : `**₹${fee}** (Free above ₹${thresh})`}`);
        if (areaNames) lines.push(`• Serviceable Areas: ${areaNames}${ctx.areas.length > 8 ? ", and more" : ""}`);
        return { reply: lines.join("\n"), offerEscalation: false };
    }

    // 9. Support / Complaint / Refund / Human agent
    if (/\b(ticket|support|agent|human|help|complaint|refund|issue|problem|broken|damaged|missing)\b/i.test(q)) {
        return {
            reply: `${cfg.support_policies || "We're here to help with any order, delivery, or payment issue."}\n\nI can create a **Customer Support Ticket** with our conversation history so our team can assist you directly.`,
            offerEscalation: true
        };
    }

    // Default helpful summary
    const customKnowledge = cfg.system_knowledge ? `\n\n${cfg.system_knowledge}` : "";
    return {
        reply: `I can help you with **live milk volumes & prices**, **vegetable weights (250g / 500g / 750g)**, **delivery areas & charges**, **your order status**, **loyalty points & rewards**, and **curd pot deposits**.${customKnowledge}\n\nIf you need personal assistance from our support team, you can also raise a support ticket anytime.`,
        offerEscalation: true
    };
}

async function chat({ sessionId, message, user = null }) {
    const cfg = await getConfig();
    if (!cfg.is_enabled) {
        return {
            enabled: false,
            reply: "Our AI Assistant is currently offline. Please raise a Customer Support Ticket and our team will assist you right away.",
            offerEscalation: true
        };
    }

    const sid = sessionId || makeId("sess");
    const limit = Number(cfg.max_messages_per_hour || 40);
    const rateRes = await pool.query(
        `SELECT COUNT(*) FROM ai_conversations WHERE session_id = $1 AND role = 'user' AND created_at > NOW() - INTERVAL '1 hour'`,
        [sid]
    );
    if (Number(rateRes.rows[0].count || 0) >= limit) {
        return {
            enabled: true,
            sessionId: sid,
            reply: "You have reached the hourly message limit for AI chat. Please create a support ticket if you need immediate assistance.",
            offerEscalation: true
        };
    }

    await saveMessage({
        sessionId: sid,
        userId: user?.id || null,
        userName: user?.name || "Guest",
        role: "user",
        message: String(message || "").trim()
    });

    const ctx = await buildLiveContext(user);
    const { reply, offerEscalation } = generateGroundedReply(message, ctx, cfg, Boolean(user?.id));

    await saveMessage({
        sessionId: sid,
        userId: user?.id || null,
        userName: user?.name || "Guest",
        role: "assistant",
        message: reply,
        metadata: { offerEscalation }
    });

    return {
        enabled: true,
        sessionId: sid,
        reply,
        offerEscalation: cfg.escalation_enabled !== false && offerEscalation,
        assistantName: cfg.assistant_name
    };
}

async function escalateToTicket({ sessionId, user, subject, description }) {
    if (!user || !user.id) {
        throw new Error("Please log in to create a customer support ticket");
    }
    const history = sessionId ? await getSessionHistory(sessionId, user.id) : [];
    const contextText = history.length > 0
        ? "\n\n--- AI Chat Context ---\n" + history.slice(-10).map(m => `${m.role === "user" ? "Customer" : "Thulirva AI"}: ${m.message}`).join("\n")
        : "";

    const ticket = await supportService.createTicket({
        userId: user.id,
        userName: user.name || "Customer",
        userPhone: user.phone || "",
        userEmail: user.email || "",
        userType: "customer",
        category: "ai_escalation",
        subject: subject || "Customer Support Request",
        description: `${description || "Escalated from AI Assistant"}${contextText}`
    });

    if (sessionId && ticket?.ticket_number) {
        await pool.query(
            `UPDATE ai_conversations SET escalated_ticket_id = $1 WHERE session_id = $2`,
            [ticket.ticket_number, sessionId]
        ).catch(() => {});
    }

    return ticket;
}

module.exports = {
    getConfig,
    updateConfig,
    getSessionHistory,
    listAdminConversations,
    chat,
    escalateToTicket
};
