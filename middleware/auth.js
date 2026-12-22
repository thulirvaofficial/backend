const jwt = require("jsonwebtoken");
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

function revokeToken(token) {
    if (!token || typeof token !== "string") return;
    try {
        const decoded = jwt.decode(token);
        const expiresAt = decoded && decoded.exp ? decoded.exp * 1000 : Date.now() + (30 * 24 * 60 * 60 * 1000);
        REVOKED_TOKENS.set(token, expiresAt);
    } catch (_) {
        REVOKED_TOKENS.set(token, Date.now() + (24 * 60 * 60 * 1000));
    }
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
    const secret = process.env.JWT_SECRET || "thulirva_secret_key_2026";
    if (!process.env.JWT_SECRET && process.env.NODE_ENV === "production") {
        console.warn("[SECURITY WARN] JWT_SECRET env var is unset in production. Set a strong random secret immediately.");
    }
    try {
        decoded = jwt.verify(token, secret);
    } catch (_) {
        return res.status(401).json({
            success: false,
            message: "Session expired or invalid token. Please sign in again."
        });
    }

    if (!decoded || !decoded.id) {
        return res.status(401).json({
            success: false,
            message: "Malformed authentication token payload."
        });
    }

    // Admin direct validation
    if (decoded.role === "super_admin" || decoded.role === "admin") {
        req.user = {
            id: decoded.id || 1,
            name: decoded.name || "THULIRVA Super Admin",
            email: decoded.email || "admin@thulirva.com",
            phone: decoded.phone || "7904880944",
            role: decoded.role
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

module.exports = {
    authenticateToken,
    requireRole,
    adminOnly,
    superAdminOnly,
    customerOnly,
    partnerOnly,
    revokeToken,
    isTokenRevoked
};
