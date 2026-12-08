const express = require("express");
const { pool } = require("../config/database");
const { authenticateToken, adminOnly } = require("../middleware/auth");

const router = express.Router();

let IN_MEMORY_PICKUP_SETTINGS = {
    pickup_enabled: true,
    instructions: "Collect your packed farm fresh order directly from your selected THULIRVA pickup store."
};

let IN_MEMORY_STORES = [
    {
        id: 1,
        name: "Thulirva Main Branch",
        address: "No 1, Mayana Salai, Thimmarajampettai",
        city: "Kanchipuram",
        pincode: "631601",
        phone: "+91 93606 71533",
        timings: "7:00 AM - 8:00 PM (All 7 Days)",
        instructions: "Show your Order ID at the main dairy dispatch counter.",
        status: "active"
    },
    {
        id: 2,
        name: "Thulirva Anna Nagar",
        address: "Plot 42, 2nd Avenue, Near Roundtana, Anna Nagar",
        city: "Chennai",
        pincode: "600040",
        phone: "+91 79048 80944",
        timings: "6:30 AM - 9:00 PM (All 7 Days)",
        instructions: "Collect fresh morning & evening batches from customer service desk.",
        status: "active"
    },
    {
        id: 3,
        name: "Thulirva Velachery",
        address: "No 18, Velachery Main Road, Near Vijaya Nagar Bus Stand",
        city: "Chennai",
        pincode: "600042",
        phone: "+91 79048 80944",
        timings: "6:30 AM - 9:00 PM (All 7 Days)",
        instructions: "Express collection counter available for pre-packed orders.",
        status: "active"
    }
];

const DEFAULT_SLOTS = [
    { id: 1, slot_time: "7:00 AM - 9:00 AM", capacity: 30, is_active: true },
    { id: 2, slot_time: "9:00 AM - 12:00 PM", capacity: 30, is_active: true },
    { id: 3, slot_time: "12:00 PM - 3:00 PM", capacity: 30, is_active: true },
    { id: 4, slot_time: "3:00 PM - 6:00 PM", capacity: 30, is_active: true },
    { id: 5, slot_time: "6:00 PM - 8:00 PM", capacity: 30, is_active: true }
];

/* ============================================================
   1. PICKUP SETTINGS (GLOBAL TOGGLE)
============================================================ */
router.get("/settings", async (req, res) => {
    try {
        const result = await pool.query("SELECT * FROM pickup_settings ORDER BY id ASC LIMIT 1");
        if (result.rows.length > 0) {
            return res.json({ success: true, settings: result.rows[0] });
        }
    } catch {}
    res.json({ success: true, settings: IN_MEMORY_PICKUP_SETTINGS });
});

router.post("/settings", authenticateToken, adminOnly, async (req, res) => {
    const { pickup_enabled, instructions } = req.body;
    const isEnabled = Boolean(pickup_enabled !== undefined ? pickup_enabled : true);

    try {
        await pool.query(
            `UPDATE pickup_settings 
             SET pickup_enabled = $1, instructions = COALESCE($2, instructions), updated_at = CURRENT_TIMESTAMP
             WHERE id = (SELECT id FROM pickup_settings ORDER BY id ASC LIMIT 1)`,
            [isEnabled, instructions || null]
        );
    } catch {}

    IN_MEMORY_PICKUP_SETTINGS.pickup_enabled = isEnabled;
    if (instructions) IN_MEMORY_PICKUP_SETTINGS.instructions = instructions;

    res.json({
        success: true,
        message: isEnabled ? "Store Pickup mode enabled" : "Store Pickup mode disabled",
        settings: IN_MEMORY_PICKUP_SETTINGS
    });
});

/* ============================================================
   2. STORES / LOCATIONS (CUSTOMER & ADMIN)
============================================================ */
router.get("/locations", async (req, res) => {
    try {
        const result = await pool.query("SELECT * FROM pickup_locations WHERE status = 'active' ORDER BY id ASC");
        if (result.rows.length > 0) {
            return res.json({ success: true, locations: result.rows });
        }
    } catch {}
    const active = IN_MEMORY_STORES.filter(s => s.status === 'active');
    res.json({ success: true, locations: active });
});

router.get("/stores", async (req, res) => {
    try {
        const result = await pool.query("SELECT * FROM pickup_locations ORDER BY id ASC");
        if (result.rows.length > 0) {
            return res.json({ success: true, stores: result.rows });
        }
    } catch {}
    res.json({ success: true, stores: IN_MEMORY_STORES });
});

router.post("/stores", authenticateToken, adminOnly, async (req, res) => {
    try {
        const { name, address, city, pincode, phone, timings, instructions, status } = req.body;
        if (!name || !address) {
            return res.status(400).json({ success: false, message: "Store name and address are required" });
        }

        try {
            const result = await pool.query(
                `INSERT INTO pickup_locations (name, address, city, pincode, phone, timings, instructions, status)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
                [name, address, city || 'Kanchipuram', pincode || '631601', phone || '+91 79048 80944', timings || '7:00 AM - 8:00 PM', instructions || '', status || 'active']
            );
            return res.json({ success: true, store: result.rows[0] });
        } catch {
            const newId = IN_MEMORY_STORES.length ? Math.max(...IN_MEMORY_STORES.map(s => s.id)) + 1 : 1;
            const newStore = {
                id: newId,
                name,
                address,
                city: city || 'Kanchipuram',
                pincode: pincode || '631601',
                phone: phone || '+91 79048 80944',
                timings: timings || '7:00 AM - 8:00 PM',
                instructions: instructions || '',
                status: status || 'active'
            };
            IN_MEMORY_STORES.push(newStore);
            return res.json({ success: true, store: newStore });
        }
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.put("/stores/:id", authenticateToken, adminOnly, async (req, res) => {
    const id = parseInt(req.params.id);
    const { name, address, city, pincode, phone, timings, instructions, status } = req.body;

    try {
        const result = await pool.query(
            `UPDATE pickup_locations SET
                name = COALESCE($1, name),
                address = COALESCE($2, address),
                city = COALESCE($3, city),
                pincode = COALESCE($4, pincode),
                phone = COALESCE($5, phone),
                timings = COALESCE($6, timings),
                instructions = COALESCE($7, instructions),
                status = COALESCE($8, status)
             WHERE id = $9 RETURNING *`,
            [name, address, city, pincode, phone, timings, instructions, status, id]
        );
        if (result.rows.length) return res.json({ success: true, store: result.rows[0] });
    } catch {}

    const idx = IN_MEMORY_STORES.findIndex(s => s.id === id);
    if (idx !== -1) {
        IN_MEMORY_STORES[idx] = { ...IN_MEMORY_STORES[idx], ...req.body };
        return res.json({ success: true, store: IN_MEMORY_STORES[idx] });
    }

    res.json({ success: true, message: "Store updated" });
});

router.delete("/stores/:id", authenticateToken, adminOnly, async (req, res) => {
    const id = parseInt(req.params.id);
    try {
        await pool.query("DELETE FROM pickup_locations WHERE id = $1", [id]);
    } catch {}
    IN_MEMORY_STORES = IN_MEMORY_STORES.filter(s => s.id !== id);
    res.json({ success: true, message: "Store removed" });
});

router.put("/stores/:id/toggle", authenticateToken, adminOnly, async (req, res) => {
    const id = parseInt(req.params.id);
    try {
        const current = await pool.query("SELECT status FROM pickup_locations WHERE id = $1", [id]);
        if (current.rows.length) {
            const newStatus = current.rows[0].status === 'active' ? 'inactive' : 'active';
            const updated = await pool.query(
                "UPDATE pickup_locations SET status = $1 WHERE id = $2 RETURNING *",
                [newStatus, id]
            );
            return res.json({ success: true, store: updated.rows[0] });
        }
    } catch {}

    const store = IN_MEMORY_STORES.find(s => s.id === id);
    if (store) {
        store.status = store.status === 'active' ? 'inactive' : 'active';
        return res.json({ success: true, store });
    }

    res.status(404).json({ success: false, message: "Store not found" });
});

/* ============================================================
   3. TIME SLOTS
============================================================ */
router.get("/slots", async (req, res) => {
    const locId = parseInt(req.query.location_id || 1);
    try {
        const result = await pool.query(
            "SELECT * FROM pickup_time_slots WHERE location_id = $1 AND is_active = true ORDER BY id ASC",
            [locId]
        );
        if (result.rows.length > 0) {
            return res.json({ success: true, slots: result.rows });
        }
    } catch {}
    res.json({ success: true, slots: DEFAULT_SLOTS });
});

/* ============================================================
   APARTMENT STALL – PICKUP ORDER MANAGEMENT & 4-DIGIT VERIFY
============================================================ */
const pickupVerifyAttempts = new Map();
function checkPickupVerifyRateLimit(key) {
    const now = Date.now();
    const entry = pickupVerifyAttempts.get(key) || { count: 0, resetAt: now + 60000 };
    if (now > entry.resetAt) {
        entry.count = 0;
        entry.resetAt = now + 60000;
    }
    entry.count += 1;
    pickupVerifyAttempts.set(key, entry);
    return entry.count <= 5;
}

// Staff / Admin: List eligible pickup orders (filter by location_id, status, search/last4)
router.get("/orders", authenticateToken, adminOnly, async (req, res) => {
    try {
        const { location_id, status, search } = req.query;
        const conditions = ["LOWER(COALESCE(o.order_type, '')) = 'pickup'"];
        const params = [];

        if (location_id && !isNaN(Number(location_id))) {
            params.push(Number(location_id));
            conditions.push(`o.pickup_location_id = $${params.length}`);
        }
        if (status && status !== "all") {
            params.push(String(status).toLowerCase());
            conditions.push(`LOWER(COALESCE(o.order_status, '')) = $${params.length}`);
        }
        if (search && String(search).trim()) {
            const q = String(search).trim();
            params.push(`%${q}%`);
            conditions.push(`(COALESCE(o.order_number, o.id::text) ILIKE $${params.length} OR COALESCE(o.customer_name, '') ILIKE $${params.length})`);
        }

        const sql = `
            SELECT o.*,
                   COALESCE(
                       json_agg(
                           json_build_object(
                               'id', oi.id,
                               'product_id', oi.product_id,
                               'product_name', oi.product_name,
                               'quantity', oi.quantity,
                               'price', oi.price,
                               'total', oi.total,
                               'weight', oi.weight
                           )
                       ) FILTER (WHERE oi.id IS NOT NULL), '[]'::json
                   ) AS items
            FROM orders o
            LEFT JOIN order_items oi ON oi.order_id = o.id
            WHERE ${conditions.join(" AND ")}
            GROUP BY o.id
            ORDER BY o.created_at DESC
            LIMIT 100
        `;
        const result = await pool.query(sql, params);
        return res.json({ success: true, orders: result.rows });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

// Staff / Admin: Mark pickup order Ready for Pickup
router.post("/orders/:id/ready", authenticateToken, adminOnly, async (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) return res.status(400).json({ success: false, message: "Invalid order ID" });
    try {
        const upd = await pool.query(
            `UPDATE orders SET order_status = 'ready_for_pickup', updated_at = CURRENT_TIMESTAMP
             WHERE id = $1 AND LOWER(COALESCE(order_type, '')) = 'pickup' AND LOWER(COALESCE(order_status, '')) NOT IN ('picked_up', 'cancelled')
             RETURNING *`,
            [id]
        );
        if (!upd.rows.length) {
            return res.status(404).json({ success: false, message: "Eligible pickup order not found." });
        }
        const order = upd.rows[0];
        await pool.query(
            "INSERT INTO order_status_history (order_id, status, notes, updated_by) VALUES ($1, 'ready_for_pickup', $2, $3)",
            [id, "Marked ready for apartment stall pickup", req.user?.email || "admin"]
        ).catch(() => {});

        try {
            const { sendNotification } = require("../services/notificationService");
            const code4 = String(order.order_number || order.id).slice(-4);
            sendNotification({
                customerId: order.customer_id,
                title: "Order Ready for Pickup! 📦",
                message: `Your order #${order.order_number || order.id} is ready at ${order.pickup_location_name || "Apartment Stall"}. Share code ${code4} at handover.`,
                type: "pickup_ready",
                targetId: String(order.id)
            }).catch(() => {});
        } catch (_) {}

        try { req.app.get("io")?.emit("order:updated", { order_id: id, order_status: "ready_for_pickup" }); } catch (_) {}
        try { req.app.get("io")?.emit("notification:new", { customer_id: order.customer_id, order_id: id }); } catch (_) {}
        return res.json({ success: true, order });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

// Staff / Admin: Verify 4-digit code and complete stall handover
router.post("/verify", authenticateToken, adminOnly, async (req, res) => {
    try {
        const { order_id, code, pickup_location_id } = req.body || {};
        const cleanCode = String(code || "").trim();
        if (!/^\d{4}$/.test(cleanCode)) {
            return res.status(400).json({ success: false, message: "A valid 4-digit verification code is required." });
        }

        const rateKey = `${req.ip || "local"}_${order_id || cleanCode}`;
        if (!checkPickupVerifyRateLimit(rateKey)) {
            return res.status(429).json({ success: false, message: "Too many verification attempts. Please wait 60 seconds." });
        }

        let order = null;
        if (order_id) {
            const r = await pool.query("SELECT * FROM orders WHERE id = $1 AND LOWER(COALESCE(order_type, '')) = 'pickup' LIMIT 1", [Number(order_id)]);
            order = r.rows[0] || null;
        } else {
            const params = [`%${cleanCode}`];
            let locFilter = "";
            if (pickup_location_id) {
                params.push(Number(pickup_location_id));
                locFilter = ` AND pickup_location_id = $${params.length}`;
            }
            const r = await pool.query(
                `SELECT * FROM orders
                 WHERE LOWER(COALESCE(order_type, '')) = 'pickup'
                   AND RIGHT(COALESCE(order_number, id::text), 4) LIKE $1
                   AND LOWER(COALESCE(order_status, '')) IN ('ready_for_pickup', 'confirmed', 'preparing', 'customer_arrived')
                   ${locFilter}
                 ORDER BY created_at DESC LIMIT 2`,
                params
            );
            if (r.rows.length > 1) {
                return res.status(409).json({ success: false, message: "Multiple orders match those 4 digits. Please select the exact order ID." });
            }
            order = r.rows[0] || null;
        }

        if (!order) {
            return res.status(404).json({ success: false, message: "No eligible pickup order found for this verification code." });
        }
        if (String(order.order_status || "").toLowerCase() === "picked_up") {
            return res.status(409).json({ success: false, message: "This order has already been collected (duplicate collection blocked)." });
        }
        if (pickup_location_id && Number(order.pickup_location_id) !== Number(pickup_location_id)) {
            return res.status(400).json({ success: false, message: "Order belongs to a different apartment stall." });
        }
        const expected4 = String(order.order_number || order.id).slice(-4).padStart(4, "0");
        if (expected4 !== cleanCode) {
            return res.status(400).json({ success: false, message: "Incorrect 4-digit verification code." });
        }

        const verifiedBy = req.user?.email || req.user?.name || "staff";
        const upd = await pool.query(
            `UPDATE orders SET order_status = 'picked_up', updated_at = CURRENT_TIMESTAMP
             WHERE id = $1 AND LOWER(COALESCE(order_status, '')) <> 'picked_up'
             RETURNING *`,
            [order.id]
        );
        if (!upd.rows.length) {
            return res.status(409).json({ success: false, message: "Order already collected." });
        }

        await pool.query(
            "INSERT INTO order_status_history (order_id, status, notes, updated_by) VALUES ($1, 'picked_up', $2, $3)",
            [order.id, `Verified 4-digit code (${cleanCode}) and handed over at stall`, verifiedBy]
        ).catch(() => {});

        try { req.app.get("io")?.emit("order:updated", { order_id: order.id, order_status: "picked_up" }); } catch (_) {}
        try { req.app.get("io")?.emit("notification:new", { customer_id: order.customer_id, order_id: order.id }); } catch (_) {}
        return res.json({
            success: true,
            message: `Verification successful! Order #${order.order_number || order.id} marked as Picked Up.`,
            verified_by: verifiedBy,
            order: upd.rows[0]
        });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

module.exports = router;
