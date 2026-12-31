const express = require("express");
const { pool } = require("../config/database");
const { authenticateToken, adminOnly } = require("../middleware/auth");
const { sendNotification } = require("../services/notificationService");
const emailService = require("../services/emailService");
const { emitToAdmin, emitToOrder, emitToUser, getIO } = require("../services/socketService");
const { TZ, computeKcAvailableDates } = require("../services/schedulingEngine");

const router = express.Router();

const MEAT_PREPARATION_STAGES = [
    "confirmed",
    "cleaning_cutting",
    "packed",
    "out_for_delivery",
    "delivered"
];

function computeAvailableDates(cfg, opts = {}) {
    return computeKcAvailableDates(cfg, opts);
}

/* GET /api/meat/config?date=YYYY-MM-DD&location=<code>&category=<all|meat|seafood|eggs> */
router.get("/config", async (req, res) => {
    res.set("Cache-Control", "no-store, no-cache, must-revalidate");
    try {
        const cfgRes = await pool.query("SELECT * FROM meat_preorder_config ORDER BY id ASC LIMIT 1");
        const cfg = cfgRes.rows[0] || {
            preorders_enabled: true,
            cutoff_time_hour: 21,
            cutoff_time_minute: 0,
            min_advance_days: 1,
            max_advance_days: 7,
            same_day_allowed: false,
            blocked_dates: [],
            weekend_rules: {},
            festival_schedules: [],
            category_schedules: {},
            location_rules: {},
            default_preparation_notes: "Cut & cleaned fresh before dispatch"
        };

        const locationCode = req.query.location ? String(req.query.location).trim().toLowerCase() : null;
        const categoryType = req.query.category ? String(req.query.category).trim().toLowerCase() : "all";
        const dateSchedule = computeAvailableDates(cfg, { locationCode, categoryType });
        const targetDate = req.query.date || dateSchedule.dates[0] || null;

        let slots = [];
        if (targetDate) {
            const slotsRes = await pool.query(
                `SELECT s.*, COALESCE(b.booked_count, 0) AS booked_count
                 FROM meat_preorder_slots s
                 LEFT JOIN meat_slot_bookings b ON b.slot_id = s.id AND b.delivery_date = $1::date
                 WHERE s.is_active = true
                 ORDER BY s.sort_order ASC, s.id ASC`,
                [targetDate]
            );

            slots = (slotsRes.rows || [])
                .filter(s => {
                    const cat = String(s.category_type || "all").toLowerCase();
                    if (categoryType !== "all" && cat !== "all" && cat !== categoryType) return false;
                    const loc = String(s.location_code || "all").toLowerCase();
                    if (locationCode && loc !== "all" && loc !== locationCode) return false;
                    return true;
                })
                .map(s => {
                    const closedDates = Array.isArray(s.closed_dates) ? s.closed_dates : [];
                    const isClosedToday = s.is_closed_now === true || closedDates.includes(targetDate);
                    const booked = Number(s.booked_count || 0);
                    const maxOrd = Number(s.max_orders || 40);
                    return {
                        ...s,
                        booked_count: booked,
                        remaining_capacity: isClosedToday ? 0 : Math.max(0, maxOrd - booked),
                        is_closed: isClosedToday,
                        is_full: isClosedToday || booked >= maxOrd
                    };
                });
        }

        res.json({
            success: true,
            timezone: TZ,
            preorders_enabled: dateSchedule.enabled,
            config: cfg,
            available_dates: dateSchedule.dates,
            passed_cutoff_today: dateSchedule.passedCutoffToday,
            cutoff_time_label: dateSchedule.cutoffLabel,
            now_ist: dateSchedule.now_ist,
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
            preorders_enabled,
            cutoff_time_hour,
            cutoff_time_minute,
            min_advance_days,
            max_advance_days,
            same_day_allowed,
            blocked_dates,
            weekend_rules,
            festival_schedules,
            category_schedules,
            location_rules,
            default_preparation_notes
        } = req.body || {};

        const existing = await pool.query("SELECT id FROM meat_preorder_config ORDER BY id ASC LIMIT 1");
        let row;
        if (existing.rows.length > 0) {
            const up = await pool.query(
                `UPDATE meat_preorder_config SET
                    preorders_enabled = COALESCE($1, preorders_enabled),
                    cutoff_time_hour = COALESCE($2, cutoff_time_hour),
                    cutoff_time_minute = COALESCE($3, cutoff_time_minute),
                    min_advance_days = COALESCE($4, min_advance_days),
                    max_advance_days = COALESCE($5, max_advance_days),
                    same_day_allowed = COALESCE($6, same_day_allowed),
                    blocked_dates = COALESCE($7::jsonb, blocked_dates),
                    weekend_rules = COALESCE($8::jsonb, weekend_rules),
                    festival_schedules = COALESCE($9::jsonb, festival_schedules),
                    category_schedules = COALESCE($10::jsonb, category_schedules),
                    location_rules = COALESCE($11::jsonb, location_rules),
                    default_preparation_notes = COALESCE($12, default_preparation_notes),
                    updated_at = CURRENT_TIMESTAMP
                 WHERE id = $13 RETURNING *`,
                [
                    preorders_enabled !== undefined ? Boolean(preorders_enabled) : null,
                    cutoff_time_hour,
                    cutoff_time_minute,
                    min_advance_days,
                    max_advance_days,
                    same_day_allowed,
                    blocked_dates ? JSON.stringify(blocked_dates) : null,
                    weekend_rules ? JSON.stringify(weekend_rules) : null,
                    festival_schedules ? JSON.stringify(festival_schedules) : null,
                    category_schedules ? JSON.stringify(category_schedules) : null,
                    location_rules ? JSON.stringify(location_rules) : null,
                    default_preparation_notes,
                    existing.rows[0].id
                ]
            );
            row = up.rows[0];
        } else {
            const ins = await pool.query(
                `INSERT INTO meat_preorder_config (preorders_enabled, cutoff_time_hour, cutoff_time_minute, min_advance_days, max_advance_days, same_day_allowed, blocked_dates, weekend_rules, festival_schedules, category_schedules, location_rules, default_preparation_notes)
                 VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9::jsonb,$10::jsonb,$11::jsonb,$12) RETURNING *`,
                [
                    preorders_enabled !== false,
                    cutoff_time_hour ?? 21,
                    cutoff_time_minute ?? 0,
                    min_advance_days ?? 1,
                    max_advance_days ?? 7,
                    same_day_allowed === true,
                    JSON.stringify(blocked_dates || []),
                    JSON.stringify(weekend_rules || {}),
                    JSON.stringify(festival_schedules || []),
                    JSON.stringify(category_schedules || {}),
                    JSON.stringify(location_rules || {}),
                    default_preparation_notes || "Cut & cleaned fresh before dispatch"
                ]
            );
            row = ins.rows[0];
        }
        try { getIO()?.emit("schedule:updated", { service_type: "meat_seafood" }); } catch (_) {}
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
        const { slot_label, start_time, end_time, max_orders = 40, is_active = true, sort_order = 1, category_type = "all", location_code = "all", closed_dates = [], is_closed_now = false } = req.body || {};
        if (!slot_label || !start_time || !end_time) {
            return res.status(400).json({ success: false, message: "slot_label, start_time and end_time are required." });
        }
        const result = await pool.query(
            `INSERT INTO meat_preorder_slots (slot_label, start_time, end_time, max_orders, is_active, sort_order, category_type, location_code, closed_dates, is_closed_now)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10) RETURNING *`,
            [slot_label, start_time, end_time, Number(max_orders), is_active !== false, Number(sort_order), String(category_type || "all").toLowerCase(), String(location_code || "all").toLowerCase(), JSON.stringify(closed_dates || []), Boolean(is_closed_now)]
        );
        try { getIO()?.emit("schedule:updated", { service_type: "meat_seafood" }); } catch (_) {}
        res.status(201).json({ success: true, slot: result.rows[0] });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.put("/slots/:id", authenticateToken, adminOnly, async (req, res) => {
    try {
        const id = parseInt(req.params.id, 10);
        const { slot_label, start_time, end_time, max_orders, is_active, sort_order, category_type, location_code, closed_dates, is_closed_now } = req.body || {};
        const result = await pool.query(
            `UPDATE meat_preorder_slots SET
                slot_label = COALESCE($1, slot_label),
                start_time = COALESCE($2, start_time),
                end_time = COALESCE($3, end_time),
                max_orders = COALESCE($4, max_orders),
                is_active = COALESCE($5, is_active),
                sort_order = COALESCE($6, sort_order),
                category_type = COALESCE($7, category_type),
                location_code = COALESCE($8, location_code),
                closed_dates = COALESCE($9::jsonb, closed_dates),
                is_closed_now = COALESCE($10, is_closed_now)
             WHERE id = $11 RETURNING *`,
            [
                slot_label,
                start_time,
                end_time,
                max_orders,
                is_active,
                sort_order,
                category_type !== undefined ? String(category_type).toLowerCase() : null,
                location_code !== undefined ? String(location_code).toLowerCase() : null,
                closed_dates ? JSON.stringify(closed_dates) : null,
                is_closed_now !== undefined ? Boolean(is_closed_now) : null,
                id
            ]
        );
        try { getIO()?.emit("schedule:updated", { service_type: "meat_seafood" }); } catch (_) {}
        res.json({ success: true, slot: result.rows[0] });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.delete("/slots/:id", authenticateToken, adminOnly, async (req, res) => {
    try {
        const id = parseInt(req.params.id, 10);
        await pool.query("DELETE FROM meat_preorder_slots WHERE id = $1", [id]);
        try { getIO()?.emit("schedule:updated", { service_type: "meat_seafood" }); } catch (_) {}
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

