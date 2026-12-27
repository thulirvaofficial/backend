const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const { pool } = require("../config/database");
const { signToken } = require("../utils/jwtConfig");
const { normalizeServiceType } = require("../utils/serviceIsolation");

function sanitizeEmployee(row) {
    if (!row) return null;
    const { password_hash, ...safe } = row;
    return safe;
}

function generateTempPassword() {
    return "Th@" + crypto.randomBytes(5).toString("base64url").slice(0, 8) + Math.floor(10 + Math.random() * 89);
}

function mergePermissions(rolePerms, customPerms) {
    const base = rolePerms && typeof rolePerms === "object" ? { ...rolePerms } : {};
    if (!customPerms || typeof customPerms !== "object") return base;
    for (const [mod, acts] of Object.entries(customPerms)) {
        if (Array.isArray(acts)) base[mod] = acts;
    }
    return base;
}

async function listRoles() {
    const res = await pool.query("SELECT * FROM roles ORDER BY is_system DESC, role_name ASC");
    return res.rows || [];
}

async function upsertRole({ role_key, role_name, description, permissions }, existingId = null) {
    const key = String(role_key || role_name || "").toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_|_$/g, "");
    if (!key || !role_name) throw new Error("Role key and name are required.");
    const perms = permissions && typeof permissions === "object" ? permissions : {};
    if (existingId) {
        const res = await pool.query(
            `UPDATE roles SET role_name = $1, description = $2, permissions = $3::jsonb, updated_at = CURRENT_TIMESTAMP
             WHERE id = $4 AND (role_key <> 'super_admin' OR $5 = 'super_admin')
             RETURNING *`,
            [role_name.trim(), description || "", JSON.stringify(perms), existingId, key]
        );
        if (!res.rows[0]) throw new Error("Role not found or cannot be modified.");
        return res.rows[0];
    }
    const res = await pool.query(
        `INSERT INTO roles (role_key, role_name, description, is_system, permissions)
         VALUES ($1,$2,$3,false,$4::jsonb)
         ON CONFLICT (role_key) DO UPDATE SET
           role_name = EXCLUDED.role_name,
           description = EXCLUDED.description,
           permissions = EXCLUDED.permissions,
           updated_at = CURRENT_TIMESTAMP
         RETURNING *`,
        [key, role_name.trim(), description || "", JSON.stringify(perms)]
    );
    return res.rows[0];
}

async function listEmployees() {
    const res = await pool.query(
        `SELECT e.*, r.role_name, r.permissions AS role_permissions
         FROM employees e
         LEFT JOIN roles r ON r.role_key = e.role_key
         ORDER BY e.created_at DESC`
    );
    return (res.rows || []).map(row => ({
        ...sanitizeEmployee(row),
        effective_permissions: mergePermissions(row.role_permissions, row.custom_permissions)
    }));
}

async function createEmployee(payload, createdBy = "Super Admin") {
    const fullName = String(payload.full_name || "").trim();
    const loginId = String(payload.login_id || "").trim().toLowerCase();
    const roleKey = String(payload.role_key || "customer_support").trim().toLowerCase();
    const serviceAccess = payload.service_access === "both"
        ? "both"
        : normalizeServiceType(payload.service_access, "both", false);
    if (!fullName || !loginId) throw new Error("Full name and login ID are required.");

    const roleCheck = await pool.query("SELECT role_key FROM roles WHERE role_key = $1", [roleKey]);
    if (!roleCheck.rows[0]) throw new Error(`Invalid role: ${roleKey}`);

    const employeeCode = String(payload.employee_code || `EMP-${Date.now().toString().slice(-6)}`).trim().toUpperCase();
    const providedPwd = payload.password !== undefined && String(payload.password).trim() !== ""
        ? String(payload.password)
        : (payload.temporary_password !== undefined && String(payload.temporary_password).trim() !== ""
            ? String(payload.temporary_password)
            : null);
    if (providedPwd !== null && providedPwd.length < 8) {
        throw new Error("Password must be at least 8 characters.");
    }
    if (payload.confirm_password !== undefined && providedPwd !== null && String(payload.confirm_password) !== providedPwd) {
        throw new Error("Password and confirm password do not match.");
    }
    const tempPassword = providedPwd !== null ? providedPwd : generateTempPassword();
    const passwordHash = await bcrypt.hash(tempPassword, 12);

    const res = await pool.query(
        `INSERT INTO employees
         (employee_code, login_id, full_name, email, phone, password_hash, role_key, service_access, custom_permissions, must_change_password, is_suspended, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,true,false,$10)
         RETURNING *`,
        [
            employeeCode,
            loginId,
            fullName,
            payload.email ? String(payload.email).trim().toLowerCase() : null,
            payload.phone ? String(payload.phone).trim() : null,
            passwordHash,
            roleKey,
            serviceAccess,
            payload.custom_permissions ? JSON.stringify(payload.custom_permissions) : null,
            createdBy
        ]
    );
    return { employee: sanitizeEmployee(res.rows[0]), temporary_password: tempPassword };
}

async function updateEmployee(id, patch) {
    const cur = await pool.query("SELECT * FROM employees WHERE id = $1", [id]);
    if (!cur.rows[0]) throw new Error("Employee not found.");
    const prev = cur.rows[0];

    const roleKey = patch.role_key ? String(patch.role_key).toLowerCase().trim() : prev.role_key;
    const serviceAccess = patch.service_access
        ? (patch.service_access === "both" ? "both" : normalizeServiceType(patch.service_access, prev.service_access, false))
        : prev.service_access;

    const bumpToken = Boolean(
        roleKey !== prev.role_key ||
        serviceAccess !== prev.service_access ||
        patch.custom_permissions !== undefined ||
        (typeof patch.is_suspended === "boolean" && patch.is_suspended !== prev.is_suspended)
    );

    const res = await pool.query(
        `UPDATE employees SET
           full_name = $1,
           email = $2,
           phone = $3,
           role_key = $4,
           service_access = $5,
           custom_permissions = $6::jsonb,
           is_suspended = $7,
           token_version = token_version + $8,
           updated_at = CURRENT_TIMESTAMP
         WHERE id = $9
         RETURNING *`,
        [
            patch.full_name ? String(patch.full_name).trim() : prev.full_name,
            patch.email !== undefined ? (patch.email ? String(patch.email).trim().toLowerCase() : null) : prev.email,
            patch.phone !== undefined ? (patch.phone ? String(patch.phone).trim() : null) : prev.phone,
            roleKey,
            serviceAccess,
            patch.custom_permissions !== undefined ? (patch.custom_permissions ? JSON.stringify(patch.custom_permissions) : null) : (prev.custom_permissions ? JSON.stringify(prev.custom_permissions) : null),
            typeof patch.is_suspended === "boolean" ? patch.is_suspended : prev.is_suspended,
            bumpToken ? 1 : 0,
            id
        ]
    );
    return { before: sanitizeEmployee(prev), after: sanitizeEmployee(res.rows[0]) };
}

async function resetEmployeePassword(id, customPassword = null) {
    if (customPassword !== null && String(customPassword).trim() !== "" && String(customPassword).length < 8) {
        throw new Error("New password must be at least 8 characters.");
    }
    const tempPassword = customPassword && String(customPassword).trim().length >= 8
        ? String(customPassword).trim()
        : generateTempPassword();
    const hash = await bcrypt.hash(tempPassword, 12);
    const res = await pool.query(
        `UPDATE employees SET password_hash = $1, must_change_password = true, token_version = token_version + 1, updated_at = CURRENT_TIMESTAMP
         WHERE id = $2 RETURNING *`,
        [hash, id]
    );
    if (!res.rows[0]) throw new Error("Employee not found.");
    return { employee: sanitizeEmployee(res.rows[0]), temporary_password: tempPassword };
}

async function revokeEmployeeSessions(id) {
    const res = await pool.query(
        `UPDATE employees SET token_version = token_version + 1, updated_at = CURRENT_TIMESTAMP
         WHERE id = $1 RETURNING *`,
        [id]
    );
    if (!res.rows[0]) throw new Error("Employee not found.");
    return sanitizeEmployee(res.rows[0]);
}

async function loginEmployee(loginId, password, ipAddress = null, userAgent = null) {
    const normLogin = String(loginId || "").trim().toLowerCase();
    const empRes = await pool.query(
        `SELECT e.*, r.role_name, r.permissions AS role_permissions
         FROM employees e
         LEFT JOIN roles r ON r.role_key = e.role_key
         WHERE LOWER(e.login_id) = $1 OR UPPER(e.employee_code) = $2
         LIMIT 1`,
        [normLogin, String(loginId || "").trim().toUpperCase()]
    );
    const emp = empRes.rows[0];
    const logAttempt = async (ok, reason) => {
        try {
            await pool.query(
                `INSERT INTO employee_login_history (employee_id, employee_code, login_id, success, failure_reason, ip_address, user_agent)
                 VALUES ($1,$2,$3,$4,$5,$6,$7)`,
                [emp?.id || null, emp?.employee_code || null, normLogin, ok, reason || null, ipAddress, userAgent]
            );
        } catch (_) {}
    };

    if (!emp) {
        await logAttempt(false, "invalid_login_id");
        return { success: false, status: 401, message: "Invalid employee credentials." };
    }
    if (emp.is_suspended) {
        await logAttempt(false, "account_suspended");
        return { success: false, status: 403, message: "Account is suspended. Contact Super Admin." };
    }
    const ok = await bcrypt.compare(String(password || ""), emp.password_hash);
    if (!ok) {
        await logAttempt(false, "invalid_password");
        return { success: false, status: 401, message: "Invalid employee credentials." };
    }

    await pool.query("UPDATE employees SET last_login_at = CURRENT_TIMESTAMP WHERE id = $1", [emp.id]);
    await logAttempt(true, null);

    const permissions = mergePermissions(emp.role_permissions, emp.custom_permissions);
    const token = signToken({
        id: emp.id,
        employee_id: emp.id,
        employee_code: emp.employee_code,
        is_employee: true,
        name: emp.full_name,
        email: emp.email || emp.login_id,
        role: emp.role_key,
        service_access: emp.service_access,
        token_version: emp.token_version,
        must_change_password: emp.must_change_password
    }, { expiresIn: "12h" });

    return {
        success: true,
        token,
        must_change_password: Boolean(emp.must_change_password),
        employee: {
            ...sanitizeEmployee(emp),
            permissions
        }
    };
}

async function changeEmployeePassword(employeeId, currentPassword, newPassword) {
    if (!newPassword || String(newPassword).length < 8) {
        throw new Error("New password must be at least 8 characters.");
    }
    const res = await pool.query("SELECT * FROM employees WHERE id = $1", [employeeId]);
    const emp = res.rows[0];
    if (!emp) throw new Error("Employee not found.");
    const ok = await bcrypt.compare(String(currentPassword || ""), emp.password_hash);
    if (!ok) throw new Error("Current password is incorrect.");
    const hash = await bcrypt.hash(String(newPassword), 12);
    const upd = await pool.query(
        `UPDATE employees SET password_hash = $1, must_change_password = false, token_version = token_version + 1, updated_at = CURRENT_TIMESTAMP
         WHERE id = $2 RETURNING *`,
        [hash, employeeId]
    );
    return sanitizeEmployee(upd.rows[0]);
}

async function getAuditLogs(limit = 100) {
    const res = await pool.query(
        "SELECT * FROM employee_audit_logs ORDER BY created_at DESC LIMIT $1",
        [Math.min(500, Math.max(1, Number(limit) || 100))]
    );
    return res.rows || [];
}

async function getLoginHistory(limit = 100) {
    const res = await pool.query(
        "SELECT * FROM employee_login_history ORDER BY created_at DESC LIMIT $1",
        [Math.min(500, Math.max(1, Number(limit) || 100))]
    );
    return res.rows || [];
}

module.exports = {
    listRoles,
    upsertRole,
    listEmployees,
    createEmployee,
    updateEmployee,
    resetEmployeePassword,
    revokeEmployeeSessions,
    loginEmployee,
    changeEmployeePassword,
    getAuditLogs,
    getLoginHistory,
    mergePermissions,
    sanitizeEmployee
};

