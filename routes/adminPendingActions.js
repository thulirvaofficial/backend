const express = require("express");
const fs = require("fs");
const path = require("path");
const { pool } = require("../config/database");
const { hasPermission, logEmployeeAudit } = require("../middleware/rbac");
const { normalizeServiceType } = require("../utils/serviceIsolation");
const { emitPendingActionsUpdate } = require("../utils/priceProtection");

const router = express.Router();
const DATA_DIR = path.resolve(__dirname, "..", "data");

function readJsonSafe(filename, fallback = []) {
    try {
        const full = path.join(DATA_DIR, filename);
        if (fs.existsSync(full)) return JSON.parse(fs.readFileSync(full, "utf-8"));
    } catch (_) {}
    return fallback;
}

async function computePendingActions(user, serviceFilterRaw = null) {
    const svc = serviceFilterRaw ? normalizeServiceType(serviceFilterRaw, null, true) : "all";
    const filterSvc = svc && svc !== "all" ? svc : null;

    const canFleet = hasPermission(user, "delivery", "view");
    const canSupport = hasPermission(user, "support", "view") || hasPermission(user, "customers", "view");
    const canEmployees = hasPermission(user, "employees", "view") || String(user?.role || "").toLowerCase() === "super_admin";
    const canPayments = hasPermission(user, "payments", "view");
    const canProducts = hasPermission(user, "products", "view") || hasPermission(user, "inventory", "view");
    const canAreas = hasPermission(user, "settings", "view") || hasPermission(user, "delivery", "view");
    const canOrders = hasPermission(user, "orders", "view");

    // 1. Delivery Fleet
    let pendingRegistrations = 0;
    let pendingKyc = 0;
    let pendingBank = 0;
    let pendingRemittances = 0;
    let pendingServiceAccess = 0;
    if (canFleet) {
        try {
            const pRes = await pool.query(`
                SELECT
                    COUNT(*) FILTER (WHERE LOWER(COALESCE(registration_status,'')) IN ('pending_approval','pending_documents'))::int AS reg_cnt,
                    COUNT(*) FILTER (WHERE LOWER(COALESCE(kyc_status,'')) IN ('pending_verification','pending','under_review','reupload_requested'))::int AS kyc_cnt
                FROM delivery_partners
            `);
            pendingRegistrations = pRes.rows[0]?.reg_cnt || 0;
            pendingKyc = pRes.rows[0]?.kyc_cnt || 0;
        } catch (_) {
            const diskPartners = readJsonSafe("delivery_partners.json", []);
            pendingRegistrations = diskPartners.filter(p => ["pending_approval", "pending_documents"].includes(String(p.registration_status || "").toLowerCase())).length;
            pendingKyc = diskPartners.filter(p => ["pending_verification", "pending", "under_review", "reupload_requested"].includes(String(p.kyc_status || "").toLowerCase())).length;
        }

        try {
            const bRes = await pool.query(
                `SELECT COUNT(*)::int AS cnt FROM partner_bank_accounts WHERE UPPER(COALESCE(verification_status,'PENDING')) = 'PENDING'`
            );
            pendingBank = bRes.rows[0]?.cnt || 0;
        } catch (_) {
            const diskBanks = readJsonSafe("partner_bank_accounts.json", []);
            pendingBank = diskBanks.filter(b => String(b.verification_status || (b.is_verified ? "APPROVED" : "PENDING")).toUpperCase() === "PENDING").length;
        }

        const diskRemit = readJsonSafe("partner_cod_remittances.json", []);
        pendingRemittances = diskRemit.filter(r => String(r.status || "").toLowerCase() === "pending_verification").length;
    }

    // 2. Support Tickets (deduplicated counts by primary state!)
    let openTickets = 0;
    let unassignedTickets = 0;
    let waitingAdminTickets = 0;
    let escalatedTickets = 0;
    let urgentTickets = 0;
    let supportTotal = 0;
    if (canSupport) {
        try {
            const params = [];
            let where = `WHERE UPPER(COALESCE(status,'OPEN')) NOT IN ('RESOLVED','CLOSED')`;
            if (filterSvc) {
                params.push(filterSvc);
                where += ` AND COALESCE(service_type,'daily_essentials') = $${params.length}`;
            }
            const tRes = await pool.query(`
                SELECT
                    COUNT(*)::int AS active_cnt,
                    COUNT(*) FILTER (WHERE UPPER(status) = 'OPEN')::int AS open_cnt,
                    COUNT(*) FILTER (WHERE assigned_admin_id IS NULL)::int AS unassigned_cnt,
                    COUNT(*) FILTER (WHERE UPPER(status) IN ('OPEN','ESCALATED','WAITING_FOR_ADMIN'))::int AS waiting_cnt,
                    COUNT(*) FILTER (WHERE UPPER(status) = 'ESCALATED')::int AS escalated_cnt,
                    COUNT(*) FILTER (WHERE UPPER(priority) = 'URGENT')::int AS urgent_cnt
                FROM support_tickets ${where}
            `, params);
            supportTotal = tRes.rows[0]?.active_cnt || 0;
            openTickets = tRes.rows[0]?.open_cnt || 0;
            unassignedTickets = tRes.rows[0]?.unassigned_cnt || 0;
            waitingAdminTickets = tRes.rows[0]?.waiting_cnt || 0;
            escalatedTickets = tRes.rows[0]?.escalated_cnt || 0;
            urgentTickets = tRes.rows[0]?.urgent_cnt || 0;
        } catch (_) {
            const diskTickets = readJsonSafe("support_tickets.json", []).filter(t => {
                const st = String(t.status || "OPEN").toUpperCase();
                if (st === "RESOLVED" || st === "CLOSED") return false;
                if (filterSvc && String(t.service_type || "daily_essentials") !== filterSvc) return false;
                return true;
            });
            supportTotal = diskTickets.length;
            openTickets = diskTickets.filter(t => String(t.status || "OPEN").toUpperCase() === "OPEN").length;
            unassignedTickets = diskTickets.filter(t => !t.assigned_admin_id).length;
            escalatedTickets = diskTickets.filter(t => String(t.status || "").toUpperCase() === "ESCALATED").length;
            waitingAdminTickets = diskTickets.filter(t => ["OPEN", "ESCALATED", "WAITING_FOR_ADMIN"].includes(String(t.status || "").toUpperCase())).length;
            urgentTickets = diskTickets.filter(t => String(t.priority || "").toUpperCase() === "URGENT").length;
        }
    }

    // 3. Centralized Approval Requests (Employees, Products, Service Areas, Service Access)
    let employeeRequests = 0;
    let productApprovalRequests = 0;
    let serviceAreaRequests = 0;
    try {
        const aRes = await pool.query(`
            SELECT request_type, COUNT(*)::int AS cnt
            FROM admin_approval_requests
            WHERE LOWER(status) = 'pending'
            GROUP BY request_type
        `);
        for (const row of aRes.rows || []) {
            const rt = String(row.request_type || "").toLowerCase();
            if (["employee_access", "role_change", "permission_change"].includes(rt)) employeeRequests += row.cnt;
            else if (rt === "product_approval" || rt === "product_visibility") productApprovalRequests += row.cnt;
            else if (rt === "service_area" || rt === "zone_change") serviceAreaRequests += row.cnt;
            else if (rt === "service_access") pendingServiceAccess += row.cnt;
        }
    } catch (_) {}

    // 4. Payments (Orders Verification, Subs Verification, Refunds, Partner Payouts)
    let pendingOrderPayments = 0;
    let pendingSubPayments = 0;
    let pendingRefunds = 0;
    let pendingPayouts = 0;
    if (canPayments) {
        try {
            const params = [];
            let svcClause = "";
            if (filterSvc) {
                params.push(filterSvc);
                svcClause = ` AND COALESCE(service_type,'daily_essentials') = $${params.length}`;
            }
            const oRes = await pool.query(`
                SELECT
                    COUNT(*) FILTER (WHERE LOWER(COALESCE(payment_status,'')) IN ('verification pending','submitted','awaiting payment') AND LOWER(COALESCE(order_status,'')) NOT IN ('cancelled','failed'))::int AS pay_cnt,
                    COUNT(*) FILTER (WHERE LOWER(COALESCE(refund_status,'')) = 'initiated')::int AS ref_cnt
                FROM orders
                WHERE 1=1 ${svcClause}
            `, params);
            pendingOrderPayments = oRes.rows[0]?.pay_cnt || 0;
            pendingRefunds = oRes.rows[0]?.ref_cnt || 0;
        } catch (_) {}

        if (!filterSvc || filterSvc === "daily_essentials") {
            try {
                const sRes = await pool.query(`
                    SELECT COUNT(*)::int AS cnt
                    FROM subscriptions
                    WHERE LOWER(COALESCE(status,'')) IN ('pending','pending_verification','awaiting_payment','verification_pending')
                       OR LOWER(COALESCE(payment_status,'')) IN ('verification pending','submitted','pending verification')
                `);
                pendingSubPayments = sRes.rows[0]?.cnt || 0;
            } catch (_) {}
        }

        try {
            const wRes = await pool.query(`
                SELECT COUNT(*)::int AS cnt
                FROM partner_withdrawal_requests
                WHERE LOWER(COALESCE(status,'')) = 'pending'
            `);
            pendingPayouts = wRes.rows[0]?.cnt || 0;
        } catch (_) {
            const diskW = readJsonSafe("partner_withdrawal_requests.json", []);
            pendingPayouts = diskW.filter(w => String(w.status || "").toLowerCase() === "pending").length;
        }
    }

    // 5. Products (Critical stock + approvals)
    let criticalStock = 0;
    if (canProducts) {
        try {
            const params = [];
            let svcClause = "";
            if (filterSvc) {
                params.push(filterSvc);
                svcClause = ` AND COALESCE(service_type,'daily_essentials') = $${params.length}`;
            }
            const prRes = await pool.query(`
                SELECT COUNT(*)::int AS cnt
                FROM products
                WHERE deleted_at IS NULL
                  AND LOWER(COALESCE(status,'active')) NOT IN ('deleted','archived','inactive')
                  AND COALESCE(stock, 0) <= COALESCE(low_stock_threshold, 10)
                  ${svcClause}
            `, params);
            criticalStock = prRes.rows[0]?.cnt || 0;
        } catch (_) {}
    }

    // 6. Orders requiring manual intervention
    let failedDeliveries = 0;
    let noPartnerAvailable = 0;
    if (canOrders) {
        try {
            const params = [];
            let svcClause = "";
            if (filterSvc) {
                params.push(filterSvc);
                svcClause = ` AND COALESCE(service_type,'daily_essentials') = $${params.length}`;
            }
            const ordRes = await pool.query(`
                SELECT
                    COUNT(*) FILTER (WHERE LOWER(COALESCE(order_status,'')) IN ('failed','delivery_failed'))::int AS fail_cnt,
                    COUNT(*) FILTER (WHERE LOWER(COALESCE(order_status,'')) = 'no_partner_available')::int AS no_p_cnt
                FROM orders
                WHERE 1=1 ${svcClause}
            `, params);
            failedDeliveries = ordRes.rows[0]?.fail_cnt || 0;
            noPartnerAvailable = ordRes.rows[0]?.no_p_cnt || 0;
        } catch (_) {}
    }

    const fleetTotal = canFleet ? (pendingRegistrations + pendingKyc + pendingBank + pendingRemittances + pendingServiceAccess) : 0;
    const employeesTotal = canEmployees ? employeeRequests : 0;
    const paymentsTotal = canPayments ? (pendingOrderPayments + pendingSubPayments + pendingRefunds + pendingPayouts) : 0;
    const productsTotal = canProducts ? (productApprovalRequests + criticalStock) : 0;
    const serviceAreasTotal = canAreas ? serviceAreaRequests : 0;
    const ordersTotal = canOrders ? (failedDeliveries + noPartnerAvailable) : 0;

    return {
        total: fleetTotal + supportTotal + employeesTotal + paymentsTotal + productsTotal + serviceAreasTotal + ordersTotal,
        service_type: filterSvc || "all",
        delivery_fleet: {
            total: fleetTotal,
            pending_registrations: pendingRegistrations,
            pending_kyc: pendingKyc,
            pending_bank: pendingBank,
            pending_remittances: pendingRemittances,
            pending_service_access: pendingServiceAccess,
            allowed: canFleet
        },
        support_tickets: {
            total: supportTotal,
            open: openTickets,
            unassigned: unassignedTickets,
            waiting_admin: waitingAdminTickets,
            escalated: escalatedTickets,
            urgent: urgentTickets,
            allowed: canSupport
        },
        employees: {
            total: employeesTotal,
            pending_requests: employeeRequests,
            allowed: canEmployees
        },
        payments: {
            total: paymentsTotal,
            pending_orders: pendingOrderPayments,
            pending_subscriptions: pendingSubPayments,
            pending_refunds: pendingRefunds,
            pending_payouts: pendingPayouts,
            allowed: canPayments
        },
        products: {
            total: productsTotal,
            pending_approvals: productApprovalRequests,
            critical_stock: criticalStock,
            allowed: canProducts
        },
        service_areas: {
            total: serviceAreasTotal,
            pending_requests: serviceAreaRequests,
            allowed: canAreas
        },
        orders: {
            total: ordersTotal,
            failed_deliveries: failedDeliveries,
            no_partner_available: noPartnerAvailable,
            allowed: canOrders
        },
        updated_at: new Date().toISOString()
    };
}

/* GET /api/admin/pending-actions */
router.get("/", async (req, res) => {
    try {
        const counts = await computePendingActions(req.user, req.query.service_type || req.query.serviceType);
        return res.json({ success: true, pending_actions: counts });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

/* GET /api/admin/pending-actions/requests */
router.get("/requests", async (req, res) => {
    try {
        const { type, status = "pending", service_type } = req.query;
        const params = [];
        const clauses = [];
        if (status && status !== "all") {
            params.push(String(status).toLowerCase());
            clauses.push(`LOWER(status) = $${params.length}`);
        }
        if (type && type !== "all") {
            params.push(String(type).toLowerCase());
            clauses.push(`LOWER(request_type) = $${params.length}`);
        }
        if (service_type && service_type !== "all") {
            params.push(normalizeServiceType(service_type, "daily_essentials", false));
            clauses.push(`COALESCE(service_type,'daily_essentials') = $${params.length}`);
        }
        const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
        const result = await pool.query(
            `SELECT * FROM admin_approval_requests ${where} ORDER BY created_at DESC LIMIT 200`,
            params
        );
        return res.json({ success: true, count: result.rows.length, requests: result.rows });
    } catch (err) {
        return res.json({ success: true, count: 0, requests: [] });
    }
});

/* POST /api/admin/pending-actions/requests */
router.post("/requests", async (req, res) => {
    try {
        const { request_type, service_type, target_id, title, description, payload } = req.body || {};
        if (!request_type || !title) {
            return res.status(400).json({ success: false, message: "request_type and title are required." });
        }
        const allowed = ["employee_access", "role_change", "permission_change", "product_approval", "product_visibility", "service_area", "zone_change", "service_access"];
        const cleanType = String(request_type).toLowerCase().trim();
        if (!allowed.includes(cleanType)) {
            return res.status(400).json({ success: false, message: "Unsupported request_type." });
        }
        const svc = normalizeServiceType(service_type, "daily_essentials", false);
        const ins = await pool.query(
            `INSERT INTO admin_approval_requests
             (request_type, service_type, target_id, title, description, requested_by, requested_by_role, payload, status)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,'pending')
             RETURNING *`,
            [
                cleanType,
                svc,
                target_id ? String(target_id) : null,
                String(title).slice(0, 200),
                description ? String(description).slice(0, 1000) : null,
                req.user?.name || req.user?.email || String(req.user?.id || ""),
                req.user?.role || "employee",
                JSON.stringify(payload && typeof payload === "object" ? payload : {})
            ]
        );
        emitPendingActionsUpdate({ request_type: cleanType, action: "created" });
        return res.status(201).json({ success: true, request: ins.rows[0] });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

/* POST /api/admin/pending-actions/requests/:id/review */
router.post("/requests/:id/review", async (req, res) => {
    try {
        const role = String(req.user?.role || "").toLowerCase();
        if (role !== "super_admin" && role !== "admin") {
            return res.status(403).json({ success: false, message: "Only Admin or Super Admin can review approval requests." });
        }
        const id = parseInt(req.params.id, 10);
        const { decision, review_note } = req.body || {};
        const normDecision = String(decision || "").toLowerCase();
        if (!["approved", "rejected"].includes(normDecision)) {
            return res.status(400).json({ success: false, message: "decision must be 'approved' or 'rejected'." });
        }
        const upd = await pool.query(
            `UPDATE admin_approval_requests
             SET status = $1, reviewed_by = $2, reviewed_at = NOW(), review_note = $3, updated_at = NOW()
             WHERE id = $4 AND LOWER(status) = 'pending'
             RETURNING *`,
            [normDecision, req.user?.name || req.user?.email || "Admin", review_note ? String(review_note).slice(0, 500) : null, id]
        );
        if (!upd.rows[0]) {
            return res.status(404).json({ success: false, message: "Pending request not found or already reviewed." });
        }
        await logEmployeeAudit({
            req,
            module: "pending_actions",
            action: `request_${normDecision}`,
            serviceType: upd.rows[0].service_type,
            targetId: String(id),
            reason: review_note || `${upd.rows[0].request_type} ${normDecision}`
        });
        emitPendingActionsUpdate({ request_id: id, status: normDecision });
        return res.json({ success: true, request: upd.rows[0] });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

module.exports = router;
module.exports.computePendingActions = computePendingActions;

