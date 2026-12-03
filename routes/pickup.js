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
   4. MARKET FRESH CATEGORY ON/OFF & PREPAID PICKUP MANAGEMENT
   ============================================================ */
const fs = require("fs");
const path = require("path");
const CATEGORIES_FILE = path.resolve(__dirname, "..", "data", "categories.json");
const ORDERS_FILE = path.resolve(__dirname, "..", "data", "orders.json");

router.get("/market-fresh/status", async (req, res) => {
    try {
        try {
            const dbRes = await pool.query("SELECT * FROM categories WHERE LOWER(name) = 'market fresh' OR LOWER(slug) = 'market-fresh' LIMIT 1");
            if (dbRes.rows[0]) {
                return res.json({ success: true, is_active: dbRes.rows[0].is_active !== false, category: dbRes.rows[0] });
            }
        } catch (_) {}
        if (fs.existsSync(CATEGORIES_FILE)) {
            const cats = JSON.parse(fs.readFileSync(CATEGORIES_FILE, "utf-8"));
            const mf = cats.find(c => String(c.name || "").toLowerCase() === "market fresh" || c.slug === "market-fresh");
            if (mf) return res.json({ success: true, is_active: mf.is_active !== false, category: mf });
        }
        return res.json({ success: true, is_active: false, category: null });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

router.put("/market-fresh/toggle", authenticateToken, adminOnly, async (req, res) => {
    try {
        const nextActive = req.body && req.body.is_active !== undefined ? Boolean(req.body.is_active) : true;
        try {
            await pool.query("UPDATE categories SET is_active = $1, updated_at = CURRENT_TIMESTAMP WHERE LOWER(name) = 'market fresh' OR LOWER(slug) = 'market-fresh'", [nextActive]);
        } catch (_) {}

        let updatedCat = null;
        if (fs.existsSync(CATEGORIES_FILE)) {
            const cats = JSON.parse(fs.readFileSync(CATEGORIES_FILE, "utf-8"));
            const mf = cats.find(c => String(c.name || "").toLowerCase() === "market fresh" || c.slug === "market-fresh");
            if (mf) {
                mf.is_active = nextActive;
                mf.updated_at = new Date().toISOString();
                updatedCat = mf;
                fs.writeFileSync(CATEGORIES_FILE, JSON.stringify(cats, null, 2), "utf-8");
            }
        }
        try {
            const io = req.app.get("io");
            if (io) io.emit("category:updated", { category: "Market Fresh", is_active: nextActive });
        } catch (_) {}

        return res.json({ success: true, is_active: nextActive, category: updatedCat, message: `Market Fresh ${nextActive ? "enabled" : "disabled"}` });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

async function loadAllPickupOrders() {
    let orders = [];
    try {
        const dbRes = await pool.query("SELECT * FROM orders WHERE delivery_type = 'pickup' OR is_pickup = true OR is_prepaid_pickup = true ORDER BY created_at DESC LIMIT 300");
        if (dbRes.rows && dbRes.rows.length) orders = dbRes.rows;
    } catch (_) {}
    if (!orders.length && fs.existsSync(ORDERS_FILE)) {
        try {
            const raw = JSON.parse(fs.readFileSync(ORDERS_FILE, "utf-8"));
            orders = raw.filter(o => o.delivery_type === "pickup" || o.is_pickup || o.is_prepaid_pickup);
        } catch (_) {}
    }
    return orders;
}

router.get("/orders", authenticateToken, adminOnly, async (req, res) => {
    try {
        let list = await loadAllPickupOrders();
        const { status, date, customer, pickup_id } = req.query;
        if (status && status !== "all") {
            const s = String(status).toLowerCase();
            if (s === "pending_pickup") {
                list = list.filter(o => !["collected", "cancelled", "expired"].includes(String(o.order_status || "").toLowerCase()));
            } else {
                list = list.filter(o => String(o.order_status || "").toLowerCase() === s);
            }
        }
        if (date) {
            list = list.filter(o => String(o.created_at || "").slice(0, 10) === String(date));
        }
        if (customer) {
            const q = String(customer).toLowerCase();
            list = list.filter(o => `${o.customer_name || ""} ${o.customer_phone || ""} ${o.customer_email || ""}`.toLowerCase().includes(q));
        }
        if (pickup_id) {
            const pq = String(pickup_id).toLowerCase().trim();
            list = list.filter(o => String(o.pickup_id || "").toLowerCase().includes(pq) || String(o.order_number || "").toLowerCase().includes(pq));
        }
        return res.json({ success: true, orders: list });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

router.get("/verify/:pickupId", authenticateToken, adminOnly, async (req, res) => {
    try {
        const key = String(req.params.pickupId || "").trim().toLowerCase();
        const list = await loadAllPickupOrders();
        const ord = list.find(o => String(o.pickup_id || "").toLowerCase() === key || String(o.order_number || "").toLowerCase() === key || String(o.id) === key);
        if (!ord) {
            return res.status(404).json({ success: false, message: "Pickup ID not found." });
        }
        const paid = String(ord.payment_status || "").toLowerCase() === "verified";
        const collected = String(ord.order_status || "").toLowerCase() === "collected";
        const cancelled = ["cancelled", "expired"].includes(String(ord.order_status || "").toLowerCase());
        return res.json({
            success: true,
            order: ord,
            can_collect: paid && !collected && !cancelled,
            checks: { paid, collected, cancelled }
        });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/collect", authenticateToken, adminOnly, async (req, res) => {
    const { pickup_id, order_id, staff_name } = req.body || {};
    const key = String(pickup_id || order_id || "").trim();
    if (!key) {
        return res.status(400).json({ success: false, message: "pickup_id or order_id is required" });
    }
    const staffId = String(req.user?.id || "admin");
    const collectedBy = staff_name || req.user?.email || "THULIRVA Staff";

    const list = await loadAllPickupOrders();
    const ord = list.find(o => String(o.pickup_id || "").toLowerCase() === key.toLowerCase() || String(o.order_number || "").toLowerCase() === key.toLowerCase() || String(o.id) === key);
    if (!ord) {
        return res.status(404).json({ success: false, message: "Pickup order not found." });
    }
    if (String(ord.order_status || "").toLowerCase() === "collected") {
        return res.status(409).json({ success: false, message: "Duplicate collection rejected: already collected." });
    }
    if (["cancelled", "expired"].includes(String(ord.order_status || "").toLowerCase())) {
        return res.status(400).json({ success: false, message: `Cannot collect order with status '${ord.order_status}'.` });
    }
    if (String(ord.payment_status || "").toLowerCase() !== "verified") {
        return res.status(400).json({ success: false, message: "Unpaid order cannot be collected." });
    }

    try {
        await pool.query(
            "UPDATE orders SET order_status='collected', pickup_collected_at=CURRENT_TIMESTAMP, pickup_collected_by=$1, pickup_collected_staff_id=$2, updated_at=CURRENT_TIMESTAMP WHERE id=$3",
            [collectedBy, staffId, ord.id]
        );
    } catch (_) {}

    if (fs.existsSync(ORDERS_FILE)) {
        try {
            const all = JSON.parse(fs.readFileSync(ORDERS_FILE, "utf-8"));
            const target = all.find(o => String(o.id) === String(ord.id));
            if (target) {
                target.order_status = "collected";
                target.pickup_collected_at = new Date().toISOString();
                target.pickup_collected_by = collectedBy;
                target.pickup_collected_staff_id = staffId;
                fs.writeFileSync(ORDERS_FILE, JSON.stringify(all, null, 2), "utf-8");
            }
        } catch (_) {}
    }

    ord.order_status = "collected";
    ord.pickup_collected_at = new Date().toISOString();
    ord.pickup_collected_by = collectedBy;
    ord.pickup_collected_staff_id = staffId;

    return res.json({ success: true, message: "Order marked as Collected!", order: ord });
});

module.exports = router;
