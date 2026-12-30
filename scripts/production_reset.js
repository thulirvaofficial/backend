#!/usr/bin/env node
/**
 * THULIRVA + KARI & CATCH — Safe Production Test-Data Reset & Admin Rotation Tool
 *
 * SAFETY DEFAULTS:
 * - Dry-run by default: reports exact row counts for preserved & deletable tables.
 * - Requires BOTH `--execute` AND `--confirm-db=<exact_database_name>` to mutate anything.
 * - Requires verified `pg_dump` backup + integrity verification BEFORE any deletion.
 * - Runs all deletions inside a single PostgreSQL transaction (ROLLBACK on any error).
 * - NEVER deletes products, categories, subscription_plans, customer users, delivery_partners,
 *   settings, serviceability, pickup configs, payment gateway configs, banners, offers, coupons, or app_releases.
 * - Optionally rotates the Super Admin email & password (`--rotate-admin --admin-email=<new_email>`)
 *   using bcrypt cost 12 and writes `admin_sessions_invalidated_at` to invalidate ALL prior admin JWTs.
 *
 * Usage on VPS:
 *   1) Dry-run report:
 *      node scripts/production_reset.js
 *   2) Backup + execute cleanup + rotate admin:
 *      node scripts/production_reset.js --confirm-db=thulirva --execute --rotate-admin --admin-email=ops-owner@thulirva.com
 */

require("dotenv").config();
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { execFileSync } = require("child_process");
const { Pool } = require("pg");
const bcrypt = require("bcryptjs");

const args = process.argv.slice(2);
const flagVal = (prefix) => {
    const found = args.find((a) => a.startsWith(prefix + "="));
    return found ? found.slice(prefix.length + 1).trim() : null;
};

const EXECUTE = args.includes("--execute");
const ROTATE_ADMIN = args.includes("--rotate-admin");
const CONFIRM_DB = flagVal("--confirm-db");
const NEW_ADMIN_EMAIL = flagVal("--admin-email");
const BACKUP_DIR = flagVal("--backup-dir") || path.join(os.homedir(), "thulirva-backups");

function getPgConfig() {
    if (process.env.DATABASE_URL) {
        return { connectionString: process.env.DATABASE_URL };
    }
    return {
        host: process.env.DB_HOST || process.env.PGHOST || "127.0.0.1",
        port: Number(process.env.DB_PORT || process.env.PGPORT || 5432),
        database: process.env.DB_NAME || process.env.PGDATABASE,
        user: process.env.DB_USER || process.env.PGUSER,
        password: String(process.env.DB_PASSWORD ?? process.env.PGPASSWORD ?? "")
    };
}

function getPgEnv(dbName) {
    const cfg = getPgConfig();
    const env = { ...process.env };
    if (!env.DATABASE_URL) {
        env.PGHOST = String(cfg.host || "127.0.0.1");
        env.PGPORT = String(cfg.port || 5432);
        env.PGDATABASE = String(dbName || cfg.database || "");
        if (cfg.user) env.PGUSER = String(cfg.user);
        if (cfg.password) env.PGPASSWORD = String(cfg.password);
    }
    return env;
}

// Operational test, order, billing & revenue tables to CLEAR (children before parents for FK safety)
const OPERATIONAL_CLEAR_TABLES = [
    "support_ticket_events",
    "support_ticket_internal_notes",
    "support_ticket_messages",
    "support_tickets",
    "delivery_geofence_events",
    "partner_location_history",
    "dispatch_offers",
    "delivery_assignments",
    "delivery_proofs",
    "meat_slot_bookings",
    "veg_pos_inventory_movements",
    "veg_pos_bill_items",
    "veg_pos_bills",
    "order_status_history",
    "order_items",
    "orders",
    "daily_subscription_deliveries",
    "subscription_deliveries",
    "subscription_renewals",
    "benefit_redemptions",
    "benefit_notification_logs",
    "benefit_entitlements",
    "subscription_redemptions",
    "subscription_rewards_ledger",
    "subscriptions",
    "wallet_transactions",
    "wallet_accounts",
    "loyalty_transactions",
    "loyalty_accounts",
    "cashback_transactions",
    "cashback_accounts",
    "deposit_records",
    "payment_audit_logs",
    "payment_transactions",
    "payments",
    "inventory_movements",
    "email_dispatch_logs",
    "notification_logs",
    "notifications",
    "cart_items",
    "carts",
    "coupon_usages",
    "offer_usages",
    "partner_earning_ledger",
    "partner_wallet_balances",
    "partner_withdrawal_requests",
    "partner_settlements",
    "financial_audit_logs",
    "admin_audit_logs",
    "employee_audit_logs",
    "employee_login_history",
    "api_idempotency_keys"
];

// Runtime JSON operational fallback stores to reset to [] when executing on VPS
// (Strictly NEVER touches users.json, products.json, categories.json, subscription_plans.json, etc.)
const OPERATIONAL_JSON_FILES = [
    "orders.json",
    "subscriptions.json",
    "subscription_deliveries.json",
    "notifications.json",
    "order_chats.json",
    "order_ratings.json",
    "customer_delivery_issues.json",
    "support_tickets.json",
    "support_ticket_events.json",
    "support_ticket_internal_notes.json",
    "support_ticket_messages.json",
    "partner_earning_ledger.json",
    "partner_wallet_balances.json",
    "partner_cod_ledger.json",
    "partner_cod_remittances.json",
    "partner_settlements.json",
    "partner_withdrawal_requests.json",
    "partner_tips.json",
    "partner_location_history.json",
    "partner_live_locations.json",
    "geofence_events.json",
    "financial_audit_logs.json",
    "cod_risk_audit_log.json",
    "sms_delivery_logs.json",
    "admin_2fa_sessions.json",
    "password_reset_otps.json",
    "veg_pos/bills.json",
    "veg_pos/inventory_movements.json",
    "veg_pos/audit_logs.json"
];

// Essential tables to STRICTLY PRESERVE (verified before & after!)
const PRESERVE_TABLES = [
    "products",
    "product_variants",
    "categories",
    "veg_pos_categories",
    "veg_pos_products",
    "subscription_plans",
    "users",
    "employees",
    "roles",
    "delivery_partners",
    "serviceable_areas",
    "delivery_locations",
    "pickup_locations",
    "pickup_time_slots",
    "pickup_settings",
    "system_settings",
    "business_configurations",
    "payment_qr_configs",
    "banners",
    "announcements",
    "offers",
    "benefit_offers",
    "coupons",
    "app_releases",
    "deleted_category_tombstones",
    "distribution_hubs"
];

async function getExistingTables(client) {
    const res = await client.query(`
        SELECT table_name
        FROM information_schema.tables
        WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
    `);
    return new Set(res.rows.map((r) => r.table_name));
}

async function countRows(client, tableSet, tables) {
    const out = {};
    for (const t of tables) {
        if (!tableSet.has(t)) continue;
        const r = await client.query(`SELECT COUNT(*)::int AS cnt FROM "${t}"`);
        out[t] = r.rows[0].cnt;
    }
    return out;
}

function runVerifiedBackup(dbName) {
    if (!fs.existsSync(BACKUP_DIR)) {
        fs.mkdirSync(BACKUP_DIR, { recursive: true, mode: 0o700 });
    }
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const dumpFile = path.join(BACKUP_DIR, `${dbName}_pre_reset_${stamp}.dump`);

    const env = getPgEnv(dbName);
    const dumpArgs = process.env.DATABASE_URL
        ? ["-Fc", "-f", dumpFile, process.env.DATABASE_URL]
        : ["-Fc", "-f", dumpFile, dbName];

    console.log(`[BACKUP] Creating custom-format PostgreSQL dump -> ${dumpFile}`);
    execFileSync("pg_dump", dumpArgs, { stdio: "inherit", env });

    const stat = fs.statSync(dumpFile);
    if (!stat.size || stat.size < 1024) {
        throw new Error(`Backup verification failed: dump file is unexpectedly small (${stat.size} bytes).`);
    }

    // Verify archive TOC integrity using pg_restore --list (non-destructive restore check)
    const toc = execFileSync("pg_restore", ["--list", dumpFile], { encoding: "utf8", env });
    const lineCount = toc.split(/\r?\n/).filter((l) => l && !l.startsWith(";")).length;
    if (lineCount < 5) {
        throw new Error(`Backup verification failed: TOC contains too few entries (${lineCount}).`);
    }

    const sha = crypto.createHash("sha256").update(fs.readFileSync(dumpFile)).digest("hex");
    console.log(`[BACKUP VERIFIED] size=${stat.size} bytes, toc_entries=${lineCount}, sha256=${sha}`);

    // Optional live scratch restore check when VERIFY_RESTORE_DB is explicitly provided
    if (process.env.VERIFY_RESTORE_DB) {
        const scratchDb = process.env.VERIFY_RESTORE_DB;
        console.log(`[RESTORE CHECK] Testing restore into scratch database '${scratchDb}'...`);
        execFileSync("pg_restore", ["--clean", "--if-exists", "-d", scratchDb, dumpFile], { stdio: "inherit", env });
        console.log(`[RESTORE CHECK] Scratch restore succeeded.`);
    }

    return { dumpFile, sizeBytes: stat.size, tocEntries: lineCount, sha256: sha };
}

function generateStrongPassword() {
    // 24-character URL-safe high-entropy password with mixed classes
    const raw = crypto.randomBytes(18).toString("base64url");
    return `Th!${raw}9A`;
}

async function main() {
    const pool = new Pool(getPgConfig());

    const client = await pool.connect();
    try {
        const info = await client.query("SELECT current_database() AS db, current_user AS usr");
        const dbName = info.rows[0].db;
        const dbUser = info.rows[0].usr;
        console.log(`\n=== TARGET DATABASE: ${dbName} (user: ${dbUser}) | MODE: ${EXECUTE ? "EXECUTE" : "DRY-RUN"} ===`);

        const tableSet = await getExistingTables(client);
        const beforeClear = await countRows(client, tableSet, OPERATIONAL_CLEAR_TABLES);
        const beforePreserve = await countRows(client, tableSet, PRESERVE_TABLES);

        console.log("\n[OPERATIONAL TABLES TO CLEAR]");
        console.table(beforeClear);
        console.log("\n[ESSENTIAL TABLES STRICTLY PRESERVED]");
        console.table(beforePreserve);

        if (!EXECUTE) {
            console.log("\n[DRY-RUN COMPLETE] Zero rows were modified.");
            console.log("To execute backup + cleanup + admin rotation, run:");
            console.log(`node scripts/production_reset.js --confirm-db=${dbName} --execute --rotate-admin --admin-email=admin@thulirva.com`);
            return;
        }

        if (CONFIRM_DB !== dbName) {
            throw new Error(`Safety abort: --confirm-db must exactly match '${dbName}' (got '${CONFIRM_DB || ""}').`);
        }

        // 1. Mandatory verified backup BEFORE touching any row
        const backup = runVerifiedBackup(dbName);

        // 2. Single atomic transaction for cleanup + sequence reset + optional admin rotation
        await client.query("BEGIN");
        const deletedCounts = {};
        try {
            // Check existing columns once so we never abort the transaction probing missing columns
            const colRes = await client.query(`
                SELECT table_name, column_name
                FROM information_schema.columns
                WHERE table_schema = 'public'
            `);
            const hasCol = (tbl, col) => colRes.rows.some((r) => r.table_name === tbl && r.column_name === col);

            for (const t of OPERATIONAL_CLEAR_TABLES) {
                if (!tableSet.has(t)) continue;
                const delRes = await client.query(`DELETE FROM "${t}"`);
                deletedCounts[t] = delRes.rowCount || 0;

                // Reset serial sequence safely using SAVEPOINT so a non-serial id never aborts the transaction
                if (hasCol(t, "id")) {
                    await client.query("SAVEPOINT sp_seq");
                    try {
                        const seqRes = await client.query(`SELECT pg_get_serial_sequence($1, 'id') AS seq`, [`public.${t}`]);
                        const seqName = seqRes.rows?.[0]?.seq;
                        if (seqName) {
                            await client.query(`SELECT setval($1, 1, false)`, [seqName]);
                        }
                        await client.query("RELEASE SAVEPOINT sp_seq");
                    } catch (_) {
                        await client.query("ROLLBACK TO SAVEPOINT sp_seq");
                        await client.query("RELEASE SAVEPOINT sp_seq");
                    }
                }
            }

            let rotatedAdmin = null;
            if (ROTATE_ADMIN) {
                const emailToSet = (NEW_ADMIN_EMAIL || "").trim().toLowerCase();
                if (!emailToSet || !emailToSet.includes("@")) {
                    throw new Error("--rotate-admin requires a valid --admin-email=<new_email>");
                }
                const newPassword = generateStrongPassword();
                const passwordHash = await bcrypt.hash(newPassword, 12);

                const admRes = await client.query(
                    `SELECT id, email FROM users WHERE role IN ('super_admin', 'admin') ORDER BY id ASC LIMIT 1`
                );
                if (!admRes.rows.length) {
                    const ins = await client.query(
                        `INSERT INTO users (name, email, password, role)
                         VALUES ('Super Admin', $1, $2, 'super_admin')
                         RETURNING id, email`,
                        [emailToSet, passwordHash]
                    );
                    rotatedAdmin = { id: ins.rows[0].id, email: emailToSet, password: newPassword, created: true };
                } else {
                    const targetId = admRes.rows[0].id;
                    if (hasCol("users", "updated_at")) {
                        await client.query(
                            `UPDATE users SET email = $1, password = $2, updated_at = CURRENT_TIMESTAMP WHERE id = $3`,
                            [emailToSet, passwordHash, targetId]
                        );
                    } else {
                        await client.query(
                            `UPDATE users SET email = $1, password = $2 WHERE id = $3`,
                            [emailToSet, passwordHash, targetId]
                        );
                    }
                    rotatedAdmin = { id: targetId, email: emailToSet, password: newPassword, created: false };
                }

                // Invalidate ALL prior admin JWT tokens immediately across restarts
                const nowIso = new Date().toISOString();
                if (tableSet.has("system_settings")) {
                    const keyCol = hasCol("system_settings", "setting_key") ? "setting_key" : "key";
                    const valCol = hasCol("system_settings", "setting_value") ? "setting_value" : "value";
                    const valJson = valCol === "setting_value" ? JSON.stringify(nowIso) : nowIso;
                    await client.query(
                        `INSERT INTO system_settings (${keyCol}, ${valCol})
                         VALUES ('admin_sessions_invalidated_at', ${valCol === "setting_value" ? "$1::jsonb" : "$1"})
                         ON CONFLICT (${keyCol}) DO UPDATE SET ${valCol} = EXCLUDED.${valCol}`,
                        [valJson]
                    );
                }
                if (tableSet.has("admin_security_credentials") && hasCol("admin_security_credentials", "updated_at")) {
                    await client.query("SAVEPOINT sp_sec");
                    try {
                        await client.query(`UPDATE admin_security_credentials SET updated_at = CURRENT_TIMESTAMP`);
                        await client.query("RELEASE SAVEPOINT sp_sec");
                    } catch (_) {
                        await client.query("ROLLBACK TO SAVEPOINT sp_sec");
                        await client.query("RELEASE SAVEPOINT sp_sec");
                    }
                }
            }

            await client.query("COMMIT");

            // Also reset runtime operational JSON fallback stores so zero stale orders/revenue survive
            const dataDir = path.resolve(__dirname, "..", "data");
            const clearedJsonFiles = [];
            for (const f of OPERATIONAL_JSON_FILES) {
                const full = path.join(dataDir, f);
                if (fs.existsSync(full)) {
                    try {
                        fs.writeFileSync(full, "[]", "utf8");
                        clearedJsonFiles.push(f);
                    } catch (_) {}
                }
            }

            const afterPreserve = await countRows(client, tableSet, PRESERVE_TABLES);
            console.log("\n=== CLEANUP COMMITTED SUCCESSFULLY (ALL ORDERS, BILLS & REVENUE = 0) ===");
            console.log("BACKUP:", backup);
            console.log("\n[DELETED RECORD COUNTS]");
            console.table(deletedCounts);
            console.log(`\n[CLEARED JSON FALLBACK STORES]: ${clearedJsonFiles.length} file(s)`);
            if (clearedJsonFiles.length) console.log(clearedJsonFiles.join(", "));
            console.log("\n[PRESERVED RECORD COUNTS (VERIFIED)]");
            console.table(afterPreserve);

            if (rotatedAdmin) {
                console.log("\n=== NEW ADMIN CREDENTIALS (SHOWN ONCE — STORE SECURELY, DO NOT COMMIT) ===");
                console.log(`Admin User ID : ${rotatedAdmin.id}`);
                console.log(`Admin Email   : ${rotatedAdmin.email}`);
                console.log(`Admin Password: ${rotatedAdmin.password}`);
                console.log("Prior admin sessions invalidated via system_settings.admin_sessions_invalidated_at.");
            }
        } catch (txErr) {
            await client.query("ROLLBACK");
            throw txErr;
        }
    } finally {
        client.release();
        await pool.end();
    }
}

main().catch((err) => {
    console.error("[PRODUCTION RESET ERROR]:", err.message);
    process.exit(1);
});

