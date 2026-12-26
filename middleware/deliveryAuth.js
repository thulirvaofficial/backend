const { verifyToken } = require("../utils/jwtConfig");

/**
 * Middleware: Verify Delivery Partner JWT Token
 */
function authenticatePartner(req, res, next) {
    const authHeader = req.headers["authorization"];
    const token = authHeader && authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;

    if (!token) {
        return res.status(401).json({ success: false, message: "Authentication required. Please sign in as Delivery Partner." });
    }

    try {
        const decoded = verifyToken(token);
        if (decoded.role !== "delivery_partner" && decoded.role !== "admin" && decoded.role !== "super_admin") {
            return res.status(403).json({ success: false, message: "Access restricted to Delivery Partners." });
        }
        req.partner = decoded;
        next();
    } catch {
        return res.status(401).json({ success: false, message: "Session expired or invalid token. Please log in again." });
    }
}

module.exports = {
    authenticatePartner
};

