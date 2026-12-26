const jwt = require("jsonwebtoken");

const DEV_FALLBACK_SECRET = "thulirva_secret_key_2026";

function getJwtSecret() {
    if (process.env.JWT_SECRET && String(process.env.JWT_SECRET).trim().length >= 16) {
        return String(process.env.JWT_SECRET).trim();
    }
    if (process.env.NODE_ENV === "production") {
        console.warn("[SECURITY WARN] JWT_SECRET env var is unset or shorter than 16 chars in production.");
    }
    return process.env.JWT_SECRET || DEV_FALLBACK_SECRET;
}

function signToken(payload, options = { expiresIn: "30d" }) {
    return jwt.sign(payload, getJwtSecret(), options);
}

function verifyToken(token) {
    return jwt.verify(token, getJwtSecret());
}

module.exports = {
    getJwtSecret,
    signToken,
    verifyToken
};

