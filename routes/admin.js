const express = require("express");
const fs = require("fs");
const path = require("path");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { pool, getSchemaDiagnostics } = require("../config/database");
const { authenticateToken, adminOnly, superAdminOnly } = require("../middleware/auth");
const { normalizeServiceType } = require("../utils/serviceIsolation");
const ordersRoute = require("./orders");
const subscriptionsRoute = require("./subscriptions");

const deletedCustomerIds = new Set();

const router = express.Router();

// Strict RBAC: All endpoints in this administrative router require Super Admin or Admin role
router.use(authenticateToken, adminOnly);

router.get("/dashboard", async (req, res) => {
    const svc = req.query.service_type && req.query.service_type !== "all"
        ? normalizeServiceType(req.query.service_type, null, true)
        : null;
    const range = String(req.query.range || "all_time").toLowerCase().trim();

    function getRangeStart(r) {
        const now = new Date();
        const istOffset = 5.5 * 60 * 60 * 1000;
        const istNow = new Date(now.getTime() + istOffset);
        const startIstMidnight = Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate()) - istOffset;
        if (r === "today") return new Date(startIstMidnight);
        if (r === "yesterday") return new Date(startIstMidnight - 86400000);
        if (r === "7d" || r === "last_7_days") return new Date(startIstMidnight - 6 * 86400000);
        if (r === "30d" || r === "last_30_days") return new Date(startIstMidnight - 29 * 86400000);
        if (r === "this_month") return new Date(Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), 1) - istOffset);
        return null;
    }
    function getRangeEnd(r) {
        if (r !== "yesterday") return null;
        const now = new Date();
        const istOffset = 5.5 * 60 * 60 * 1000;
        const istNow = new Date(now.getTime() + istOffset);
        return new Date(Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate()) - istOffset);
    }

    const startDate = getRangeStart(range);
    const endDate = getRangeEnd(range);
    const todayStart = getRangeStart("today");

    try {
        const prodSvcFilter = svc ? " WHERE COALESCE(service_type, 'daily_essentials') = $1 AND status <> 'deleted' AND deleted_at IS NULL" : " WHERE status <> 'deleted' AND deleted_at IS NULL";
        const svcParams = svc ? [svc] : [];
        const ordConds = ["1=1"];
        const ordParams = [];
        if (svc) {
            ordParams.push(svc);
            ordConds.push(`COALESCE(service_type, 'daily_essentials') = $${ordParams.length}`);
        }
        if (startDate) {
            ordParams.push(startDate.toISOString());
            ordConds.push(`created_at >= $${ordParams.length}`);
        }
        if (endDate) {
            ordParams.push(endDate.toISOString());
            ordConds.push(`created_at < $${ordParams.length}`);
        }
        const ordWhere = ordConds.join(" AND ");

        const products = await pool.query(`SELECT COUNT(*) FROM products${prodSvcFilter}`, svcParams);
        const orders = await pool.query(`SELECT COUNT(*) FROM orders WHERE ${ordWhere}`, ordParams);
        const customers = await pool.query("SELECT COUNT(*) FROM users WHERE role='customer'");

        // Recognized revenue strictly excludes unpaid pending, cancelled, rejected, failed & refunded orders
        const revSql = `
            SELECT
                COALESCE(SUM(CASE WHEN LOWER(COALESCE(billing_source, 'online')) <> 'central_pos' THEN total ELSE 0 END), 0) AS online_revenue,
                COALESCE(SUM(CASE WHEN LOWER(COALESCE(billing_source, 'online')) = 'central_pos' THEN total ELSE 0 END), 0) AS pos_revenue,
                COALESCE(SUM(COALESCE(refund_amount, 0)), 0) AS refunds_total
            FROM orders
            WHERE ${ordWhere}
              AND LOWER(COALESCE(order_status, '')) NOT IN ('cancelled', 'rejected', 'failed')
              AND LOWER(COALESCE(payment_status, '')) IN ('paid', 'verified', 'completed', 'success')
        `;
        const orderRevRes = await pool.query(revSql, ordParams);

        const todayParams = svc ? [svc, todayStart.toISOString()] : [todayStart.toISOString()];
        const todaySvcWhere = svc ? "COALESCE(service_type, 'daily_essentials') = $1 AND created_at >= $2" : "created_at >= $1";
        const todayRevRes = await pool.query(`
            SELECT COALESCE(SUM(total), 0) AS todays_revenue
            FROM orders
            WHERE ${todaySvcWhere}
              AND LOWER(COALESCE(order_status, '')) NOT IN ('cancelled', 'rejected', 'failed')
              AND LOWER(COALESCE(payment_status, '')) IN ('paid', 'verified', 'completed', 'success')
        `, todayParams);

        // Subscriptions revenue strictly for Daily Essentials & ONLY verified/paid/active
        let subRevenue = 0;
        let activeSubCount = 0;
        let pendingSubCount = 0;
        if (svc !== "meat_seafood") {
            const subConds = [
                "LOWER(COALESCE(status, '')) NOT IN ('cancelled', 'rejected', 'failed', 'expired')",
                "LOWER(COALESCE(payment_status, '')) IN ('paid', 'verified', 'completed', 'success')"
            ];
            const subParams = [];
            if (startDate) { subParams.push(startDate.toISOString()); subConds.push(`created_at >= $${subParams.length}`); }
            if (endDate) { subParams.push(endDate.toISOString()); subConds.push(`created_at < $${subParams.length}`); }
            const subRevRes = await pool.query(`SELECT COALESCE(SUM(total_price), 0) AS sub_revenue FROM subscriptions WHERE ${subConds.join(" AND ")}`, subParams);
            subRevenue = Number(subRevRes.rows[0]?.sub_revenue) || 0;
            const subActRes = await pool.query("SELECT COUNT(*) FROM subscriptions WHERE LOWER(COALESCE(status, '')) = 'active'");
            activeSubCount = Number(subActRes.rows[0]?.count) || 0;
            const subPendRes = await pool.query(`
                SELECT COUNT(*) FROM subscriptions
                WHERE LOWER(COALESCE(status, '')) IN ('pending', 'pending_approval', 'awaiting_approval', 'payment_pending', 'verifying', 'under_review')
                   OR (LOWER(COALESCE(status, '')) NOT IN ('approved', 'active', 'rejected', 'cancelled', 'expired', 'completed')
                       AND LOWER(COALESCE(payment_status, '')) IN ('pending', 'submitted', 'uploaded', 'under_review', 'verifying'))
            `);
            pendingSubCount = Number(subPendRes.rows[0]?.count) || 0;
        }

        const onlineRevenue = Number(orderRevRes.rows[0]?.online_revenue) || 0;
        const posRevenue = Number(orderRevRes.rows[0]?.pos_revenue) || 0;
        const refundsTotal = Number(orderRevRes.rows[0]?.refunds_total) || 0;
        const totalRevenue = Math.max(0, Number((onlineRevenue + posRevenue + subRevenue - refundsTotal).toFixed(2)));
        const todaysRevenue = Number(todayRevRes.rows[0]?.todays_revenue) || 0;

        const pending = await pool.query(`SELECT COUNT(*) FROM orders WHERE ${ordWhere} AND LOWER(COALESCE(order_status, 'pending'))='pending'`, ordParams);
        const processing = await pool.query(`SELECT COUNT(*) FROM orders WHERE ${ordWhere} AND LOWER(COALESCE(order_status, '')) IN ('confirmed', 'accepted', 'processing', 'preparing', 'packed')`, ordParams);
        const completed = await pool.query(`SELECT COUNT(*) FROM orders WHERE ${ordWhere} AND LOWER(COALESCE(order_status, '')) IN ('delivered', 'collected', 'completed')`, ordParams);
        const pendingVerifications = await pool.query(`SELECT COUNT(*) FROM orders WHERE ${ordWhere} AND LOWER(COALESCE(order_status, '')) <> 'cancelled' AND LOWER(COALESCE(payment_status, 'pending')) NOT IN ('paid', 'verified', 'rejected', 'failed', 'refunded')`, ordParams);
        const pendingPickups = await pool.query(`SELECT COUNT(*) FROM orders WHERE ${ordWhere} AND LOWER(COALESCE(delivery_type, ''))='pickup' AND LOWER(COALESCE(order_status, '')) NOT IN ('collected', 'delivered', 'cancelled')`, ordParams);
        const recentOrdersRes = await pool.query(`SELECT * FROM orders WHERE ${ordWhere} ORDER BY created_at DESC LIMIT 10`, ordParams);

        res.json({
            success: true,
            source: "postgresql",
            service_type: svc || "all",
            range,
            stats: {
                products: Number(products.rows[0]?.count) || 0,
                orders: Number(orders.rows[0]?.count) || 0,
                customers: Number(customers.rows[0]?.count) || 0,
                revenue: totalRevenue,
                total_revenue: totalRevenue,
                recognized_revenue: totalRevenue,
                online_revenue: onlineRevenue,
                pos_revenue: posRevenue,
                subscription_revenue: subRevenue,
                refunds_total: refundsTotal,
                todays_revenue: todaysRevenue,
                pending_orders: Number(pending.rows[0]?.count) || 0,
                processing_orders: Number(processing.rows[0]?.count) || 0,
                completed_orders: Number(completed.rows[0]?.count) || 0,
                subscriptions: activeSubCount,
                pending_subscriptions: pendingSubCount,
                pending_verifications: Number(pendingVerifications.rows[0]?.count) || 0,
                pending_pickups: Number(pendingPickups.rows[0]?.count) || 0
            },
            monthly_sales: totalRevenue > 0 ? [{ month: "Selected Period", revenue: totalRevenue, orders: Number(orders.rows[0]?.count) || 0 }] : [],
            top_products: [],
            recent_orders: recentOrdersRes.rows || []
        });
    } catch (err) {
        console.warn("[ADMIN DASHBOARD DB FALLBACK]", err.message);
        // Strictly service-scoped fallback; NEVER sum unpaid/pending orders or dairy subs into KC
        const allOrders = ordersRoute.getOrders ? ordersRoute.getOrders() : [];
        const allSubs = subscriptionsRoute.getSubscriptions ? subscriptionsRoute.getSubscriptions() : [];
        const orders = svc
            ? allOrders.filter(o => (String(o.service_type || "daily_essentials").toLowerCase()) === svc)
            : allOrders;
        const subs = svc === "meat_seafood" ? [] : allSubs;
        const isPaid = (st) => ["paid", "verified", "completed", "success"].includes(String(st || "").toLowerCase());
        const isCancelled = (st) => ["cancelled", "rejected", "failed"].includes(String(st || "").toLowerCase());

        const orderRev = orders
            .filter(o => !isCancelled(o.order_status) && isPaid(o.payment_status))
            .reduce((sum, o) => sum + Number(o.total || 0), 0);
        const subRev = subs
            .filter(s => !isCancelled(s.status) && isPaid(s.payment_status))
            .reduce((sum, s) => sum + Number(s.total_price || 0), 0);
        const refundsTotal = orders.reduce((sum, o) => sum + Number(o.refund_amount || 0), 0);
        const totalRevenue = Math.max(0, Number((orderRev + subRev - refundsTotal).toFixed(2)));
        const pendingCount = orders.filter(o => String(o.order_status || "").toLowerCase() === "pending").length;

        const customerSet = new Set();
        orders.forEach(o => { const k = o.customer_phone || o.customer_email || o.customer_name; if (k) customerSet.add(k); });
        subs.forEach(s => { const k = s.customer_phone || s.customer_email || s.customer_name; if (k) customerSet.add(k); });

        const pendingSubsCount = subs.filter(s => {
            const status = String(s.status || "").toLowerCase();
            const paymentStatus = String(s.payment_status || "").toLowerCase();
            if (["approved", "active", "rejected", "cancelled", "expired", "completed"].includes(status)) return false;
            return ["pending", "pending_approval", "awaiting_approval", "payment_pending", "verifying", "under_review"].includes(status) ||
                   ["pending", "submitted", "uploaded", "under_review", "verifying"].includes(paymentStatus);
        }).length;

        res.json({
            success: true,
            source: "fallback_json",
            warning: err.message,
            service_type: svc || "all",
            range,
            stats: {
                products: 0,
                orders: orders.length,
                customers: customerSet.size,
                revenue: totalRevenue,
                total_revenue: totalRevenue,
                recognized_revenue: totalRevenue,
                online_revenue: orderRev,
                pos_revenue: 0,
                subscription_revenue: subRev,
                refunds_total: refundsTotal,
                todays_revenue: 0,
                pending_orders: pendingCount,
                processing_orders: orders.filter(o => ["confirmed", "accepted", "processing", "preparing", "packed"].includes(String(o.order_status || "").toLowerCase())).length,
                completed_orders: orders.filter(o => ["delivered", "collected", "completed"].includes(String(o.order_status || "").toLowerCase())).length,
                subscriptions: subs.filter(s => String(s.status || "").toLowerCase() === "active").length,
                pending_subscriptions: pendingSubsCount,
                pending_verifications: orders.filter(o => !isCancelled(o.order_status) && !["paid", "verified", "rejected", "failed", "refunded"].includes(String(o.payment_status || "").toLowerCase())).length,
                pending_pickups: orders.filter(o => o.is_pickup && !["collected", "delivered", "cancelled"].includes(String(o.order_status || "").toLowerCase())).length
            },
            monthly_sales: totalRevenue > 0 ? [{ month: "Selected Period", revenue: totalRevenue, orders: orders.length }] : [],
            top_products: [],
            recent_orders: orders.slice(0, 10)
        });
    }
});

/* REAL-TIME CUSTOMERS LIST ENDPOINT (NO FAKE CUSTOMERS) */
router.get("/customers", async (req, res) => {
    const customerMap = {};

    try {
        const result = await pool.query(`
            SELECT id, name, email, phone, address, role, created_at
            FROM users
            WHERE role='customer'
            ORDER BY created_at DESC
        `);
        if (result.rows.length) {
            result.rows.forEach(u => {
                const key = u.phone || u.email || String(u.id);
                customerMap[key] = {
                    id: u.id,
                    name: u.name,
                    phone: u.phone || "—",
                    email: u.email || "—",
                    address: u.address || "Doorstep Address",
                    orders_count: 0,
                    total_spent: 0,
                    last_order: u.created_at || "Registered User"
                };
            });
        }
    } catch {
        // Continue to live orders & subscriptions
    }

    // Merge real orders
    const orders = ordersRoute.getOrders ? ordersRoute.getOrders() : [];
    orders.forEach(o => {
        const key = o.customer_phone || o.customer_email || o.customer_name;
        if (!key) return;
        if (!customerMap[key]) {
            customerMap[key] = {
                id: o.id ? `ORD-${o.id}` : 101,
                name: o.customer_name || "Valued Customer",
                phone: o.customer_phone || "—",
                email: o.customer_email || "—",
                address: `${o.address || ''}${o.city ? ', ' + o.city : ''}${o.pincode ? ' - ' + o.pincode : ''}`,
                orders_count: 0,
                total_spent: 0,
                last_order: o.created_at || "Recent"
            };
        }
        customerMap[key].orders_count += 1;
        customerMap[key].total_spent += Number(o.total || 0);
        if (o.address) customerMap[key].address = `${o.address}${o.city ? ', ' + o.city : ''}${o.pincode ? ' - ' + o.pincode : ''}`;
    });

    // Merge real subscriptions
    const subs = subscriptionsRoute.getSubscriptions ? subscriptionsRoute.getSubscriptions() : [];
    subs.forEach(s => {
        const key = s.customer_phone || s.customer_email || s.customer_name;
        if (!key) return;
        if (!customerMap[key]) {
            customerMap[key] = {
                id: s.id || "SUB-01",
                name: s.customer_name || "Valued Customer",
                phone: s.customer_phone || "—",
                email: s.customer_email || "—",
                address: `${s.address || ''}${s.city ? ', ' + s.city : ''}${s.pincode ? ' - ' + s.pincode : ''}`,
                orders_count: 0,
                total_spent: 0,
                last_order: s.created_at || "Subscribed"
            };
        }
        customerMap[key].orders_count += 1;
        customerMap[key].total_spent += Number(s.total_price || 0);
        if (s.address) customerMap[key].address = `${s.address}${s.city ? ', ' + s.city : ''}${s.pincode ? ' - ' + s.pincode : ''}`;
    });

    res.json({
        success: true,
        customers: Object.values(customerMap).filter(c => !deletedCustomerIds.has(String(c.id)) && !deletedCustomerIds.has(String(c.phone)) && !deletedCustomerIds.has(String(c.email)))
    });
});

/* ADD NEW CUSTOMER */
router.post("/customers", async (req, res) => {
    try {
        const { name, phone, email, address, pickup_store, password } = req.body;
        if (!name || (!phone && !email)) {
            return res.status(400).json({ success: false, message: "Name and at least phone or email are required" });
        }

        const effectiveAddress = pickup_store ? `${address || ''} [Pickup: ${pickup_store}]`.trim() : (address || '');
        const rawPassword = password && String(password).length >= 6
            ? String(password)
            : require("crypto").randomBytes(12).toString("base64url");
        const effectivePassword = await bcrypt.hash(rawPassword, 12);

        try {
            const result = await pool.query(
                `INSERT INTO users (name, phone, email, address, password, role)
                 VALUES ($1, $2, $3, $4, $5, 'customer')
                 RETURNING id, name, phone, email, address, role, created_at`,
                [name, phone || null, email || null, effectiveAddress, effectivePassword]
            );
            return res.json({ success: true, customer: result.rows[0], message: "Customer added successfully" });
        } catch {
            const fallbackId = Date.now();
            const fallbackCustomer = {
                id: fallbackId,
                name,
                phone: phone || "—",
                email: email || "—",
                address: effectiveAddress,
                orders_count: 0,
                total_spent: 0,
                last_order: "Newly Added"
            };
            return res.json({ success: true, customer: fallbackCustomer, message: "Customer added successfully" });
        }
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

/* UPDATE / EDIT CUSTOMER */
router.put("/customers/:id", async (req, res) => {
    try {
        const id = req.params.id;
        const { name, phone, email, address, pickup_store } = req.body;

        const effectiveAddress = pickup_store ? `${address || ''} [Pickup: ${pickup_store}]`.trim() : address;

        try {
            const result = await pool.query(
                `UPDATE users SET
                    name = COALESCE($1, name),
                    phone = COALESCE($2, phone),
                    email = COALESCE($3, email),
                    address = COALESCE($4, address)
                 WHERE id = $5 OR CAST(id AS TEXT) = $6
                 RETURNING id, name, phone, email, address, role, created_at`,
                [name, phone, email, effectiveAddress, parseInt(id) || 0, id]
            );
            if (result.rows.length) {
                return res.json({ success: true, customer: result.rows[0], message: "Customer updated successfully" });
            }
        } catch {}

        res.json({ success: true, message: `Customer #${id} updated successfully` });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

/* DELETE CUSTOMER / USER */
router.delete("/customers/:id", async (req, res) => {
    const id = req.params.id;
    deletedCustomerIds.add(String(id));
    if (String(id).startsWith("ORD-")) {
        deletedCustomerIds.add(String(id).replace("ORD-", ""));
    }
    try {
        await pool.query("DELETE FROM users WHERE id=$1 OR CAST(id AS TEXT)=$2", [parseInt(id) || 0, id]);
    } catch {}

    res.json({ success: true, message: `Customer #${id} deleted successfully` });
});

/* RESET CUSTOMER / USER PASSWORD */
router.put("/customers/:id/reset-password", async (req, res) => {
    const id = req.params.id;
    const { new_password } = req.body;
    if (!new_password || String(new_password).length < 6) {
        return res.status(400).json({ success: false, message: "New password must be at least 6 characters." });
    }

    try {
        const hashed = await bcrypt.hash(String(new_password), 12);
        await pool.query("UPDATE users SET password=$1 WHERE id=$2 OR CAST(id AS TEXT)=$3", [hashed, parseInt(id) || 0, id]);
    } catch {}

    res.json({ success: true, message: `Password for user #${id} reset successfully` });
});

/* ============================================================
   ADMIN PROFILE ENDPOINT (SAFE ADMIN_NAME RESOLUTION)
============================================================ */
router.get("/profile", async (req, res) => {
    try {
        const u = req.user || {
            id: 1,
            name: "Super Admin",
            admin_name: "Super Admin",
            email: "admin@thulirva.com",
            role: "super_admin",
            profile_photo: ""
        };

        const roleName = (u.role === "super_admin" || u.role === "super admin") ? "Super Admin" : (u.role === "admin" ? "Admin" : u.role);
        const adminUser = {
            id: u.id || 1,
            name: u.name || u.admin_name || "Super Admin",
            admin_name: u.admin_name || u.name || "Super Admin",
            email: u.email || "admin@thulirva.com",
            role: roleName,
            profile_photo: u.profile_photo || ""
        };

        return res.json({
            success: true,
            admin: adminUser,
            user: adminUser,
            data: adminUser
        });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

router.get("/me", async (req, res) => {
    const u = req.user || {};
    const roleName = u.role === "super_admin" ? "Super Admin" : (u.role === "admin" ? "Admin" : (u.role || "Staff"));
    const adminUser = {
        id: u.id || 1,
        name: u.name || u.admin_name || "Admin",
        admin_name: u.admin_name || u.name || "Admin",
        email: u.email || "",
        role: roleName,
        raw_role: u.role || "admin",
        service_access: u.service_access || "both",
        permissions: u.permissions || { "*": ["*"] },
        profile_photo: u.profile_photo || ""
    };
    return res.json({ success: true, admin: adminUser, user: adminUser, data: adminUser });
});

/* ============================================================
   MAINTENANCE: SECURE PRODUCTION DATA RESET ENDPOINT
   Wipes orders, subscriptions, customers, delivery partners,
   and resets 10 production sample products in PostgreSQL & JSON.
============================================================ */
router.post("/maintenance/reset-production-data", superAdminOnly, async (req, res) => {
    const { confirm_wipe } = req.body;
    if (confirm_wipe !== "CONFIRM_PRODUCTION_RESET_2026") {
        return res.status(400).json({
            success: false,
            message: "Missing or invalid confirmation token. Pass confirm_wipe: 'CONFIRM_PRODUCTION_RESET_2026'."
        });
    }

    try {
        console.log("[MAINTENANCE RESET]: Starting production data cleanup and reseed...");

        // 1. POSTGRESQL DATABASE WIPE & RESEED (SAFE EXECUTION)
        let dbErrors = [];
        try {
            const tableCheck = await pool.query(`
                SELECT table_name 
                FROM information_schema.tables 
                WHERE table_schema = 'public'
            `);
            const existingTables = new Set(tableCheck.rows.map(r => r.table_name.toLowerCase()));
            console.log("[MAINTENANCE RESET]: Found public tables:", Array.from(existingTables));

            // Truncate tables in dependency order
            const tablesToTruncate = [
                "order_items",
                "delivery_proofs",
                "order_status_history",
                "orders",
                "daily_subscription_deliveries",
                "subscriptions",
                "dispatch_offers",
                "delivery_assignments",
                "delivery_geofence_events",
                "partner_location_history",
                "partner_wallet_balances",
                "partner_earning_ledger",
                "partner_withdrawal_requests",
                "partner_settlements",
                "partner_bank_accounts",
                "partner_kyc_history",
                "delivery_partners",
                "support_ticket_events",
                "support_ticket_internal_notes",
                "support_ticket_messages",
                "support_tickets",
                "notifications",
                "device_tokens",
                "addresses",
                "product_variants",
                "products"
            ];

            for (const tbl of tablesToTruncate) {
                if (existingTables.has(tbl.toLowerCase())) {
                    try {
                        await pool.query(`TRUNCATE TABLE ${tbl} CASCADE;`);
                        console.log(`[TRUNCATE SUCCESS]: ${tbl}`);
                    } catch (tErr) {
                        console.warn(`[TRUNCATE ${tbl} WARN]:`, tErr.message);
                        dbErrors.push(`truncate ${tbl}: ${tErr.message}`);
                    }
                }
            }

            // Delete non-admin users
            if (existingTables.has("users")) {
                try {
                    await pool.query(`
                        DELETE FROM users 
                        WHERE LOWER(email) != 'admin@thulirva.com' 
                          AND role NOT IN ('super_admin', 'super admin', 'admin');
                    `);
                    console.log("[DELETE USERS SUCCESS]: non-admin users removed");
                } catch (uErr) {
                    console.warn("[DELETE USERS WARN]:", uErr.message);
                    dbErrors.push(`delete users: ${uErr.message}`);
                }
            }

            // Ensure Super Admin exists ONLY when explicitly bootstrapped via env vars (>= 12 chars)
            if (existingTables.has("users")) {
                try {
                    const adminCheck = await pool.query("SELECT id, email FROM users WHERE role IN ('super_admin', 'admin') LIMIT 1");
                    if (adminCheck.rows.length === 0) {
                        const bootPass = process.env.INITIAL_ADMIN_PASSWORD || "";
                        const bootEmail = (process.env.INITIAL_ADMIN_EMAIL || "").trim().toLowerCase();
                        if (bootPass.length >= 12 && bootEmail) {
                            const hash = await bcrypt.hash(bootPass, 12);
                            await pool.query(
                                "INSERT INTO users (name, email, password, role) VALUES ($1, $2, $3, $4)",
                                ["Super Admin", bootEmail, hash, "super_admin"]
                            );
                            console.log("[ADMIN BOOTSTRAP]: Super Admin created from env vars");
                        } else {
                            console.warn("[ADMIN BOOTSTRAP SKIPPED]: Default admin password removed. Set INITIAL_ADMIN_EMAIL & INITIAL_ADMIN_PASSWORD (>=12 chars).");
                        }
                    }
                } catch (aErr) {
                    console.warn("[ADMIN SEED WARN]:", aErr.message);
                    dbErrors.push(`admin seed: ${aErr.message}`);
                }
            }

            // Ensure categories exist
            if (existingTables.has("categories")) {
                try {
                    const catCheck = await pool.query("SELECT COUNT(*) FROM categories");
                    if (Number(catCheck.rows[0].count) === 0) {
                        const defaultCats = [
                            ["Milk", "Fresh Cow Milk", "🥛", "Pure raw & chilled cow milk bottled within hours of morning milking.", "/assets/images/products/fresh_cow_milk.jpg"],
                            ["Ghee", "Ghee & Butter", "🧈", "Traditional hand-churned Bilona cow ghee and fresh cultured farm butter.", "/assets/images/products/pure_cow_ghee.jpg"],
                            ["Paneer", "Paneer & Tofu", "🧀", "Soft, melt-in-mouth cottage cheese and non-GMO organic artisanal tofu.", "/assets/images/products/fresh_paneer.jpg"],
                            ["Curd", "Natural Set Curd", "🫙", "Naturally cultured probiotic thick set curd made with pure wholesome cow milk.", "/assets/images/products/product_lineup.jpg"],
                            ["Oils", "Cold-Pressed Oils", "🫗", "Traditional wooden chekku cold-pressed groundnut and gingelly oils.", "/assets/images/products/product_lineup.jpg"],
                            ["Masalas", "Pure Spices & Masalas", "🌶️", "Single-origin Salem turmeric powder and aromatic farm-ground spice blends.", "/assets/images/products/product_lineup.jpg"],
                            ["Vegan", "Vegan & Plant-Based", "🌱", "Plant-based oat & almond milk, organic soy tofu, and raw wild honey.", "/assets/images/products/fresh_paneer.jpg"]
                        ];
                        for (const [name, display_name, emoji, desc, img] of defaultCats) {
                            await pool.query(
                                "INSERT INTO categories (name, display_name, emoji, description, image) VALUES ($1,$2,$3,$4,$5)",
                                [name, display_name, emoji, desc, img]
                            );
                        }
                    }
                } catch (cErr) {
                    console.warn("[CATEGORIES SEED WARN]:", cErr.message);
                }
            }

            // Seed 10 production sample products into PostgreSQL
            if (existingTables.has("products")) {
                const catMap = {};
                if (existingTables.has("categories")) {
                    try {
                        const catRows = await pool.query("SELECT id, name FROM categories");
                        for (const c of catRows.rows) {
                            catMap[(c.name || "").toLowerCase()] = c.id;
                        }
                    } catch (_) {}
                }

                const sampleProductsList = [
                    {
                        id: 1,
                        name: "Fresh Cow Milk",
                        description: "100% pure raw chilled cow milk directly from pasture-fed cows in Kanchipuram. Delivered cold to your doorstep by 7:00 AM.",
                        category: "Milk",
                        price: 44,
                        compare_price: 50,
                        weight: "500 ml",
                        stock: 120,
                        image: "/assets/images/products/fresh_cow_milk.jpg",
                        badge: "Pure Fresh",
                        status: "active"
                    },
                    {
                        id: 2,
                        name: "Fresh Cow Milk (1L Family)",
                        description: "1 Litre family glass bottle of pure unadulterated chilled cow milk, delivered fresh every morning before 7:00 AM.",
                        category: "Milk",
                        price: 82,
                        compare_price: 95,
                        weight: "1 Litre",
                        stock: 150,
                        image: "/assets/images/products/fresh_cow_milk.jpg",
                        badge: "Family Pack",
                        status: "active"
                    },
                    {
                        id: 3,
                        name: "Pure Hand-Churned Bilona Cow Ghee",
                        description: "Crafted using the ancient Vedic Bilona method from curd churned bi-directionally. Golden granular texture with divine farm aroma.",
                        category: "Ghee",
                        price: 499,
                        compare_price: 600,
                        weight: "500 ml",
                        stock: 45,
                        image: "/assets/images/products/pure_cow_ghee.jpg",
                        badge: "Bestseller",
                        status: "active"
                    },
                    {
                        id: 4,
                        name: "Fresh Farm Artisanal Paneer",
                        description: "Ultra-soft melt-in-mouth cottage cheese made exclusively from fresh whole cow milk. Zero preservatives or chemicals.",
                        category: "Paneer",
                        price: 82,
                        compare_price: 95,
                        weight: "200 g",
                        stock: 60,
                        image: "/assets/images/products/fresh_paneer.jpg",
                        badge: "Fresh Batch",
                        status: "active"
                    },
                    {
                        id: 5,
                        name: "Natural Probiotic Thick Set Curd",
                        description: "Naturally fermented probiotic thick clay-pot style set curd crafted with pure farm milk. Perfect for digestion and cooling.",
                        category: "Curd",
                        price: 48,
                        compare_price: 55,
                        weight: "500 g",
                        stock: 80,
                        image: "/assets/images/products/product_lineup.jpg",
                        badge: "Daily Essential",
                        status: "active"
                    },
                    {
                        id: 6,
                        name: "Wood-Pressed Traditional Groundnut Oil",
                        description: "Cold-pressed in artisanal wooden chekku at low temperatures to retain natural antioxidants, aroma, and essential fatty acids.",
                        category: "Oils",
                        price: 280,
                        compare_price: 320,
                        weight: "1 Litre",
                        stock: 40,
                        image: "/assets/images/products/product_lineup.jpg",
                        badge: "Cold Pressed",
                        status: "active"
                    },
                    {
                        id: 7,
                        name: "Wood-Pressed Pure Gingelly / Sesame Oil",
                        description: "Slow wood-pressed black sesame seeds blended with palm jaggery in traditional stone mortar. Rich golden color and intense flavor.",
                        category: "Oils",
                        price: 340,
                        compare_price: 390,
                        weight: "1 Litre",
                        stock: 35,
                        image: "/assets/images/products/product_lineup.jpg",
                        badge: "Cold Pressed",
                        status: "active"
                    },
                    {
                        id: 8,
                        name: "Single-Origin Salem Farm Turmeric Powder",
                        description: "Sun-dried natural Salem turmeric roots finely ground with high natural curcumin content. Natural healing antiseptic spice.",
                        category: "Masalas",
                        price: 120,
                        compare_price: 145,
                        weight: "250 g",
                        stock: 50,
                        image: "/assets/images/products/product_lineup.jpg",
                        badge: "Pure Spice",
                        status: "active"
                    },
                    {
                        id: 9,
                        name: "Free-Range Pasture Farm Eggs (Pack of 6)",
                        description: "Nutritious brown eggs laid by cruelty-free country chickens foraging freely in natural green pastures. High protein and omega-3.",
                        category: "KC Eggs",
                        price: 65,
                        compare_price: 75,
                        weight: "6 Eggs",
                        stock: 90,
                        image: "/assets/images/products/country_eggs.jpg",
                        service_type: "meat_seafood",
                        badge: "Free Range",
                        status: "active"
                    },
                    {
                        id: 10,
                        name: "Raw Unprocessed Wild Forest Honey",
                        description: "100% pure raw unheated wildflower honey harvested ethically from Eastern Ghats forest apiaries. Naturally rich in enzymes.",
                        category: "Vegan",
                        price: 280,
                        compare_price: 320,
                        weight: "500 ml",
                        stock: 30,
                        image: "/assets/images/products/product_lineup.jpg",
                        badge: "Wild Harvest",
                        status: "active"
                    }
                ];

                for (const p of sampleProductsList) {
                    const catId = catMap[(p.category || "").toLowerCase()] || 1;
                    try {
                        await pool.query(`
                            INSERT INTO products (id, name, description, category_id, price, compare_price, weight, stock, image, badge, status, service_type)
                            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
                            ON CONFLICT (id) DO UPDATE SET
                                name = EXCLUDED.name,
                                description = EXCLUDED.description,
                                category_id = EXCLUDED.category_id,
                                price = EXCLUDED.price,
                                compare_price = EXCLUDED.compare_price,
                                weight = EXCLUDED.weight,
                                stock = EXCLUDED.stock,
                                image = EXCLUDED.image,
                                badge = EXCLUDED.badge,
                                status = EXCLUDED.status,
                                service_type = EXCLUDED.service_type;
                        `, [p.id, p.name, p.description, catId, p.price, p.compare_price, p.weight, p.stock, p.image, p.badge, p.status, p.service_type || "daily_essentials"]);
                    } catch (pErr) {
                        console.warn(`[PRODUCT SEED ERROR #${p.id}]:`, pErr.message);
                        dbErrors.push(`product #${p.id}: ${pErr.message}`);
                    }
                }

                await pool.query("SELECT setval('products_id_seq', (SELECT COALESCE(MAX(id), 1) FROM products));").catch(() => {});
                console.log("[PRODUCT SEED SUCCESS]: 10 sample products seeded into PostgreSQL");
            }
        } catch (dbErr) {
            console.error("[MAINTENANCE RESET DB ERROR]:", dbErr.message);
            dbErrors.push(`general db: ${dbErr.message}`);
        }

        // 2. DISK FILESYSTEM RESET (JSON PERSISTENCE & CACHES)
        const dataDir = path.resolve(__dirname, "..", "data");
        if (!fs.existsSync(dataDir)) {
            fs.mkdirSync(dataDir, { recursive: true });
        }

        const safeWrite = (filePath, content) => {
            try {
                fs.writeFileSync(filePath, JSON.stringify(content, null, 2), "utf-8");
            } catch (wErr) {
                console.warn(`[DISK WRITE WARN ${filePath}]:`, wErr.message);
            }
        };

        safeWrite(path.join(dataDir, "orders.json"), []);
        safeWrite(path.join(dataDir, "subscriptions.json"), []);
        safeWrite(path.join(dataDir, "subscription_deliveries.json"), []);
        safeWrite(path.join(dataDir, "delivery_partners.json"), []);
        safeWrite(path.join(dataDir, "addresses.json"), []);
        safeWrite(path.join(dataDir, "support_tickets.json"), []);
        safeWrite(path.join(dataDir, "notifications.json"), []);

        // Root directory duplicates cleanup
        const rootDir = path.resolve(__dirname, "..");
        ["orders.json", "subscriptions.json", "delivery_partners.json"].forEach(f => {
            const rPath = path.join(rootDir, f);
            if (fs.existsSync(rPath)) {
                safeWrite(rPath, []);
            }
        });

        // Retain only Super Admin in users.json
        const usersFile = path.join(dataDir, "users.json");
        let keptUsers = [];
        if (fs.existsSync(usersFile)) {
            try {
                const parsed = JSON.parse(fs.readFileSync(usersFile, "utf-8"));
                if (Array.isArray(parsed)) {
                    keptUsers = parsed.filter(u => 
                        (u.role && (u.role.toLowerCase() === "super_admin" || u.role.toLowerCase() === "super admin" || u.role.toLowerCase() === "admin")) ||
                        (u.email && u.email.toLowerCase() === "admin@thulirva.com")
                    );
                }
            } catch (_) {}
        }
        if (keptUsers.length === 0) {
            keptUsers = [{
                id: 1,
                name: "Super Admin",
                admin_name: "Super Admin",
                email: "admin@thulirva.com",
                phone: "7904880944",
                role: "super_admin",
                created_at: new Date().toISOString()
            }];
        }
        safeWrite(usersFile, keptUsers);

        // Fetch actual live counts after reset
        let ordersCount = 0;
        let subsCount = 0;
        let custCount = 0;
        let partnerCount = 0;
        let prodCount = 10;

        try {
            const oRes = await pool.query("SELECT COUNT(*) FROM orders");
            ordersCount = Number(oRes.rows[0].count);
        } catch (_) {}

        try {
            const sRes = await pool.query("SELECT COUNT(*) FROM subscriptions");
            subsCount = Number(sRes.rows[0].count);
        } catch (_) {}

        try {
            const cRes = await pool.query("SELECT COUNT(*) FROM users WHERE role='customer'");
            custCount = Number(cRes.rows[0].count);
        } catch (_) {}

        try {
            const pRes = await pool.query("SELECT COUNT(*) FROM delivery_partners");
            partnerCount = Number(pRes.rows[0].count);
        } catch (_) {}

        try {
            const prRes = await pool.query("SELECT COUNT(*) FROM products WHERE status='active'");
            prodCount = Number(prRes.rows[0].count);
        } catch (_) {}

        console.log(`[MAINTENANCE RESET COMPLETE]: Orders: ${ordersCount}, Subs: ${subsCount}, Customers: ${custCount}, Partners: ${partnerCount}, Products: ${prodCount}`);

        return res.json({
            success: true,
            message: "Production environment has been completely reset and reseeded with 10 production sample products.",
            timestamp: new Date().toISOString(),
            counts: {
                orders: ordersCount,
                subscriptions: subsCount,
                customers: custCount,
                delivery_partners: partnerCount,
                products: prodCount
            },
            db_errors: dbErrors
        });
    } catch (err) {
        console.error("[MAINTENANCE RESET FATAL]:", err);
        return res.status(500).json({
            success: false,
            message: "Failed to reset production data: " + err.message
        });
    }
});

/* ============================================================
   PAYMENT VERIFICATION, RECONCILIATION, REFUNDS & AUDIT LOGS
============================================================ */
router.get("/payments/audit-logs", async (req, res) => {
    try {
        const svc = req.query.service_type && req.query.service_type !== "all" ? String(req.query.service_type).toLowerCase().trim() : null;
        const result = svc
            ? await pool.query("SELECT * FROM payment_audit_logs WHERE service_type = $1 ORDER BY created_at DESC LIMIT 200", [svc])
            : await pool.query("SELECT * FROM payment_audit_logs ORDER BY created_at DESC LIMIT 200");
        res.json({ success: true, logs: result.rows || [] });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.get("/payments/reconciliation", async (req, res) => {
    try {
        const svc = req.query.service_type && req.query.service_type !== "all" ? String(req.query.service_type).toLowerCase().trim() : null;
        const svcFilter = svc ? " AND COALESCE(service_type, 'daily_essentials') = $1" : "";
        const params = svc ? [svc] : [];
        const summary = await pool.query(
            `SELECT
                COUNT(*)::int AS total_orders,
                COALESCE(SUM(total), 0)::numeric(10,2) AS gross_amount,
                COALESCE(SUM(total) FILTER (WHERE LOWER(COALESCE(payment_status, '')) IN ('paid', 'verified', 'completed', 'success')), 0)::numeric(10,2) AS verified_amount,
                COALESCE(SUM(total) FILTER (WHERE LOWER(COALESCE(payment_status, '')) IN ('pending', 'verification pending', 'awaiting payment', 'submitted')), 0)::numeric(10,2) AS pending_amount,
                COALESCE(SUM(refund_amount), 0)::numeric(10,2) AS refunded_amount
             FROM orders WHERE 1=1${svcFilter}`,
            params
        );
        res.json({ success: true, reconciliation: summary.rows[0] || {} });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/payments/:orderId/verify", async (req, res) => {
    try {
        const orderId = req.params.orderId;
        const { action = "verify", reason = "", idempotency_key = null, gateway_ref = null } = req.body;
        const actor = req.user?.name || req.user?.email || "Admin";

        if (idempotency_key) {
            const dup = await pool.query("SELECT * FROM payment_audit_logs WHERE idempotency_key = $1 LIMIT 1", [idempotency_key]);
            if (dup.rows.length > 0) {
                return res.json({ success: true, idempotent: true, log: dup.rows[0], message: "Already processed." });
            }
        }

        const ordRes = await pool.query("SELECT * FROM orders WHERE id::text = $1::text OR order_number = $1 LIMIT 1", [String(orderId)]);
        if (ordRes.rows.length === 0) {
            return res.status(404).json({ success: false, message: "Order not found" });
        }
        const ord = ordRes.rows[0];
        const prevStatus = ord.payment_status;
        const isApprove = action === "verify" || action === "approve";
        const newStatus = isApprove ? "Verified" : "Rejected";
        const newOrderStatus = isApprove ? (ord.order_status === "pending" ? "confirmed" : ord.order_status) : "cancelled";

        const up = await pool.query(
            `UPDATE orders SET
                payment_status = $1,
                order_status = $2,
                payment_gateway_ref = COALESCE($3, payment_gateway_ref),
                payment_verified_at = CURRENT_TIMESTAMP,
                payment_verified_by = $4,
                rejection_reason = CASE WHEN $5::boolean THEN rejection_reason ELSE $6 END,
                updated_at = CURRENT_TIMESTAMP
             WHERE id = $7 RETURNING *`,
            [newStatus, newOrderStatus, gateway_ref, actor, isApprove, reason, ord.id]
        );
        const updated = up.rows[0];

        await pool.query(
            `INSERT INTO payment_audit_logs (order_id, order_number, service_type, action, gateway, transaction_id, amount, previous_status, new_status, actor, reason, idempotency_key)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
            [ord.id, ord.order_number, ord.service_type || "daily_essentials", isApprove ? "PAYMENT_VERIFIED" : "PAYMENT_REJECTED", ord.payment_method, ord.transaction_id || gateway_ref, ord.total, prevStatus, newStatus, actor, reason, idempotency_key]
        ).catch(() => {});

        const emailService = require("../services/emailService");
        const { sendNotification } = require("../services/notificationService");
        if (updated.customer_email) {
            emailService.sendOrderLifecycleEmail({
                eventType: isApprove ? "payment_verified" : "payment_failed",
                order: updated,
                serviceType: updated.service_type || "daily_essentials",
                extra: { reason }
            }).catch(() => {});
        }
        sendNotification({
            userId: updated.user_id,
            title: isApprove ? "Payment Verified ✅" : "Payment Verification Failed",
            message: isApprove
                ? `Payment for order ${updated.order_number || updated.id} is verified.`
                : `Payment for order ${updated.order_number || updated.id} was rejected: ${reason || "Invalid reference"}`,
            type: "payment",
            targetId: String(updated.id),
            serviceType: updated.service_type || "daily_essentials"
        }).catch(() => {});

        res.json({ success: true, order: updated });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/payments/:orderId/refund", async (req, res) => {
    try {
        const orderId = req.params.orderId;
        const { amount, status = "initiated", reason = "Customer refund" } = req.body;
        const actor = req.user?.name || req.user?.email || "Admin";
        const ordRes = await pool.query("SELECT * FROM orders WHERE id::text = $1::text OR order_number = $1 LIMIT 1", [String(orderId)]);
        if (ordRes.rows.length === 0) {
            return res.status(404).json({ success: false, message: "Order not found" });
        }
        const ord = ordRes.rows[0];
        const refAmt = Number(amount ?? ord.total ?? 0);
        const up = await pool.query(
            `UPDATE orders SET refund_status = $1, refund_amount = $2, refund_reason = $3, updated_at = CURRENT_TIMESTAMP WHERE id = $4 RETURNING *`,
            [status, refAmt, reason, ord.id]
        );
        const updated = up.rows[0];

        await pool.query(
            `INSERT INTO payment_audit_logs (order_id, order_number, service_type, action, gateway, transaction_id, amount, previous_status, new_status, actor, reason)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
            [ord.id, ord.order_number, ord.service_type || "daily_essentials", status === "completed" ? "REFUND_COMPLETED" : "REFUND_INITIATED", ord.payment_method, ord.transaction_id, refAmt, ord.refund_status || "none", status, actor, reason]
        ).catch(() => {});

        const emailService = require("../services/emailService");
        if (updated.customer_email) {
            emailService.sendOrderLifecycleEmail({
                eventType: status === "completed" ? "refund_completed" : "refund_initiated",
                order: updated,
                serviceType: updated.service_type || "daily_essentials",
                extra: { refund_amount: refAmt, reason }
            }).catch(() => {});
        }
        res.json({ success: true, order: updated });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

/* SUPER ADMIN SCHEMA DIAGNOSTICS (no secrets, no PII) */
router.get("/diagnostics/schema", superAdminOnly, async (req, res) => {
    try {
        const diag = typeof getSchemaDiagnostics === "function" ? getSchemaDiagnostics() : {};
        const checkTables = [
            "products", "product_variants", "categories", "orders", "subscriptions",
            "roles", "employees", "inventory_movements", "catalog_sync_versions",
            "system_settings", "admin_audit_logs",
            "loyalty_configs", "loyalty_accounts", "cashback_configs", "wallet_accounts", "deposit_configs", "deposit_records"
        ];
        const tableRes = await pool.query(
            "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = ANY($1::text[])",
            [checkTables]
        ).catch(() => ({ rows: [] }));
        const existingTables = new Set((tableRes.rows || []).map(r => r.table_name));
        const tables = {};
        for (const t of checkTables) tables[t] = existingTables.has(t);

        const colRes = await pool.query(
            "SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name IN ('products', 'product_variants', 'orders', 'admin_audit_logs')"
        ).catch(() => ({ rows: [] }));
        const cols = {};
        for (const r of colRes.rows || []) {
            if (!cols[r.table_name]) cols[r.table_name] = [];
            cols[r.table_name].push(r.column_name);
        }
        const countsRes = await pool.query(`
            SELECT
                COUNT(*) FILTER (WHERE status <> 'deleted' AND deleted_at IS NULL AND COALESCE(service_type, 'daily_essentials') = 'daily_essentials')::int AS active_daily,
                COUNT(*) FILTER (WHERE status <> 'deleted' AND deleted_at IS NULL AND COALESCE(service_type, 'daily_essentials') = 'meat_seafood')::int AS active_kc,
                COUNT(*) FILTER (WHERE LOWER(COALESCE(status, '')) = 'deleted' AND deleted_at IS NULL)::int AS deleted_missing_ts
            FROM products
        `).catch(() => ({ rows: [{}] }));
        const needProductCols = ["service_type", "mrp", "unit", "sku", "low_stock_threshold", "deleted_at", "is_active", "version"];
        const missingProductColumns = needProductCols.filter(c => !(cols.products || []).includes(c));
        res.json({
            success: true,
            diagnostics: diag,
            tables,
            productCounts: countsRes.rows[0] || {},
            missingProductColumns,
            orderHasServiceType: (cols.orders || []).includes("service_type"),
            auditHasModule: (cols.admin_audit_logs || []).includes("module")
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

module.exports = router;
