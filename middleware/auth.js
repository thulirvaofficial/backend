const { verifyToken } = require("../utils/jwtConfig");
const path = require("path");
const fs = require("fs");
const { pool, isDbOnline } = require("../config/database");

const USERS_FILE = path.resolve(__dirname, "..", "data", "users.json");

function normalizeUserId(raw) {
    if (raw === undefined || raw === null) return "";
    return String(raw).trim().replace(/^(usr|cus)-?/i, "");
}

function getUserFromDisk(userId, emailHint) {
    try {
        if (fs.existsSync(USERS_FILE)) {
            const raw = fs.readFileSync(USERS_FILE, "utf-8");
            const users = JSON.parse(raw);
            const normId = normalizeUserId(userId);
            const normEmail = emailHint ? String(emailHint).toLowerCase().trim() : "";
            return users.find(u =>
                (normId && normalizeUserId(u.id) === normId) ||
                (u.email && normId && normId.toLowerCase() === String(u.email).toLowerCase()) ||
                (normEmail && u.email && String(u.email).toLowerCase().trim() === normEmail)
            ) || null;
        }
    } catch (_) {}
    return null;
}

async function fetchLiveUser(userId, emailHint) {
    if (!userId && !emailHint) return null;
    const normId = normalizeUserId(userId);
    const normEmail = emailHint ? String(emailHint).toLowerCase().trim() : "";

    // Check PostgreSQL first when available (do not gate solely on cached isDbOnline flag)
    try {
        if (pool) {
            if (normId && /^\d+$/.test(normId)) {
                const res = await pool.query(
                    "SELECT id, name, email, phone, role FROM users WHERE id = $1 LIMIT 1",
                    [parseInt(normId, 10)]
                );
                if (res.rows && res.rows.length > 0) return res.rows[0];
            }
            if (normEmail) {
                const res = await pool.query(
                    "SELECT id, name, email, phone, role FROM users WHERE LOWER(email) = $1 LIMIT 1",
                    [normEmail]
                );
                if (res.rows && res.rows.length > 0) return res.rows[0];
            }
        }
    } catch (_) {}

    return getUserFromDisk(userId, emailHint);
}

// Server-Side Revoked Tokens Store (Token Blacklist)
const REVOKED_TOKENS = new Map(); // token -> expiresAtMs

// Admin session invalidation timestamp cache (invalidates ALL prior admin JWTs after credential rotation)
let _adminInvalidatedAtCache = { value: 0, fetchedAt: 0 };
function invalidateAdminSessionsCache() {
    _adminInvalidatedAtCache = { value: 0, fetchedAt: 0 };
}
async function getAdminInvalidatedAtMs() {
    const now = Date.now();
    if (now - _adminInvalidatedAtCache.fetchedAt < 10000) {
        return _adminInvalidatedAtCache.value;
    }
    try {
        const res = await pool.query(
            "SELECT setting_value FROM system_settings WHERE setting_key = 'admin_sessions_invalidated_at' LIMIT 1"
        );
        const rawVal = res.rows?.[0]?.setting_value;
        const raw = typeof rawVal === "object" && rawVal !== null
            ? (rawVal.invalidated_at || rawVal.value || "")
            : rawVal;
        const ms = raw ? (Date.parse(String(raw)) || Number(raw) || 0) : 0;
        _adminInvalidatedAtCache = { value: ms, fetchedAt: now };
        return ms;
    } catch (_) {
        return _adminInvalidatedAtCache.value;
    }
}

function revokeToken(token) {
    if (!token || typeof token !== "string") return;
    try {
        const decoded = verifyToken(token);
        if (decoded && decoded.exp) {
            REVOKED_TOKENS.set(token, decoded.exp * 1000);
            return;
        }
    } catch (_) {}
    REVOKED_TOKENS.set(token, Date.now() + (24 * 60 * 60 * 1000));
}

function isTokenRevoked(token) {
    if (!token) return true;
    const expiresAt = REVOKED_TOKENS.get(token);
    if (!expiresAt) return false;
    if (Date.now() > expiresAt) {
        REVOKED_TOKENS.delete(token);
        return false;
    }
    return true;
}

/**
 * Reusable JWT Authentication Middleware
 * Enforces verified user identity against database / persistent records.
 */
function extractCookieToken(req) {
    const raw = req.headers.cookie;
    if (!raw) return null;
    const parts = String(raw).split(";");
    for (const part of parts) {
        const idx = part.indexOf("=");
        if (idx === -1) continue;
        const k = part.slice(0, idx).trim();
        if (k === "thulirva_token" || k === "token") {
            return decodeURIComponent(part.slice(idx + 1).trim());
        }
    }
    return null;
}

async function authenticateToken(req, res, next) {
    const authHeader = req.headers.authorization;
    let token = null;
    if (authHeader && authHeader.startsWith("Bearer ")) {
        token = authHeader.split(" ")[1];
    } else {
        token = extractCookieToken(req);
    }
    if (!token || typeof token !== "string") {
        return res.status(401).json({
            success: false,
            message: "Authentication required. Please sign in."
        });
    }

    // Check if token has been explicitly revoked upon logout
    if (isTokenRevoked(token)) {
        return res.status(401).json({
            success: false,
            message: "Session has been invalidated. Please sign in again."
        });
    }

    let decoded = null;
    try {
        decoded = verifyToken(token);
    } catch (_) {
        return res.status(401).json({
            success: false,
            message: "Session expired or invalid token. Please sign in again."
        });
    }

    // Delivery Partner special case (JWT may contain partner_id without id)
    if (decoded.partner_id || decoded.role === "delivery_partner") {
        const pid = String(decoded.partner_id || decoded.id || "").trim();
        if (!pid) {
            return res.status(401).json({
                success: false,
                message: "Malformed delivery partner token payload."
            });
        }
        try {
            const pRes = await pool.query(
                "SELECT partner_id, name, phone, is_blocked, is_suspended, registration_status, service_types FROM delivery_partners WHERE partner_id = $1 LIMIT 1",
                [pid]
            );
            if (pRes.rows[0]) {
                const p = pRes.rows[0];
                if (p.is_blocked || p.is_suspended || String(p.registration_status || "").toLowerCase() === "blocked") {
                    return res.status(403).json({
                        success: false,
                        message: "Delivery partner account is suspended or blocked."
                    });
                }
                req.user = {
                    id: pid,
                    partner_id: pid,
                    name: p.name || decoded.name || "Delivery Partner",
                    phone: p.phone || decoded.phone || "",
                    role: "delivery_partner",
                    service_types: p.service_types || ["daily_essentials"]
                };
                return next();
            }
        } catch (_) {}
        req.user = {
            id: pid,
            partner_id: pid,
            name: decoded.name || "Delivery Partner",
            phone: decoded.phone || "",
            role: "delivery_partner",
            service_types: Array.isArray(decoded.service_types) ? decoded.service_types : ["daily_essentials"]
        };
        return next();
    }

    if (!decoded || !decoded.id) {
        return res.status(401).json({
            success: false,
            message: "Malformed authentication token payload."
        });
    }

    // Employee RBAC accounts (live suspension, permission & token_version revocation check!)
    if (decoded.is_employee) {
        try {
            const empRes = await pool.query(
                `SELECT e.id, e.employee_code, e.full_name, e.email, e.login_id, e.role_key, e.service_access,
                        e.custom_permissions, e.is_suspended, e.token_version, e.must_change_password,
                        r.permissions AS role_permissions
                 FROM employees e
                 LEFT JOIN roles r ON r.role_key = e.role_key
                 WHERE e.id = $1 LIMIT 1`,
                [Number(decoded.employee_id || decoded.id)]
            );
            const emp = empRes.rows[0];
            if (!emp || emp.is_suspended || Number(emp.token_version) !== Number(decoded.token_version || 1)) {
                return res.status(401).json({
                    success: false,
                    message: "Employee session revoked or suspended. Please sign in again."
                });
            }
            const perms = emp.role_permissions && typeof emp.role_permissions === "object" ? { ...emp.role_permissions } : {};
            if (emp.custom_permissions && typeof emp.custom_permissions === "object") {
                for (const [m, acts] of Object.entries(emp.custom_permissions)) {
                    if (Array.isArray(acts)) perms[m] = acts;
                }
            }
            req.user = {
                id: emp.id,
                employee_id: emp.id,
                employee_code: emp.employee_code,
                is_employee: true,
                name: emp.full_name,
                email: emp.email || emp.login_id,
                role: String(emp.role_key || "").toLowerCase().trim(),
                service_access: emp.service_access || "both",
                permissions: perms,
                must_change_password: Boolean(emp.must_change_password)
            };
            return next();
        } catch (err) {
            return res.status(401).json({ success: false, message: "Unable to verify employee session." });
        }
    }

    // Admin direct validation (enforces server-side rotation timestamp)
    if (decoded.role === "super_admin" || decoded.role === "admin") {
        const invalidatedAtMs = await getAdminInvalidatedAtMs();
        const issuedAtMs = decoded.iat ? decoded.iat * 1000 : 0;
        if (invalidatedAtMs > 0 && issuedAtMs < invalidatedAtMs) {
            return res.status(401).json({
                success: false,
                message: "Admin session invalidated due to security rotation. Please sign in again."
            });
        }
        req.user = {
            id: decoded.id || 1,
            name: decoded.name || "THULIRVA Super Admin",
            email: decoded.email || "admin@thulirva.com",
            phone: decoded.phone || "7904880944",
            role: decoded.role,
            service_access: "both",
            permissions: { "*": ["*"] }
        };
        return next();
    }

    // Delivery Partner special case (uses partner_id in token)
    if (decoded.partner_id || decoded.role === "delivery_partner") {
        req.user = {
            id: decoded.partner_id || decoded.id,
            partner_id: decoded.partner_id || decoded.id,
            name: decoded.name || "Delivery Partner",
            role: "delivery_partner"
        };
        return next();
    }

    // Live verification against trusted database records
    const liveUser = await fetchLiveUser(decoded.id, decoded.email);
    if (!liveUser) {
        return res.status(401).json({
            success: false,
            message: "User account not found or has been deactivated."
        });
    }

    // Attach trusted database user record (never trust client-supplied input)
    req.user = {
        id: liveUser.id,
        name: liveUser.name,
        email: liveUser.email,
        phone: liveUser.phone,
        role: String(liveUser.role || "customer").toLowerCase().trim()
    };

    next();
}

/**
 * Role-Based Access Control (RBAC) Middleware Factory
 * Protects routes by requiring one of the specified allowed roles.
 */
function requireRole(...allowedRoles) {
    const normalizedAllowed = allowedRoles.map(r => String(r).toLowerCase().trim());

    return (req, res, next) => {
        if (!req.user) {
            return res.status(401).json({
                success: false,
                message: "Authentication required."
            });
        }

        const userRole = String(req.user.role || "").toLowerCase().trim();

        // Super Admin always has full access to all admin capabilities
        if (userRole === "super_admin") {
            return next();
        }

        if (!normalizedAllowed.includes(userRole)) {
            return res.status(403).json({
                success: false,
                message: "Access Denied: You do not have permission to access this administrative resource.",
                required_roles: allowedRoles,
                your_role: req.user.role
            });
        }

        next();
    };
}

const adminOnly = requireRole("super_admin", "admin");
const superAdminOnly = requireRole("super_admin");
const customerOnly = requireRole("customer");
const partnerOnly = requireRole("delivery_partner");

function adminOrEmployee(req, res, next) {
    if (!req.user) {
        return res.status(401).json({ success: false, message: "Authentication required." });
    }
    const role = String(req.user.role || "").toLowerCase().trim();
    if (role === "super_admin" || role === "admin" || req.user.is_employee === true) {
        return next();
    }
    return res.status(403).json({
        success: false,
        message: "Access Denied: Administrative or employee account required."
    });
}

module.exports = {
    authenticateToken,
    requireRole,
    adminOnly,
    adminOrEmployee,
    superAdminOnly,
    customerOnly,
    partnerOnly,
    revokeToken,
    isTokenRevoked
};
