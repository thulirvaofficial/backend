/**
 * Centralized Scheduling Engine (Asia/Kolkata single timezone source of truth)
 * Handles BOTH:
 *  - Kari & Catch (meat_seafood) Pre-Order Scheduling + Atomic Slot Reservations
 *  - Thulirva (daily_essentials) Milk Subscription Scheduling
 */
const { pool } = require("../config/database");

const TZ = "Asia/Kolkata";

function getKolkataNowParts() {
    const now = new Date();
    const fmt = new Intl.DateTimeFormat("en-CA", {
        timeZone: TZ,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        weekday: "short",
        hour12: false
    });
    const parts = Object.fromEntries(fmt.formatToParts(now).map(p => [p.type, p.value]));
    return {
        dateIso: `${parts.year}-${parts.month}-${parts.day}`,
        hour: parseInt(parts.hour, 10) % 24,
        minute: parseInt(parts.minute, 10),
        weekday: parts.weekday // Mon, Tue, Wed, ...
    };
}

function addDaysIso(isoDate, days) {
    const [y, m, d] = String(isoDate).split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + days));
    return dt.toISOString().slice(0, 10);
}

function weekdayForIso(isoDate) {
    const [y, m, d] = String(isoDate).split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short" }).format(dt);
}

function parseTimeMinutes(hhmm) {
    const s = String(hhmm || "").trim();
    const m12 = s.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
    if (m12) {
        let h = parseInt(m12[1], 10) % 12;
        if (m12[3].toUpperCase() === "PM") h += 12;
        return h * 60 + parseInt(m12[2], 10);
    }
    const m24 = s.match(/^(\d{1,2}):(\d{2})/);
    if (m24) return parseInt(m24[1], 10) * 60 + parseInt(m24[2], 10);
    return null;
}

/* =========================================================================
   KARI & CATCH (meat_seafood) PRE-ORDER SCHEDULING
========================================================================= */
function computeKcAvailableDates(cfg, { locationCode = null, categoryType = "all" } = {}) {
    const now = getKolkataNowParts();
    if (cfg.preorders_enabled === false) {
        return {
            enabled: false,
            dates: [],
            passedCutoffToday: false,
            cutoffLabel: `${String(cfg.cutoff_time_hour ?? 21).padStart(2, "0")}:${String(cfg.cutoff_time_minute ?? 0).padStart(2, "0")}`,
            timezone: TZ,
            now_ist: `${now.dateIso} ${String(now.hour).padStart(2, "0")}:${String(now.minute).padStart(2, "0")}`
        };
    }

    const catRule = (cfg.category_schedules && categoryType && cfg.category_schedules[categoryType]) || {};
    const locRule = (cfg.location_rules && locationCode && cfg.location_rules[locationCode]) || {};

    if (locRule.enabled === false || catRule.enabled === false) {
        return {
            enabled: false,
            dates: [],
            passedCutoffToday: false,
            cutoffLabel: "",
            timezone: TZ
        };
    }

    const minDays = Number(catRule.min_advance_days ?? locRule.min_advance_days ?? cfg.min_advance_days ?? 1);
    const maxDays = Number(catRule.max_advance_days ?? locRule.max_advance_days ?? cfg.max_advance_days ?? 7);
    const cutoffHour = Number(catRule.cutoff_time_hour ?? locRule.cutoff_time_hour ?? cfg.cutoff_time_hour ?? 21);
    const cutoffMin = Number(catRule.cutoff_time_minute ?? locRule.cutoff_time_minute ?? cfg.cutoff_time_minute ?? 0);

    const blocked = new Set([
        ...(Array.isArray(cfg.blocked_dates) ? cfg.blocked_dates : []),
        ...(Array.isArray(locRule.blocked_dates) ? locRule.blocked_dates : []),
        ...(Array.isArray(catRule.blocked_dates) ? catRule.blocked_dates : [])
    ]);

    const nowMins = now.hour * 60 + now.minute;
    const passedCutoffToday = nowMins >= cutoffHour * 60 + cutoffMin;
    const sameDay = locRule.same_day_allowed ?? catRule.same_day_allowed ?? cfg.same_day_allowed === true;
    const effectiveMin = sameDay
        ? (passedCutoffToday ? Math.max(minDays, 1) : 0)
        : (passedCutoffToday ? Math.max(minDays, 2) : Math.max(minDays, 1));

    const weekendRules = cfg.weekend_rules || {};
    const dates = [];
    for (let offset = effectiveMin; offset <= maxDays; offset++) {
        const iso = addDaysIso(now.dateIso, offset);
        if (blocked.has(iso)) continue;
        const wk = weekdayForIso(iso);
        if (wk === "Sat" && weekendRules.saturday_closed === true) continue;
        if (wk === "Sun" && weekendRules.sunday_closed === true) continue;
        dates.push(iso);
    }

    return {
        enabled: true,
        dates,
        passedCutoffToday,
        cutoffLabel: `${String(cutoffHour).padStart(2, "0")}:${String(cutoffMin).padStart(2, "0")}`,
        timezone: TZ,
        now_ist: `${now.dateIso} ${String(now.hour).padStart(2, "0")}:${String(now.minute).padStart(2, "0")}`
    };
}

/**
 * Atomically reserve a KC pre-order delivery slot inside an order transaction.
 * Rejects closed, blocked, non-matching category/location, or full slots with a clear error code.
 */
async function reserveKcSlotAtomic({ client, slotId, deliveryDate, locationCode = "all", categoryType = "all" }) {
    const c = client || pool;
    const sid = parseInt(String(slotId), 10);
    if (!Number.isFinite(sid) || sid <= 0) {
        return { ok: false, code: "INVALID_SLOT", message: "A valid delivery slot must be selected." };
    }
    const isoDate = String(deliveryDate || "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) {
        return { ok: false, code: "INVALID_DATE", message: "A valid delivery date (YYYY-MM-DD) is required." };
    }

    const cfgRes = await c.query("SELECT * FROM meat_preorder_config ORDER BY id ASC LIMIT 1");
    const cfg = cfgRes.rows[0] || {};
    const avail = computeKcAvailableDates(cfg, { locationCode, categoryType });
    if (!avail.enabled) {
        return { ok: false, code: "PREORDERS_DISABLED", message: "KC pre-orders are currently paused by admin." };
    }
    if (!avail.dates.includes(isoDate)) {
        return { ok: false, code: "DATE_UNAVAILABLE", message: `Delivery date ${isoDate} is closed, past cutoff, or outside booking window.` };
    }

    const slotRes = await c.query("SELECT * FROM meat_preorder_slots WHERE id = $1 LIMIT 1", [sid]);
    const slot = slotRes.rows[0];
    if (!slot || slot.is_active === false || slot.is_closed_now === true) {
        return { ok: false, code: "SLOT_CLOSED", message: "Selected delivery slot is closed or unavailable." };
    }
    const closedDates = Array.isArray(slot.closed_dates) ? slot.closed_dates : [];
    if (closedDates.includes(isoDate)) {
        return { ok: false, code: "SLOT_DATE_CLOSED", message: `Slot "${slot.slot_label}" is closed on ${isoDate}.` };
    }
    const maxOrders = Math.max(1, Number(slot.max_orders || 40));

    // Atomic conditional upsert: prevents double booking / race conditions!
    await c.query(
        `INSERT INTO meat_slot_bookings (slot_id, delivery_date, booked_count)
         VALUES ($1, $2::date, 0)
         ON CONFLICT (slot_id, delivery_date) DO NOTHING`,
        [sid, isoDate]
    );
    const reserveRes = await c.query(
        `UPDATE meat_slot_bookings
         SET booked_count = booked_count + 1
         WHERE slot_id = $1 AND delivery_date = $2::date AND booked_count < $3
         RETURNING booked_count`,
        [sid, isoDate, maxOrders]
    );
    if (!reserveRes.rows.length) {
        return { ok: false, code: "SLOT_FULL", message: `Slot "${slot.slot_label}" on ${isoDate} is already full. Please select another slot.` };
    }

    return {
        ok: true,
        slot_id: sid,
        slot_label: slot.slot_label,
        delivery_date: isoDate,
        booked_count: Number(reserveRes.rows[0].booked_count),
        max_orders: maxOrders
    };
}

/* =========================================================================
   THULIRVA (daily_essentials) SUBSCRIPTION SCHEDULING
========================================================================= */
const DEFAULT_SUB_SCHEDULE = {
    timezone: TZ,
    allow_customer_slot_change: true,
    min_start_notice_hours: 12,
    max_advance_start_days: 30,
    delivery_days: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
    blocked_dates: [],
    location_rules: {},
    slots: [
        {
            id: "morning_early",
            slot_name: "Early Morning",
            slot_type: "morning",
            start_time: "05:30",
            end_time: "06:30",
            display_text: "Morning (5:30 AM – 6:30 AM)",
            capacity: 150,
            cutoff_time: "22:00",
            is_active: true,
            location_code: "all"
        },
        {
            id: "morning_standard",
            slot_name: "Morning Delivery",
            slot_type: "morning",
            start_time: "06:00",
            end_time: "07:30",
            display_text: "Morning (6:00 AM – 7:30 AM)",
            capacity: 200,
            cutoff_time: "22:00",
            is_active: true,
            location_code: "all"
        },
        {
            id: "evening_standard",
            slot_name: "Evening Delivery",
            slot_type: "evening",
            start_time: "17:30",
            end_time: "19:00",
            display_text: "Evening (5:30 PM – 7:00 PM)",
            capacity: 120,
            cutoff_time: "14:00",
            is_active: true,
            location_code: "all"
        }
    ]
};

async function getSubscriptionSchedule({ locationCode = null, includeInactive = false } = {}) {
    let cfg = { ...DEFAULT_SUB_SCHEDULE };
    try {
        const res = await pool.query(
            "SELECT setting_value FROM system_settings WHERE setting_key = 'thulirva_subscription_schedule' LIMIT 1"
        );
        if (res.rows[0]?.setting_value && typeof res.rows[0].setting_value === "object") {
            cfg = { ...DEFAULT_SUB_SCHEDULE, ...res.rows[0].setting_value };
        }
    } catch (_) {}

    const now = getKolkataNowParts();
    const loc = locationCode ? String(locationCode).trim().toLowerCase() : null;
    const rawSlots = Array.isArray(cfg.slots) ? cfg.slots : [];
    const filteredSlots = rawSlots.filter(s => {
        if (!includeInactive && s.is_active === false) return false;
        if (loc && s.location_code && String(s.location_code).toLowerCase() !== "all" && String(s.location_code).toLowerCase() !== loc) {
            return false;
        }
        return true;
    });

    const minStartDays = Math.ceil(Math.max(0, Number(cfg.min_start_notice_hours || 12)) / 24);
    const maxStartDays = Math.max(minStartDays + 1, Number(cfg.max_advance_start_days || 30));
    const blocked = new Set(Array.isArray(cfg.blocked_dates) ? cfg.blocked_dates : []);
    const allowedDays = new Set(Array.isArray(cfg.delivery_days) && cfg.delivery_days.length ? cfg.delivery_days : ["Mon","Tue","Wed","Thu","Fri","Sat","Sun"]);

    const availableStartDates = [];
    for (let offset = minStartDays; offset <= maxStartDays; offset++) {
        const iso = addDaysIso(now.dateIso, offset);
        if (blocked.has(iso)) continue;
        if (!allowedDays.has(weekdayForIso(iso))) continue;
        availableStartDates.push(iso);
    }

    return {
        ...cfg,
        timezone: TZ,
        now_ist: `${now.dateIso} ${String(now.hour).padStart(2, "0")}:${String(now.minute).padStart(2, "0")}`,
        available_start_dates: availableStartDates,
        slots: filteredSlots
    };
}

async function updateSubscriptionSchedule(updates = {}, adminActor = "admin") {
    const cur = await getSubscriptionSchedule({ includeInactive: true });
    const next = {
        timezone: TZ,
        allow_customer_slot_change: updates.allow_customer_slot_change !== undefined ? Boolean(updates.allow_customer_slot_change) : cur.allow_customer_slot_change,
        min_start_notice_hours: updates.min_start_notice_hours !== undefined ? Math.max(0, Number(updates.min_start_notice_hours) || 0) : cur.min_start_notice_hours,
        max_advance_start_days: updates.max_advance_start_days !== undefined ? Math.max(1, Number(updates.max_advance_start_days) || 30) : cur.max_advance_start_days,
        delivery_days: Array.isArray(updates.delivery_days) ? updates.delivery_days : cur.delivery_days,
        blocked_dates: Array.isArray(updates.blocked_dates) ? updates.blocked_dates : cur.blocked_dates,
        location_rules: updates.location_rules && typeof updates.location_rules === "object" ? updates.location_rules : (cur.location_rules || {}),
        slots: Array.isArray(updates.slots) ? updates.slots : cur.slots,
        updated_at: new Date().toISOString(),
        updated_by: adminActor
    };
    await pool.query(
        `INSERT INTO system_settings (setting_key, setting_value, description, updated_by, updated_at)
         VALUES ('thulirva_subscription_schedule', $1::jsonb, 'Centralized dynamic Thulirva milk subscription scheduling configuration', $2, CURRENT_TIMESTAMP)
         ON CONFLICT (setting_key)
         DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_by = EXCLUDED.updated_by, updated_at = CURRENT_TIMESTAMP`,
        [JSON.stringify(next), adminActor]
    );
    return next;
}

module.exports = {
    TZ,
    getKolkataNowParts,
    addDaysIso,
    weekdayForIso,
    parseTimeMinutes,
    computeKcAvailableDates,
    reserveKcSlotAtomic,
    getSubscriptionSchedule,
    updateSubscriptionSchedule
};
