const express = require("express");
const { pool } = require("../config/database");
const { authenticateToken, adminOnly } = require("../middleware/auth");
const { sendNotification } = require("../services/notificationService");
const emailService = require("../services/emailService");
const { emitToAdmin, emitToOrder, emitToUser } = require("../services/socketService");

const router = express.Router();

const MEAT_PREPARATION_STAGES = [
    "confirmed",
    "cleaning_cutting",
    "packed",
    "out_for_delivery",
    "delivered"
];

function computeAvailableDates(cfg) {
    const now = new Date();
    const minDays = Number(cfg.min_advance_days ?? 1);
    const maxDays = Number(cfg.max_advance_days ?? 7);
    const cutoffHour = Number(cfg.cutoff_time_hour ?? 21);
    const cutoffMin = Number(cfg.cutoff_time_minute ?? 0);
    const blocked = new Set(Array.isArray(cfg.blocked_dates) ? cfg.blocked_dates : []);

    // Check if today's cutoff for tomorrow has already passed
    const passedCutoffToday =
        now.getHours() > cutoffHour ||
        (now.getHours() === cutoffHour && now.getMinutes() >= cutoffMin);

    const effectiveMinDays = cfg.same_day_allowed
        ? 0
        : (passedCutoffToday ? Math.max(minDays, 2) : Math.max(minDays, 1));

    const dates = [];
    for (let offset = effectiveMinDays; offset <= maxDays; offset++) {
        const d = new Date(now);
        d.setDate(now.getDate() + offset);
        const iso = d.toISOString().slice(0, 10);
        if (!blocked.has(iso)) {
            dates.push(iso);
        }
    }
    return { dates, passedCutoffToday, cutoffLabel: `${String(cutoffHour).padStart(2, "0")}:${String(cutoffMin).padStart(2, "0")}` };
}

/* GET /api/meat/config?date=YYYY-MM-DD */
router.get("/config", async (req, res) => {
    try {
        const cfgRes = await pool.query("SELECT * FROM meat_preorder_config ORDER BY id ASC LIMIT 1");
        const cfg = cfgRes.rows[0] || {
            cutoff_time_hour: 21,
            cutoff_time_minute: 0,
            min_advance_days: 1,
            max_advance_days: 7,
            same_day_allowed: false,
            blocked_dates: [],
            default_preparation_notes: "Cut & cleaned fresh before dispatch"
        };

        const dateSchedule = computeAvailableDates(cfg);
        const targetDate = req.query.date || dateSchedule.dates[0] || null;

        const slotsRes = await pool.query(
            `SELECT s.*, COALESCE(b.booked_count, 0) AS booked_count
             FROM meat_preorder_slots s
             LEFT JOIN meat_slot_bookings b ON b.slot_id = s.id AND b.delivery_date = $1::date
             WHERE s.is_active = true
             ORDER BY s.sort_order ASC, s.id ASC`,
            [targetDate]
        );

        const slots = (slotsRes.rows || []).map(s => ({
            ...s,
            booked_count: Number(s.booked_count || 0),
            remaining_capacity: Math.max(0, Number(s.max_orders || 40) - Number(s.booked_count || 0)),
            is_full: Number(s.booked_count || 0) >= Number(s.max_orders || 40)
        }));

        res.json({
            success: true,
            config: cfg,
            available_dates: dateSchedule.dates,
            passed_cutoff_today: dateSchedule.passedCutoffToday,
            cutoff_time_label: dateSchedule.cutoffLabel,
            selected_date: targetDate,
            slots
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

/* ADMIN: PUT /api/meat/config */
router.put("/config", authenticateToken, adminOnly, async (req, res) => {
    try {
        const {
            cutoff_time_hour,
            cutoff_time_minute,
            min_advance_days,
            max_advance_days,
            same_day_allowed,
            blocked_dates,
            default_preparation_notes
        } = req.body;

        const existing = await pool.query("SELECT id FROM meat_preorder_config ORDER BY id ASC LIMIT 1");
        let row;
        if (existing.rows.length > 0) {
            const up = await pool.query(
                `UPDATE meat_preorder_config SET
                    cutoff_time_hour = COALESCE($1, cutoff_time_hour),
                    cutoff_time_minute = COALESCE($2, cutoff_time_minute),
                    min_advance_days = COALESCE($3, min_advance_days),
                    max_advance_days = COALESCE($4, max_advance_days),
                    same_day_allowed = COALESCE($5, same_day_allowed),
                    blocked_dates = COALESCE($6::jsonb, blocked_dates),
                    default_preparation_notes = COALESCE($7, default_preparation_notes),
                    updated_at = CURRENT_TIMESTAMP
                 WHERE id = $8 RETURNING *`,
                [
                    cutoff_time_hour,
                    cutoff_time_minute,
                    min_advance_days,
                    max_advance_days,
                    same_day_allowed,
                    blocked_dates ? JSON.stringify(blocked_dates) : null,
                    default_preparation_notes,
                    existing.rows[0].id
                ]
            );
            row = up.rows[0];
        } else {
            const ins = await pool.query(
                `INSERT INTO meat_preorder_config (cutoff_time_hour, cutoff_time_minute, min_advance_days, max_advance_days, same_day_allowed, blocked_dates, default_preparation_notes)
                 VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7) RETURNING *`,
                [
                    cutoff_time_hour ?? 21,
                    cutoff_time_minute ?? 0,
                    min_advance_days ?? 1,
                    max_advance_days ?? 7,
                    same_day_allowed === true,
                    JSON.stringify(blocked_dates || []),
                    default_preparation_notes || "Cut & cleaned fresh before dispatch"
                ]
            );
            row = ins.rows[0];
        }
        res.json({ success: true, config: row });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

/* ADMIN: GET ALL SLOTS */
router.get("/slots", authenticateToken, adminOnly, async (req, res) => {
    try {
        const result = await pool.query("SELECT * FROM meat_preorder_slots ORDER BY sort_order ASC, id ASC");
        res.json({ success: true, slots: result.rows || [] });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

/* ADMIN: CREATE / UPDATE / DELETE SLOTS */
router.post("/slots", authenticateToken, adminOnly, async (req, res) => {
    try {
        const { slot_label, start_time, end_time, max_orders = 40, is_active = true, sort_order = 1 } = req.body;
        if (!slot_label || !start_time || !end_time) {
            return res.status(400).json({ success: false, message: "slot_label, start_time and end_time are required." });
        }
        const result = await pool.query(
            `INSERT INTO meat_preorder_slots (slot_label, start_time, end_time, max_orders, is_active, sort_order)
             VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
            [slot_label, start_time, end_time, Number(max_orders), is_active !== false, Number(sort_order)]
        );
        res.status(201).json({ success: true, slot: result.rows[0] });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.put("/slots/:id", authenticateToken, adminOnly, async (req, res) => {
    try {
        const id = parseInt(req.params.id, 10);
        const { slot_label, start_time, end_time, max_orders, is_active, sort_order } = req.body;
        const result = await pool.query(
            `UPDATE meat_preorder_slots SET
                slot_label = COALESCE($1, slot_label),
                start_time = COALESCE($2, start_time),
                end_time = COALESCE($3, end_time),
                max_orders = COALESCE($4, max_orders),
                is_active = COALESCE($5, is_active),
                sort_order = COALESCE($6, sort_order)
             WHERE id = $7 RETURNING *`,
            [slot_label, start_time, end_time, max_orders, is_active, sort_order, id]
        );
        res.json({ success: true, slot: result.rows[0] });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.delete("/slots/:id", authenticateToken, adminOnly, async (req, res) => {
    try {
        const id = parseInt(req.params.id, 10);
        await pool.query("DELETE FROM meat_preorder_slots WHERE id = $1", [id]);
        res.json({ success: true, message: "Slot deleted" });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

/* ADMIN: PRE-ORDER CALENDAR SUMMARY */
router.get("/calendar", authenticateToken, adminOnly, async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT scheduled_delivery_date::text AS delivery_date,
                    scheduled_slot_id,
                    scheduled_slot_label,
                    COUNT(*)::int AS total_orders,
                    COALESCE(SUM(total), 0)::numeric(10,2) AS total_amount,
                    COUNT(*) FILTER (WHERE LOWER(COALESCE(preparation_status, 'confirmed')) = 'confirmed')::int AS pending_prep,
                    COUNT(*) FILTER (WHERE LOWER(COALESCE(preparation_status, '')) = 'cleaning_cutting')::int AS cleaning_cutting,
                    COUNT(*) FILTER (WHERE LOWER(COALESCE(preparation_status, '')) = 'packed')::int AS packed,
                    COUNT(*) FILTER (WHERE LOWER(COALESCE(order_status, '')) = 'delivered')::int AS delivered
             FROM orders
             WHERE service_type = 'meat_seafood' AND scheduled_delivery_date IS NOT NULL
             GROUP BY scheduled_delivery_date, scheduled_slot_id, scheduled_slot_label
             ORDER BY scheduled_delivery_date ASC, scheduled_slot_id ASC`
        );
        res.json({ success: true, calendar: result.rows || [] });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

/* ADMIN: UPDATE MEAT PREPARATION STATE */
router.post("/orders/:id/preparation", authenticateToken, adminOnly, async (req, res) => {
    try {
        const id = req.params.id;
        const { preparation_status, notes } = req.body;
        if (!MEAT_PREPARATION_STAGES.includes(preparation_status)) {
            return res.status(400).json({
                success: false,
                message: `Invalid preparation_status. Allowed: ${MEAT_PREPARATION_STAGES.join(", ")}`
            });
        }

        const mappedOrderStatus =
            preparation_status === "cleaning_cutting" ? "preparing" :
            preparation_status === "packed" ? "packed" :
            preparation_status === "out_for_delivery" ? "out_for_delivery" :
            preparation_status === "delivered" ? "delivered" : "confirmed";

        const up = await pool.query(
            `UPDATE orders SET preparation_status = $1, order_status = $2, updated_at = CURRENT_TIMESTAMP
             WHERE (id::text = $3::text OR order_number = $3) AND COALESCE(service_type, 'daily_essentials') = 'meat_seafood' RETURNING *`,
            [preparation_status, mappedOrderStatus, String(id)]
        );
        if (up.rows.length === 0) {
            return res.status(404).json({ success: false, message: "Order not found" });
        }

        const order = up.rows[0];
        await pool.query(
            "INSERT INTO order_status_history (order_id, status, comment) VALUES ($1, $2, $3)",
            [order.id, mappedOrderStatus, notes || `Meat preparation updated to ${preparation_status}`]
        ).catch(() => {});

        const eventMap = {
            confirmed: "preorder_confirmed",
            cleaning_cutting: "order_preparing",
            packed: "packed_ready",
            out_for_delivery: "out_for_delivery",
            delivered: "delivered"
        };
        const eventType = eventMap[preparation_status] || "order_preparing";

        // Email + Push + WebSocket
        if (order.customer_email) {
            emailService.sendOrderLifecycleEmail({
                eventType,
                order,
                serviceType: "meat_seafood",
                extra: { notes }
            }).catch(() => {});
        }
        sendNotification({
            userId: order.user_id,
            title: `Meat & Seafood Order ${order.order_number || order.id}`,
            message: `Preparation update: ${preparation_status.replace(/_/g, " ").toUpperCase()}`,
            type: "order_status",
            targetId: String(order.id),
            serviceType: "meat_seafood"
        }).catch(() => {});

        try {
            emitToAdmin("order:updated", order);
            emitToOrder(order.id, "order:updated", order);
            if (order.user_id) emitToUser(order.user_id, "order:updated", order);
        } catch (_) {}

        res.json({ success: true, order });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

module.exports = { router, computeAvailableDates };

