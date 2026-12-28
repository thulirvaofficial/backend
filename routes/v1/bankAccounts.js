const express = require("express");
const path = require("path");
const fs = require("fs");
const multer = require("multer");
const { authenticateToken } = require("../../middleware/auth");
const { hasPermission, logEmployeeAudit } = require("../../middleware/rbac");
const {
    PASSBOOKS_DIR,
    ALLOWED_PASSBOOK_EXT,
    getPassbookFilePath,
    getBankAccountById,
    getPartnerBankAccounts,
    getAllPartnerBankAccounts,
    addPartnerBankAccount,
    reviewPartnerBankAccount
} = require("../../services/bankAccountService");

const router = express.Router();

if (!fs.existsSync(PASSBOOKS_DIR)) {
    fs.mkdirSync(PASSBOOKS_DIR, { recursive: true });
}

const passbookStorage = multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, PASSBOOKS_DIR),
    filename: (req, file, cb) => {
        const pid = String(req.user?.partner_id || req.user?.id || "partner").replace(/[^a-zA-Z0-9_-]/g, "");
        const ext = path.extname(file.originalname || "").toLowerCase();
        const safeExt = ALLOWED_PASSBOOK_EXT.has(ext) ? ext : ".jpg";
        cb(null, `passbook_${pid}_${Date.now()}${safeExt}`);
    }
});

const uploadPassbook = multer({
    storage: passbookStorage,
    limits: { fileSize: 8 * 1024 * 1024 },
    fileFilter: (_req, file, cb) => {
        const ext = path.extname(file.originalname || "").toLowerCase();
        const okMime = /^(image\/(jpeg|jpg|png|webp)|application\/pdf)$/i.test(file.mimetype || "");
        if (!ALLOWED_PASSBOOK_EXT.has(ext) || !okMime) {
            return cb(new Error("Only JPG, JPEG, PNG, WebP, or PDF passbook documents are permitted."));
        }
        cb(null, true);
    }
}).single("passbook");

function requireBankAdmin(req, res, next) {
    const role = String(req.user?.role || "").toLowerCase();
    if (role === "super_admin" || role === "admin" || hasPermission(req.user, "delivery", "view") || hasPermission(req.user, "payments", "view")) {
        return next();
    }
    return res.status(403).json({ success: false, message: "Access denied: admin or delivery/finance staff required." });
}

/**
 * GET /api/v1/bank-accounts/admin/all
 */
router.get("/admin/all", authenticateToken, requireBankAdmin, async (req, res) => {
    try {
        const { status } = req.query;
        const accounts = await getAllPartnerBankAccounts({ status });
        return res.json({ success: true, count: accounts.length, accounts });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

/**
 * GET /api/v1/bank-accounts/:id/passbook
 * Authenticated document stream (owner partner or authorized admin/employee ONLY — no public URL!)
 */
router.get("/:id/passbook", authenticateToken, async (req, res) => {
    try {
        const account = await getBankAccountById(req.params.id);
        if (!account) {
            return res.status(404).json({ success: false, message: "Bank account record not found." });
        }
        const role = String(req.user?.role || "").toLowerCase();
        const isStaff = role === "super_admin" || role === "admin" || hasPermission(req.user, "delivery", "view") || hasPermission(req.user, "payments", "view");
        const callerPid = String(req.user?.partner_id || req.user?.id || "");
        if (!isStaff && callerPid !== String(account.partner_id)) {
            return res.status(403).json({ success: false, message: "Unauthorized access to bank document." });
        }
        const filePath = getPassbookFilePath(account.passbook_file || account.passbook_url);
        if (!filePath) {
            return res.status(404).json({ success: false, message: "Passbook document not found." });
        }
        res.set("Cache-Control", "no-store, private");
        return res.sendFile(filePath);
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

/**
 * POST /api/v1/bank-accounts/:id/review
 */
router.post("/:id/review", authenticateToken, requireBankAdmin, async (req, res) => {
    try {
        const accountId = req.params.id;
        const { status, reason } = req.body || {};
        const adminName = req.user?.name || req.user?.email || "Operations Admin";

        if (!status || !["APPROVED", "REJECTED"].includes(String(status).toUpperCase())) {
            return res.status(400).json({ success: false, message: "status must be 'APPROVED' or 'REJECTED'." });
        }

        const reviewed = await reviewPartnerBankAccount(accountId, String(status).toUpperCase(), reason, adminName);
        await logEmployeeAudit({
            req,
            module: "delivery",
            action: `bank_${String(status).toLowerCase()}`,
            targetId: accountId,
            reason: reason || `Bank account ${status}`
        });
        return res.json({
            success: true,
            message: `Bank account #${accountId} has been ${String(status).toUpperCase()}`,
            account: reviewed
        });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

/**
 * GET /api/v1/bank-accounts/me
 */
router.get("/me", authenticateToken, async (req, res) => {
    try {
        const partnerId = req.user?.partner_id || req.user?.id;
        if (!partnerId) {
            return res.status(401).json({ success: false, message: "Partner identity missing in token." });
        }
        const accounts = await getPartnerBankAccounts(partnerId, { mask: true });
        return res.json({ success: true, partner_id: partnerId, accounts });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

/**
 * POST /api/v1/bank-accounts/me (supports BOTH JSON base64 AND multipart/form-data 'passbook' file!)
 */
router.post("/me", authenticateToken, (req, res, next) => {
    const ct = String(req.headers["content-type"] || "");
    if (ct.includes("multipart/form-data")) {
        return uploadPassbook(req, res, (err) => {
            if (err) return res.status(400).json({ success: false, message: err.message });
            next();
        });
    }
    return next();
}, async (req, res) => {
    try {
        // Strictly bind to authenticated partner identity (never trust client-supplied partner_id!)
        const partnerId = req.user?.partner_id || req.user?.id;
        if (!partnerId || String(req.user?.role || "").toLowerCase() !== "delivery_partner") {
            return res.status(403).json({ success: false, message: "Only authenticated delivery partners can submit their bank details." });
        }

        const {
            account_holder_name,
            account_number,
            ifsc_code,
            bank_name,
            branch_name,
            account_type,
            payout_preference,
            upi_id,
            passbook_url,
            passbook_base64
        } = req.body || {};

        const newAccount = await addPartnerBankAccount({
            partner_id: partnerId,
            account_holder_name,
            account_number,
            ifsc_code,
            bank_name,
            branch_name,
            account_type: account_type || "Savings",
            payout_preference: payout_preference || "bank",
            upi_id: upi_id || "",
            passbook_url: passbook_url || null,
            passbook_base64: passbook_base64 || null,
            passbook_filename: req.file ? req.file.filename : null
        });

        return res.status(201).json({
            success: true,
            message: "Bank account submitted successfully. Verification in progress.",
            account: newAccount
        });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

/**
 * GET /api/v1/bank-accounts/partner/:partnerId (owner OR authorized admin/employee)
 */
router.get("/partner/:partnerId", authenticateToken, async (req, res) => {
    try {
        const targetId = String(req.params.partnerId || "").trim();
        const role = String(req.user?.role || "").toLowerCase();
        const isStaff = role === "super_admin" || role === "admin" || hasPermission(req.user, "delivery", "view") || hasPermission(req.user, "payments", "view");
        const callerPid = String(req.user?.partner_id || req.user?.id || "");
        if (!isStaff && callerPid !== targetId) {
            return res.status(403).json({ success: false, message: "Access denied to another partner's bank details." });
        }
        const accounts = await getPartnerBankAccounts(targetId, { mask: !isStaff });
        return res.json({ success: true, partner_id: targetId, accounts });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

/**
 * POST /api/v1/bank-accounts/:id/verify (Admin / Staff Only)
 */
router.post("/:id/verify", authenticateToken, requireBankAdmin, async (req, res) => {
    try {
        const accountId = req.params.id;
        const { is_verified = true, reason } = req.body || {};
        const adminName = req.user?.name || req.user?.email || "Operations Admin";

        const verified = await reviewPartnerBankAccount(
            accountId,
            is_verified ? "APPROVED" : "REJECTED",
            reason,
            adminName
        );
        return res.json({
            success: true,
            message: `Bank account #${accountId} marked as ${is_verified ? "APPROVED" : "REJECTED"}`,
            account: verified
        });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

module.exports = router;
