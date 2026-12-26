const { pool } = require("../config/database");
const { normalizeServiceType } = require("../utils/serviceIsolation");

function hasPermission(user, moduleKey, action = "view") {
    if (!user) return false;
    const role = String(user.role || "").toLowerCase().trim();
    // Existing Super Admin & legacy Admin retain full access for backwards compatibility
    if (role === "super_admin" || role === "admin") return true;
    const perms = user.permissions || {};
    if (perms["*"] && (perms["*"].includes("*") || perms["*"].includes(action))) return true;
    const modPerms = perms[moduleKey];
    if (!Array.isArray(modPerms)) return false;
    return modPerms.includes("*") || modPerms.includes(action);
}

function canAccessService(user, targetService) {
    if (!user) return false;
    const role = String(user.role || "").toLowerCase().trim();
    if (role === "super_admin" || role === "admin") return true;
    const access = String(user.service_access || "both").toLowerCase().trim();
    if (access === "both") return true;
    if (!targetService || targetService === "all") return false;
    return normalizeServiceType(access, null, false) === normalizeServiceType(targetService, null, false);
}

function requirePermission(moduleKey, action = "view") {
    return (req, res, next) => {
        if (!req.user) {
            return res.status(401).json({ success: false, message: "Authentication required." });
        }
        if (!hasPermission(req.user, moduleKey, action)) {
            return res.status(403).json({
                success: false,
                error: "FORBIDDEN_PERMISSION",
                message: `Access denied. Required permission: ${moduleKey}.${action}`
            });
        }
        return next();
    };
}

function enforceServiceScope(req, res, next) {
    if (!req.user) return res.status(401).json({ success: false, message: "Authentication required." });
    const role = String(req.user.role || "").toLowerCase().trim();
    if (role === "super_admin" || role === "admin") return next();
    const access = String(req.user.service_access || "both").toLowerCase().trim();
    if (access === "both") return next();
    const requested = req.query.service_type || req.body?.service_type;
    if (requested && normalizeServiceType(requested, null, true) !== access) {
        return res.status(403).json({
            success: false,
            error: "FORBIDDEN_SERVICE",
            message: `Your account is scoped to ${access} only.`
        });
    }
    req.query.service_type = access;
    if (req.body && typeof req.body === "object") req.body.service_type = access;
    return next();
}

async function logEmployeeAudit({ req, user, module, action, serviceType, targetId, reason, beforeState, afterState }) {
    const actor = user || req?.user || {};
    const ip = req?.headers?.["x-forwarded-for"]?.split(",")[0]?.trim() || req?.socket?.remoteAddress || null;
    try {
        await pool.query(
            `INSERT INTO employee_audit_logs
             (actor_type, actor_id, actor_name, actor_role, module, action, service_type, target_id, reason, before_state, after_state, ip_address)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
            [
                actor.is_employee ? "employee" : (actor.role || "admin"),
                actor.employee_code || String(actor.id || ""),
                actor.name || actor.email || "Admin",
                actor.role || "admin",
                String(module || "system").slice(0, 80),
                String(action || "action").slice(0, 80),
                serviceType ? String(serviceType).slice(0, 40) : null,
                targetId ? String(targetId).slice(0, 120) : null,
                reason ? String(reason).slice(0, 500) : null,
                beforeState ? JSON.stringify(beforeState) : null,
                afterState ? JSON.stringify(afterState) : null,
                ip
            ]
        );
    } catch (e) {
        console.warn("[EmployeeAudit] Log warn:", e.message);
    }
}

module.exports = {
    hasPermission,
    canAccessService,
    requirePermission,
    enforceServiceScope,
    logEmployeeAudit
};

