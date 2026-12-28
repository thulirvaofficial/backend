const fs = require("fs");
const path = require("path");
const { pool } = require("../config/database");

const DATA_DIR = path.resolve(__dirname, "..", "data");
const BANK_ACCOUNTS_FILE = path.join(DATA_DIR, "partner_bank_accounts.json");
const PASSBOOKS_DIR = path.resolve(__dirname, "..", "uploads", "passbooks");

const ALLOWED_PASSBOOK_EXT = new Set([".jpg", ".jpeg", ".png", ".webp", ".pdf"]);

function ensureDirectoryExists() {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    if (!fs.existsSync(PASSBOOKS_DIR)) fs.mkdirSync(PASSBOOKS_DIR, { recursive: true });
}

function savePassbookFromBase64(base64Data, partnerId) {
    ensureDirectoryExists();
    try {
        const mimeMatch = String(base64Data).match(/^data:(image\/(?:jpeg|jpg|png|webp)|application\/pdf);base64,/i);
        let ext = ".jpg";
        if (mimeMatch) {
            const m = mimeMatch[1].toLowerCase();
            if (m === "image/png") ext = ".png";
            else if (m === "image/webp") ext = ".webp";
            else if (m === "application/pdf") ext = ".pdf";
            else ext = ".jpg";
        }
        const safePartner = String(partnerId || "partner").replace(/[^a-zA-Z0-9_-]/g, "");
        const filename = `passbook_${safePartner}_${Date.now()}${ext}`;
        const cleanBase64 = String(base64Data).replace(/^data:[^;]+;base64,/i, "");
        const buffer = Buffer.from(cleanBase64, "base64");
        if (!buffer.length || buffer.length > 8 * 1024 * 1024) {
            throw new Error("Passbook file is empty or exceeds 8MB limit.");
        }
        const filePath = path.join(PASSBOOKS_DIR, filename);
        fs.writeFileSync(filePath, buffer);
        return filename;
    } catch (e) {
        console.warn("[PASSBOOK SAVE WARN]:", e.message);
        return null;
    }
}

function getPassbookFilePath(storedRef) {
    if (!storedRef) return null;
    const base = path.basename(String(storedRef).split("?")[0]);
    const ext = path.extname(base).toLowerCase();
    if (!ALLOWED_PASSBOOK_EXT.has(ext)) return null;
    const full = path.resolve(PASSBOOKS_DIR, base);
    if (!full.startsWith(PASSBOOKS_DIR + path.sep)) return null;
    return fs.existsSync(full) ? full : null;
}

function loadAccounts() {
    ensureDirectoryExists();
    try {
        if (fs.existsSync(BANK_ACCOUNTS_FILE)) {
            return JSON.parse(fs.readFileSync(BANK_ACCOUNTS_FILE, "utf-8"));
        }
    } catch (_) {}
    return [];
}

function saveAccounts(accounts) {
    ensureDirectoryExists();
    try {
        fs.writeFileSync(BANK_ACCOUNTS_FILE, JSON.stringify(accounts, null, 2), "utf-8");
    } catch (_) {}
}

function isValidIFSC(ifsc) {
    if (!ifsc || typeof ifsc !== "string") return false;
    return /^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc.trim().toUpperCase());
}

function attachSecurePassbookUrl(row) {
    if (!row) return row;
    const out = { ...row };
    const rawNum = String(out.account_number || "");
    if (!out.masked_account_number && rawNum) {
        out.masked_account_number = rawNum.length >= 4 ? `••••••••${rawNum.slice(-4)}` : rawNum;
    }
    // Always serve passbook through authenticated API endpoint (never public static links)
    if (out.passbook_url) {
        out.has_passbook = true;
        out.passbook_secure_url = `/api/v1/bank-accounts/${encodeURIComponent(out.id)}/passbook`;
    } else {
        out.has_passbook = false;
        out.passbook_secure_url = null;
    }
    return out;
}

function sanitizeForPartner(row) {
    const out = attachSecurePassbookUrl(row);
    out.account_number = out.masked_account_number || out.account_number;
    return out;
}

async function getBankAccountById(accountId) {
    try {
        const res = await pool.query("SELECT * FROM partner_bank_accounts WHERE id = $1 LIMIT 1", [accountId]);
        if (res.rows[0]) return attachSecurePassbookUrl(res.rows[0]);
    } catch (_) {}
    const found = loadAccounts().find(a => a.id === accountId);
    return found ? attachSecurePassbookUrl(found) : null;
}

async function getPartnerBankAccounts(partnerId, { mask = true } = {}) {
    if (!partnerId) return [];
    let rows = [];
    try {
        const res = await pool.query(
            "SELECT * FROM partner_bank_accounts WHERE partner_id = $1 ORDER BY created_at DESC",
            [partnerId]
        );
        if (res.rows.length > 0) rows = res.rows;
    } catch (_) {}

    if (!rows.length) {
        rows = loadAccounts().filter(a => a.partner_id === partnerId);
    }
    return rows.map(r => mask ? sanitizeForPartner(r) : attachSecurePassbookUrl(r));
}

async function addPartnerBankAccount({
    partner_id,
    account_holder_name,
    account_number,
    ifsc_code,
    bank_name,
    branch_name,
    account_type = "Savings",
    payout_preference = "bank",
    upi_id = "",
    passbook_url = null,
    passbook_base64 = null,
    passbook_filename = null
}) {
    if (!partner_id) {
        throw new Error("partner_id is required.");
    }
    const cleanPref = String(payout_preference || "bank").toLowerCase() === "upi" ? "upi" : "bank";
    const cleanIfsc = String(ifsc_code || "").trim().toUpperCase();
    const cleanAcc = String(account_number || "").trim().replace(/\s+/g, "");

    if (cleanPref === "bank") {
        if (!account_holder_name || !cleanAcc || !cleanIfsc) {
            throw new Error("account_holder_name, account_number, and ifsc_code are required.");
        }
        if (!isValidIFSC(cleanIfsc)) {
            throw new Error("Invalid IFSC code format. Expected e.g., HDFC0001234 or SBIN0005678.");
        }
        if (cleanAcc.length < 8 || cleanAcc.length > 20 || !/^\d+$/.test(cleanAcc)) {
            throw new Error("Invalid bank account number (must be 8-20 digits).");
        }
    } else if (!upi_id || !/^[a-zA-Z0-9.\-_]{2,49}@[a-zA-Z]{2,49}$/.test(String(upi_id).trim())) {
        throw new Error("Valid UPI ID is required.");
    }

    let resolvedPassbookRef = passbook_filename || null;
    if (!resolvedPassbookRef && passbook_base64) {
        resolvedPassbookRef = savePassbookFromBase64(passbook_base64, partner_id);
    }
    if (!resolvedPassbookRef && passbook_url) {
        resolvedPassbookRef = path.basename(String(passbook_url).split("?")[0]);
    }

    const accountId = `BANK-${Date.now()}-${Math.floor(100 + Math.random() * 900)}`;
    const storedPassbook = resolvedPassbookRef ? `/api/v1/bank-accounts/${encodeURIComponent(accountId)}/passbook` : null;

    const newAccount = {
        id: accountId,
        partner_id,
        account_holder_name: String(account_holder_name || "").trim(),
        account_number: cleanAcc,
        masked_account_number: cleanAcc ? `••••••••${cleanAcc.slice(-4)}` : "",
        ifsc_code: cleanIfsc,
        bank_name: String(bank_name || "Commercial Bank").trim(),
        branch_name: String(branch_name || "").trim(),
        account_type: String(account_type || "Savings").trim(),
        payout_preference: cleanPref,
        upi_id: String(upi_id || "").trim(),
        passbook_file: resolvedPassbookRef,
        passbook_url: resolvedPassbookRef,
        passbook_secure_url: storedPassbook,
        has_passbook: Boolean(resolvedPassbookRef),
        verification_status: "PENDING",
        rejection_reason: null,
        is_verified: false,
        is_primary: true,
        verified_at: null,
        verified_by: null,
        created_at: new Date().toISOString()
    };

    const accounts = loadAccounts();
    accounts.forEach(a => {
        if (a.partner_id === partner_id) a.is_primary = false;
    });
    accounts.unshift(newAccount);
    saveAccounts(accounts);

    try {
        await pool.query("UPDATE partner_bank_accounts SET is_primary = false WHERE partner_id = $1", [partner_id]).catch(() => {});
        await pool.query(`
            INSERT INTO partner_bank_accounts (
                id, partner_id, account_holder_name, account_number, ifsc_code,
                bank_name, branch_name, account_type, passbook_url, verification_status,
                is_verified, is_primary, upi_id, payout_preference, created_at, updated_at
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'PENDING',false,true,$10,$11,NOW(),NOW())
            ON CONFLICT (id) DO UPDATE
            SET account_holder_name=EXCLUDED.account_holder_name,
                account_number=EXCLUDED.account_number,
                ifsc_code=EXCLUDED.ifsc_code,
                bank_name=EXCLUDED.bank_name,
                branch_name=EXCLUDED.branch_name,
                account_type=EXCLUDED.account_type,
                passbook_url=COALESCE(EXCLUDED.passbook_url, partner_bank_accounts.passbook_url),
                upi_id=EXCLUDED.upi_id,
                payout_preference=EXCLUDED.payout_preference,
                verification_status='PENDING',
                is_verified=false,
                updated_at=NOW()
        `, [
            newAccount.id, partner_id, newAccount.account_holder_name, cleanAcc,
            cleanIfsc, newAccount.bank_name, newAccount.branch_name,
            newAccount.account_type, resolvedPassbookRef, newAccount.upi_id, cleanPref
        ]);
    } catch (dbErr) {
        console.warn("[BANK ACCOUNT DB WARN]:", dbErr.message);
    }

    try {
        const { emitToAdmin } = require("./socketService");
        const { emitPendingActionsUpdate } = require("../utils/priceProtection");
        emitToAdmin("partner:bank_updated", {
            partner_id,
            account_id: newAccount.id,
            account_holder_name: newAccount.account_holder_name,
            bank_name: newAccount.bank_name,
            verification_status: "PENDING",
            has_passbook: Boolean(resolvedPassbookRef)
        });
        emitPendingActionsUpdate({ domain: "bank", partner_id });
    } catch (_) {}

    return sanitizeForPartner(newAccount);
}

async function reviewPartnerBankAccount(accountId, status, rejectionReason = null, adminName = "Operations Admin") {
    let account = null;
    const accounts = loadAccounts();
    const diskAcc = accounts.find(a => a.id === accountId);

    const isApproved = status === "APPROVED" || status === true;
    const finalStatus = isApproved ? "APPROVED" : "REJECTED";
    const finalReason = isApproved ? null : (rejectionReason || "Details do not match official bank records");
    const verifiedAt = isApproved ? new Date().toISOString() : null;

    if (diskAcc) {
        diskAcc.verification_status = finalStatus;
        diskAcc.is_verified = isApproved;
        diskAcc.rejection_reason = finalReason;
        diskAcc.verified_at = verifiedAt;
        diskAcc.verified_by = adminName;
        saveAccounts(accounts);
        account = diskAcc;
    }

    try {
        const res = await pool.query(`
            UPDATE partner_bank_accounts
            SET verification_status = $1, is_verified = $2, rejection_reason = $3,
                verified_at = $4, verified_by = $5, updated_at = NOW()
            WHERE id = $6
            RETURNING *
        `, [finalStatus, isApproved, finalReason, verifiedAt, adminName, accountId]);
        if (res.rows[0]) account = res.rows[0];
    } catch (_) {}

    if (!account) throw new Error(`Bank account #${accountId} not found.`);

    try {
        const { emitToPartner } = require("./socketService");
        const { emitPendingActionsUpdate } = require("../utils/priceProtection");
        const { sendNotification } = require("./notificationService");

        emitToPartner(account.partner_id, "partner:bank_reviewed", {
            account_id: accountId,
            verification_status: finalStatus,
            is_verified: isApproved,
            rejection_reason: finalReason,
            bank_name: account.bank_name
        });
        emitPendingActionsUpdate({ domain: "bank", status: finalStatus, account_id: accountId });
        await sendNotification({
            userId: account.partner_id,
            recipientRole: "delivery_partner",
            title: isApproved ? "Bank Account Verified" : "Bank Verification Rejected",
            message: isApproved
                ? `Your ${account.bank_name || "bank"} account has been verified by Admin.`
                : `Your bank submission was rejected: ${finalReason}`,
            type: "bank_verification",
            targetId: accountId
        });
    } catch (_) {}

    return attachSecurePassbookUrl(account);
}

async function verifyPartnerBankAccount(accountId, adminName = "Operations Admin") {
    return reviewPartnerBankAccount(accountId, "APPROVED", null, adminName);
}

async function getAllPartnerBankAccounts({ status = null } = {}) {
    let rows = [];
    try {
        let sql = "SELECT * FROM partner_bank_accounts";
        const params = [];
        if (status && status !== "ALL") {
            params.push(status.toUpperCase());
            sql += ` WHERE UPPER(COALESCE(verification_status,'PENDING')) = $${params.length}`;
        }
        sql += " ORDER BY created_at DESC";
        const res = await pool.query(sql, params);
        if (res.rows && res.rows.length > 0) rows = res.rows;
    } catch (_) {}

    if (!rows.length) {
        const all = loadAccounts();
        rows = (status && status !== "ALL")
            ? all.filter(a => (a.verification_status || (a.is_verified ? "APPROVED" : "PENDING")).toUpperCase() === status.toUpperCase())
            : all;
    }
    return rows.map(attachSecurePassbookUrl);
}

module.exports = {
    PASSBOOKS_DIR,
    ALLOWED_PASSBOOK_EXT,
    getPassbookFilePath,
    getBankAccountById,
    getPartnerBankAccounts,
    getAllPartnerBankAccounts,
    addPartnerBankAccount,
    verifyPartnerBankAccount,
    reviewPartnerBankAccount,
    isValidIFSC
};
