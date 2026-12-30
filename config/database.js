const { Pool } = require("pg");
require("dotenv").config();

const pool = new Pool({
    host: process.env.DB_HOST,
    port: process.env.DB_PORT,
    database: process.env.DB_NAME,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    connectionTimeoutMillis: 1500
});

let isDatabaseConnected = false;

const schemaDiagnostics = {
    initializedAt: null,
    dbConnected: false,
    initError: null,
    migrations: {},
    failedStatements: [],
    repairedStatements: 0
};

function getSchemaDiagnostics() {
    return {
        ...schemaDiagnostics,
        dbConnected: isDatabaseConnected
    };
}

function splitSqlStatements(sql) {
    const stmts = [];
    let current = "";
    let i = 0;
    let inSingle = false;
    let inDouble = false;
    let inDollar = false;
    while (i < sql.length) {
        const ch = sql[i];
        const next = sql[i + 1];
        if (!inSingle && !inDouble && !inDollar && ch === "-" && next === "-") {
            while (i < sql.length && sql[i] !== "\n") i++;
            continue;
        }
        if (!inSingle && !inDouble && !inDollar && ch === "/" && next === "*") {
            i += 2;
            while (i < sql.length && !(sql[i] === "*" && sql[i + 1] === "/")) i++;
            i += 2;
            continue;
        }
        if (!inSingle && !inDouble && ch === "$" && next === "$") {
            inDollar = !inDollar;
            current += "$$";
            i += 2;
            continue;
        }
        if (!inDollar && !inDouble && ch === "'") {
            current += ch;
            if (inSingle && next === "'") {
                current += "'";
                i += 2;
                continue;
            }
            inSingle = !inSingle;
            i++;
            continue;
        }
        if (!inDollar && !inSingle && ch === '"') {
            inDouble = !inDouble;
            current += ch;
            i++;
            continue;
        }
        if (!inSingle && !inDouble && !inDollar && ch === ";") {
            const trimmed = current.trim();
            if (trimmed) stmts.push(trimmed);
            current = "";
            i++;
            continue;
        }
        current += ch;
        i++;
    }
    const tail = current.trim();
    if (tail) stmts.push(tail);
    return stmts;
}

async function runMigrationStatements(customPool, migFile, migSql) {
    const stmts = splitSqlStatements(migSql);
    let ok = 0;
    let failed = 0;
    for (let idx = 0; idx < stmts.length; idx++) {
        const stmt = stmts[idx];
        try {
            await customPool.query(stmt);
            ok++;
            schemaDiagnostics.repairedStatements++;
        } catch (stmtErr) {
            failed++;
            const preview = stmt.replace(/\s+/g, " ").slice(0, 140);
            schemaDiagnostics.failedStatements.push({
                file: migFile,
                index: idx + 1,
                error: stmtErr.message,
                statement: preview
            });
            console.warn(`[MIGRATION STMT WARN] ${migFile} #${idx + 1}: ${stmtErr.message}`);
        }
    }
    schemaDiagnostics.migrations[migFile] = { total: stmts.length, ok, failed };
    console.log(`[+] Migration ${migFile}: ${ok}/${stmts.length} statements OK (${failed} failed)`);
}

pool.on("error", (err) => {
    isDatabaseConnected = false;
    console.error("PostgreSQL error:", err.message);
});

async function initializeDatabase() {
    schemaDiagnostics.initializedAt = new Date().toISOString();
    schemaDiagnostics.failedStatements = [];
    schemaDiagnostics.migrations = {};
    schemaDiagnostics.repairedStatements = 0;
    schemaDiagnostics.initError = null;
    try {
        await pool.query("SELECT 1;");
        isDatabaseConnected = true;
        schemaDiagnostics.dbConnected = true;

        // Ensure system_settings exists before any migration flags read/write it
        await pool.query(`
            CREATE TABLE IF NOT EXISTS system_settings (
                setting_key VARCHAR(120) PRIMARY KEY,
                setting_value JSONB,
                description TEXT,
                updated_by VARCHAR(150),
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `).catch((e) => console.warn("system_settings init warn:", e.message));

        await pool.query(`
            CREATE TABLE IF NOT EXISTS users (
                id SERIAL PRIMARY KEY,
                name VARCHAR(150) NOT NULL,
                email VARCHAR(200) UNIQUE NOT NULL,
                password VARCHAR(255) NOT NULL,
                phone VARCHAR(30),
                address TEXT,
                role VARCHAR(30) DEFAULT 'customer',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        // Ensure all required columns exist on users
        const userCols = [
            "ALTER TABLE users ADD COLUMN IF NOT EXISTS phone VARCHAR(30)",
            "ALTER TABLE users ADD COLUMN IF NOT EXISTS alternate_phone VARCHAR(30)",
            "ALTER TABLE users ADD COLUMN IF NOT EXISTS address TEXT",
            "ALTER TABLE users ADD COLUMN IF NOT EXISTS city VARCHAR(100)",
            "ALTER TABLE users ADD COLUMN IF NOT EXISTS pincode VARCHAR(20)",
            "ALTER TABLE users ADD COLUMN IF NOT EXISTS profile_photo TEXT",
            "ALTER TABLE users ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP"
        ];
        for (const sql of userCols) {
            await pool.query(sql).catch(e => console.warn("User migration warn:", e.message));
        }

        await pool.query(`
            CREATE TABLE IF NOT EXISTS categories (
                id SERIAL PRIMARY KEY,
                name VARCHAR(100) NOT NULL,
                display_name VARCHAR(150),
                emoji VARCHAR(20),
                description TEXT,
                image VARCHAR(500),
                website_image VARCHAR(500),
                mobile_image VARCHAR(500),
                is_active BOOLEAN DEFAULT true,
                display_order INTEGER DEFAULT 1,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        // Ensure category columns exist
        const catCols = [
            "ALTER TABLE categories ADD COLUMN IF NOT EXISTS slug VARCHAR(150)",
            "ALTER TABLE categories ADD COLUMN IF NOT EXISTS category_key VARCHAR(150)",
            "ALTER TABLE categories ADD COLUMN IF NOT EXISTS category_image VARCHAR(500)",
            "ALTER TABLE categories ADD COLUMN IF NOT EXISTS website_image VARCHAR(500)",
            "ALTER TABLE categories ADD COLUMN IF NOT EXISTS mobile_image VARCHAR(500)",
            "ALTER TABLE categories ADD COLUMN IF NOT EXISTS category_icon VARCHAR(50)",
            "ALTER TABLE categories ADD COLUMN IF NOT EXISTS category_description TEXT",
            "ALTER TABLE categories ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT true",
            "ALTER TABLE categories ADD COLUMN IF NOT EXISTS display_order INTEGER DEFAULT 1",
            "ALTER TABLE categories ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP"
        ];
        for (const sql of catCols) {
            await pool.query(sql).catch(e => console.warn("Category migration warn:", e.message));
        }

        // Note: Authoritative categories synchronization runs in syncAuthoritativeData() at startup.

        await pool.query(`
            CREATE TABLE IF NOT EXISTS products (
                id SERIAL PRIMARY KEY,
                name VARCHAR(200) NOT NULL,
                description TEXT,
                category_id INTEGER REFERENCES categories(id)
                    ON DELETE SET NULL,
                price NUMERIC(10,2) NOT NULL DEFAULT 0,
                compare_price NUMERIC(10,2),
                sku VARCHAR(100),
                stock INTEGER DEFAULT 0,
                weight VARCHAR(50),
                image VARCHAR(500),
                badge VARCHAR(50),
                status VARCHAR(30) DEFAULT 'active',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        // Ensure rich product content columns exist on products table
        const productCols = [
            "ALTER TABLE products ADD COLUMN IF NOT EXISTS short_description TEXT",
            "ALTER TABLE products ADD COLUMN IF NOT EXISTS feature_badges JSONB DEFAULT '[]'::jsonb",
            "ALTER TABLE products ADD COLUMN IF NOT EXISTS highlights JSONB DEFAULT '[]'::jsonb",
            "ALTER TABLE products ADD COLUMN IF NOT EXISTS ingredients JSONB DEFAULT '[]'::jsonb",
            "ALTER TABLE products ADD COLUMN IF NOT EXISTS storage_instructions TEXT",
            "ALTER TABLE products ADD COLUMN IF NOT EXISTS usage_instructions TEXT",
            "ALTER TABLE products ADD COLUMN IF NOT EXISTS nutritional_info JSONB",
            "ALTER TABLE products ADD COLUMN IF NOT EXISTS refund_policy JSONB",
            "ALTER TABLE products ADD COLUMN IF NOT EXISTS shelf_life VARCHAR(100)",
            "ALTER TABLE products ADD COLUMN IF NOT EXISTS certification VARCHAR(150)",
            "ALTER TABLE products ADD COLUMN IF NOT EXISTS seo_title VARCHAR(255)",
            "ALTER TABLE products ADD COLUMN IF NOT EXISTS seo_description TEXT",
            "ALTER TABLE products ADD COLUMN IF NOT EXISTS veg_pos_id VARCHAR(100)",
            "ALTER TABLE products ADD COLUMN IF NOT EXISTS low_stock_threshold INTEGER DEFAULT 10",
            "ALTER TABLE products ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP"
        ];
        for (const sql of productCols) {
            await pool.query(sql).catch(e => console.warn("Product migration warn:", e.message));
        }

        // Note: Authoritative products synchronization runs in syncAuthoritativeData() at startup.

        await pool.query(`
            CREATE TABLE IF NOT EXISTS addresses (
                id SERIAL PRIMARY KEY,
                user_id INTEGER REFERENCES users(id)
                    ON DELETE CASCADE,
                name VARCHAR(150),
                phone VARCHAR(30),
                address TEXT,
                city VARCHAR(100),
                state VARCHAR(100),
                pincode VARCHAR(20),
                is_default BOOLEAN DEFAULT false,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS orders (
                id SERIAL PRIMARY KEY,
                user_id INTEGER REFERENCES users(id)
                    ON DELETE SET NULL,
                customer_name VARCHAR(150),
                customer_phone VARCHAR(30),
                customer_email VARCHAR(200),
                address TEXT,
                city VARCHAR(100),
                state VARCHAR(100),
                pincode VARCHAR(20),
                subtotal NUMERIC(10,2) DEFAULT 0,
                delivery_charge NUMERIC(10,2) DEFAULT 30,
                total NUMERIC(10,2) DEFAULT 0,
                payment_method VARCHAR(100),
                payment_status VARCHAR(50) DEFAULT 'pending',
                order_status VARCHAR(50) DEFAULT 'pending',
                transaction_id VARCHAR(150),
                payment_proof TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        // Ensure all required columns exist on orders
        const orderCols = [
            "ALTER TABLE orders ADD COLUMN IF NOT EXISTS transaction_id VARCHAR(150)",
            "ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_proof TEXT",
            "ALTER TABLE orders ADD COLUMN IF NOT EXISTS verified_at TIMESTAMP",
            "ALTER TABLE orders ADD COLUMN IF NOT EXISTS verified_by VARCHAR(150)",
            "ALTER TABLE orders ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP",
            "ALTER TABLE orders ADD COLUMN IF NOT EXISTS rejection_reason TEXT",
            "ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_type VARCHAR(50) DEFAULT 'delivery'",
            "ALTER TABLE orders ADD COLUMN IF NOT EXISTS order_number VARCHAR(100)",
            "ALTER TABLE orders ADD COLUMN IF NOT EXISTS pickup_location_id INTEGER",
            "ALTER TABLE orders ADD COLUMN IF NOT EXISTS pickup_location_name VARCHAR(150)",
            "ALTER TABLE orders ADD COLUMN IF NOT EXISTS pickup_slot VARCHAR(100)",
            "ALTER TABLE orders ADD COLUMN IF NOT EXISTS coupon_code VARCHAR(50)",
            "ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount_amount NUMERIC(10,2) DEFAULT 0",
            "ALTER TABLE orders ADD COLUMN IF NOT EXISTS tip_amount NUMERIC(10,2) DEFAULT 0",
            "ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_proof TEXT",
            "ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_proof_url TEXT",
            "ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_remarks TEXT",
            "ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_latitude NUMERIC(10,6)",
            "ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_longitude NUMERIC(10,6)",
            "ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMP",
            "ALTER TABLE orders ADD COLUMN IF NOT EXISTS proof_status VARCHAR(50)",
            "ALTER TABLE orders ADD COLUMN IF NOT EXISTS partner_id VARCHAR(50)",
            "ALTER TABLE orders ADD COLUMN IF NOT EXISTS partner_name VARCHAR(150)",
            "ALTER TABLE orders ADD COLUMN IF NOT EXISTS partner_phone VARCHAR(30)",
            `CREATE TABLE IF NOT EXISTS order_status_history (
                id SERIAL PRIMARY KEY,
                order_id INTEGER REFERENCES orders(id) ON DELETE CASCADE,
                status VARCHAR(50),
                comment TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )`,
            `CREATE TABLE IF NOT EXISTS delivery_proofs (
                id SERIAL PRIMARY KEY,
                order_id VARCHAR(100),
                subscription_id VARCHAR(100),
                partner_id VARCHAR(50),
                proof_url TEXT NOT NULL,
                file_path TEXT,
                remarks TEXT,
                latitude NUMERIC(10,6),
                longitude NUMERIC(10,6),
                status VARCHAR(50) DEFAULT 'verified',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )`
        ];
        for (const sql of orderCols) {
            await pool.query(sql).catch(e => console.warn("Order migration warn:", e.message));
        }

        await pool.query(`
            CREATE TABLE IF NOT EXISTS order_items (
                id SERIAL PRIMARY KEY,
                order_id INTEGER REFERENCES orders(id)
                    ON DELETE CASCADE,
                product_id INTEGER REFERENCES products(id)
                    ON DELETE SET NULL,
                product_name VARCHAR(200),
                quantity INTEGER NOT NULL,
                price NUMERIC(10,2) NOT NULL,
                total NUMERIC(10,2) NOT NULL
            );
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS subscription_plans (
                id SERIAL PRIMARY KEY,
                product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
                product_name VARCHAR(200) NOT NULL,
                product_image VARCHAR(500),
                time_period VARCHAR(100) NOT NULL,
                frequency VARCHAR(50) DEFAULT 'Daily',
                duration_days INTEGER DEFAULT 30,
                price NUMERIC(10,2) NOT NULL,
                original_price NUMERIC(10,2),
                discount_percent INTEGER DEFAULT 0,
                description TEXT,
                badge VARCHAR(50) DEFAULT 'Popular',
                status VARCHAR(30) DEFAULT 'active',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        // Dynamic Configuration Migrations for Subscription Plans
        const planCols = [
            "ALTER TABLE subscription_plans ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT true",
            "ALTER TABLE subscription_plans ADD COLUMN IF NOT EXISTS is_archived BOOLEAN DEFAULT false",
            "ALTER TABLE subscription_plans ADD COLUMN IF NOT EXISTS quantity_config JSONB",
            "ALTER TABLE subscription_plans ADD COLUMN IF NOT EXISTS delivery_slot_config JSONB",
            "ALTER TABLE subscription_plans ADD COLUMN IF NOT EXISTS start_date_config JSONB",
            "ALTER TABLE subscription_plans ADD COLUMN IF NOT EXISTS schedule_config JSONB",
            "ALTER TABLE subscription_plans ADD COLUMN IF NOT EXISTS pricing_config JSONB",
            "ALTER TABLE subscription_plans ADD COLUMN IF NOT EXISTS delivery_instructions TEXT",
            "ALTER TABLE subscription_plans ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP"
        ];
        for (const sql of planCols) {
            await pool.query(sql).catch(e => console.warn("Plan migration warn:", e.message));
        }

        // Backfill default dynamic configurations for any existing plans missing them
        await pool.query(`
            UPDATE subscription_plans
            SET quantity_config = COALESCE(quantity_config, '{"enabled": true, "minimum": 1, "maximum": 5, "unit": "Packet", "options": [{"value": 1, "label": "1 Packet"}, {"value": 2, "label": "2 Packets"}, {"value": 3, "label": "3 Packets"}, {"value": 4, "label": "4 Packets"}], "default_quantity": 1, "custom_increments": false}'::jsonb),
                delivery_slot_config = COALESCE(delivery_slot_config, '{"enabled": true, "allow_multiple_slots": false, "default_slot": "Morning: 6:00 AM - 7:00 AM", "slots": [{"id": 1, "name": "Morning: 5:30 AM - 6:30 AM", "type": "morning", "start_time": "05:30 AM", "end_time": "06:30 AM", "is_enabled": true, "max_orders": 150}, {"id": 2, "name": "Morning: 6:00 AM - 7:00 AM", "type": "morning", "start_time": "06:00 AM", "end_time": "07:00 AM", "is_enabled": true, "max_orders": 150}, {"id": 3, "name": "Morning: 7:00 AM - 8:00 AM", "type": "morning", "start_time": "07:00 AM", "end_time": "08:00 AM", "is_enabled": true, "max_orders": 100}, {"id": 4, "name": "Evening: 5:00 PM - 6:00 PM", "type": "evening", "start_time": "05:00 PM", "end_time": "06:00 PM", "is_enabled": true, "max_orders": 100}, {"id": 5, "name": "Evening: 6:00 PM - 7:00 PM", "type": "evening", "start_time": "06:00 PM", "end_time": "07:00 PM", "is_enabled": true, "max_orders": 100}]}'::jsonb),
                start_date_config = COALESCE(start_date_config, '{"enabled": true, "allow_immediate_start": false, "allow_future_dates": true, "minimum_advance_notice_hours": 12, "maximum_advance_days": 30, "blocked_dates": []}'::jsonb),
                schedule_config = COALESCE(schedule_config, '{"enabled_schedules": ["Daily", "Alternate Days", "Twice Weekly", "Three Times Weekly", "Weekly", "Monthly"], "custom_schedule": ""}'::jsonb),
                pricing_config = COALESCE(pricing_config, jsonb_build_object('base_price', price, 'original_price', COALESCE(original_price, price), 'discount_percent', COALESCE(discount_percent, 0), 'deliveries_count', duration_days)),
                is_active = COALESCE(is_active, true),
                is_archived = COALESCE(is_archived, false)
            WHERE quantity_config IS NULL OR delivery_slot_config IS NULL;
        `).catch(() => { });

        // Note: Authoritative subscription plans synchronization runs in syncAuthoritativeData() at startup.

        // Note: Authoritative subscription plans synchronization runs in syncAuthoritativeData() at startup.

        await pool.query(`
            CREATE TABLE IF NOT EXISTS subscriptions (
                id VARCHAR(50) PRIMARY KEY,
                user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
                customer_name VARCHAR(150) NOT NULL,
                customer_phone VARCHAR(30) NOT NULL,
                customer_email VARCHAR(200),
                plan_id INTEGER REFERENCES subscription_plans(id) ON DELETE SET NULL,
                product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
                product_name VARCHAR(200) NOT NULL,
                product_image VARCHAR(500),
                time_period VARCHAR(100) NOT NULL,
                frequency VARCHAR(50) DEFAULT 'Daily',
                quantity INTEGER DEFAULT 1,
                delivery_slot VARCHAR(50) DEFAULT '6:00 AM - 7:00 AM',
                price_per_delivery NUMERIC(10,2) NOT NULL,
                total_price NUMERIC(10,2) NOT NULL,
                start_date VARCHAR(50) NOT NULL,
                address TEXT NOT NULL,
                city VARCHAR(100) DEFAULT 'Kanchipuram',
                pincode VARCHAR(20) DEFAULT '631601',
                payment_method VARCHAR(100) DEFAULT 'UPI QR (7904880944@superyes)',
                payment_status VARCHAR(50) DEFAULT 'Pending',
                status VARCHAR(50) DEFAULT 'Active',
                transaction_id VARCHAR(150),
                payment_proof TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        // Ensure all required columns exist on subscriptions
        const subCols = [
            "ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS user_id INTEGER",
            "ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS customer_name VARCHAR(150)",
            "ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS customer_phone VARCHAR(30)",
            "ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS customer_email VARCHAR(200)",
            "ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS plan_id INTEGER",
            "ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS product_id INTEGER",
            "ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS product_name VARCHAR(200)",
            "ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS product_image VARCHAR(500)",
            "ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS time_period VARCHAR(100)",
            "ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS frequency VARCHAR(50)",
            "ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS quantity INTEGER DEFAULT 1",
            "ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS delivery_slot VARCHAR(50)",
            "ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS price_per_delivery NUMERIC(10,2) DEFAULT 0",
            "ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS total_price NUMERIC(10,2) DEFAULT 0",
            "ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS start_date VARCHAR(50)",
            "ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS address TEXT",
            "ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS city VARCHAR(100)",
            "ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS pincode VARCHAR(20)",
            "ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS payment_method VARCHAR(100)",
            "ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS payment_status VARCHAR(50) DEFAULT 'Pending'",
            "ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS status VARCHAR(50) DEFAULT 'Active'",
            "ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS transaction_id VARCHAR(150)",
            "ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS payment_proof TEXT",
            "ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS duration_days INTEGER DEFAULT 30",
            "ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS expiry_date VARCHAR(50)",
            "ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS rejection_reason TEXT",
            "ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS notes TEXT",
            "ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS verified_at TIMESTAMP",
            "ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS verified_by VARCHAR(150)",
            "ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS delivery_proof TEXT",
            "ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS delivery_proof_url TEXT",
            "ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS delivery_remarks TEXT",
            "ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS delivery_latitude NUMERIC(10,6)",
            "ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS delivery_longitude NUMERIC(10,6)",
            "ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMP",
            "ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS proof_status VARCHAR(50)",
            "ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS partner_id VARCHAR(50)",
            "ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS partner_name VARCHAR(150)",
            "ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS partner_phone VARCHAR(30)",
            "ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP",
            "ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS terms_snapshot JSONB",
            "ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP"
        ];
        for (const sql of subCols) {
            await pool.query(sql).catch(e => console.warn("Subscription migration warn:", e.message));
        }

        // DELIVERY LOCATIONS TABLE
        await pool.query(`
            CREATE TABLE IF NOT EXISTS delivery_locations (
                id SERIAL PRIMARY KEY,
                name VARCHAR(100) NOT NULL UNIQUE,
                pincode VARCHAR(20),
                status VARCHAR(20) DEFAULT 'active',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        // ============================================================
        // SERVICEABLE AREAS TABLE (Central Dynamic Serviceability System)
        // ============================================================
        await pool.query(`
            CREATE TABLE IF NOT EXISTS serviceable_areas (
                id SERIAL PRIMARY KEY,
                area_name VARCHAR(150) NOT NULL,
                city VARCHAR(100) NOT NULL,
                state VARCHAR(100) DEFAULT 'Tamil Nadu',
                pincode VARCHAR(255) NOT NULL,
                boundary_type VARCHAR(50) DEFAULT 'polygon',
                boundary_coordinates JSONB,
                latitude NUMERIC(10,7) NOT NULL,
                longitude NUMERIC(10,7) NOT NULL,
                radius_meters NUMERIC(10,2) DEFAULT 5000,
                is_serviceable BOOLEAN DEFAULT true,
                is_active BOOLEAN DEFAULT true,
                delivery_charge NUMERIC(10,2) DEFAULT 0,
                minimum_order_amount NUMERIC(10,2) DEFAULT 0,
                estimated_delivery_time VARCHAR(100) DEFAULT '30-45 minutes',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        // Migration: ensure address, order, and subscription geo columns exist
        const geoCols = [
            "ALTER TABLE addresses ADD COLUMN IF NOT EXISTS street VARCHAR(255)",
            "ALTER TABLE addresses ADD COLUMN IF NOT EXISTS area VARCHAR(255)",
            "ALTER TABLE addresses ADD COLUMN IF NOT EXISTS landmark VARCHAR(255)",
            "ALTER TABLE addresses ADD COLUMN IF NOT EXISTS delivery_instructions TEXT",
            "ALTER TABLE addresses ADD COLUMN IF NOT EXISTS latitude NUMERIC(10,7)",
            "ALTER TABLE addresses ADD COLUMN IF NOT EXISTS longitude NUMERIC(10,7)",
            "ALTER TABLE addresses ADD COLUMN IF NOT EXISTS serviceable_area_id INTEGER",
            "ALTER TABLE addresses ADD COLUMN IF NOT EXISTS is_serviceable BOOLEAN DEFAULT true",
            "ALTER TABLE orders ADD COLUMN IF NOT EXISTS latitude NUMERIC(10,7)",
            "ALTER TABLE orders ADD COLUMN IF NOT EXISTS longitude NUMERIC(10,7)",
            "ALTER TABLE orders ADD COLUMN IF NOT EXISTS landmark VARCHAR(255)",
            "ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_instructions TEXT",
            "ALTER TABLE orders ADD COLUMN IF NOT EXISTS serviceable_area_id INTEGER",
            "ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS latitude NUMERIC(10,7)",
            "ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS longitude NUMERIC(10,7)",
            "ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS landmark VARCHAR(255)",
            "ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS delivery_instructions TEXT",
            "ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS serviceable_area_id INTEGER",
            // Dual-service independent delivery zone columns (Thulirva & Kari & Catch)
            "ALTER TABLE serviceable_areas ADD COLUMN IF NOT EXISTS thulirva_enabled BOOLEAN DEFAULT true",
            "ALTER TABLE serviceable_areas ADD COLUMN IF NOT EXISTS kc_enabled BOOLEAN DEFAULT true",
            "ALTER TABLE serviceable_areas ADD COLUMN IF NOT EXISTS service_status VARCHAR(30) DEFAULT 'active'",
            "ALTER TABLE serviceable_areas ADD COLUMN IF NOT EXISTS suspension_reason TEXT",
            "ALTER TABLE serviceable_areas ADD COLUMN IF NOT EXISTS thulirva_delivery_charge NUMERIC(10,2)",
            "ALTER TABLE serviceable_areas ADD COLUMN IF NOT EXISTS kc_delivery_charge NUMERIC(10,2)",
            "ALTER TABLE serviceable_areas ADD COLUMN IF NOT EXISTS thulirva_min_order NUMERIC(10,2)",
            "ALTER TABLE serviceable_areas ADD COLUMN IF NOT EXISTS kc_min_order NUMERIC(10,2)",
            "ALTER TABLE serviceable_areas ADD COLUMN IF NOT EXISTS thulirva_eta VARCHAR(100)",
            "ALTER TABLE serviceable_areas ADD COLUMN IF NOT EXISTS kc_eta VARCHAR(100)",
            "ALTER TABLE serviceable_areas ADD COLUMN IF NOT EXISTS delivery_slots JSONB",
            "ALTER TABLE serviceable_areas ADD COLUMN IF NOT EXISTS available_categories JSONB",
            "ALTER TABLE serviceable_areas ADD COLUMN IF NOT EXISTS unavailable_product_ids JSONB",
            "ALTER TABLE serviceable_areas ADD COLUMN IF NOT EXISTS kc_preorder_enabled BOOLEAN DEFAULT true",
            "ALTER TABLE serviceable_areas ADD COLUMN IF NOT EXISTS assigned_hub VARCHAR(150)",
            "ALTER TABLE delivery_partners ADD COLUMN IF NOT EXISTS assigned_zone_ids JSONB",
            "ALTER TABLE delivery_partners ADD COLUMN IF NOT EXISTS service_types JSONB"
        ];
        for (const sql of geoCols) {
            await pool.query(sql).catch(e => console.warn("Geo migration warn:", e.message));
        }

        // Seed 15 Thulirva Serviceable Areas if table is empty
        try {
            const areaCheck = await pool.query("SELECT COUNT(*) FROM serviceable_areas");
            if (Number(areaCheck.rows[0]?.count || 0) === 0) {
                const initial15 = [
                    ["Oragadam", "Chennai / Kanchipuram", "Tamil Nadu", "603109", 12.8342, 79.9575, 5000, 30, 199, "30-45 minutes"],
                    ["Padapai", "Chennai / Kanchipuram", "Tamil Nadu", "601301", 12.8988, 80.0152, 5000, 30, 199, "35-50 minutes"],
                    ["Sriperumbudur", "Kanchipuram", "Tamil Nadu", "602105", 12.9691, 79.9482, 6000, 30, 199, "30-45 minutes"],
                    ["Valasaravakkam", "Chennai", "Tamil Nadu", "600087", 13.0403, 80.1723, 4000, 0, 149, "25-35 minutes"],
                    ["Porur", "Chennai", "Tamil Nadu", "600116", 13.0382, 80.1565, 4500, 0, 149, "25-35 minutes"],
                    ["Virugambakkam", "Chennai", "Tamil Nadu", "600092", 13.0537, 80.1916, 4000, 0, 149, "20-30 minutes"],
                    ["Vadapalani", "Chennai", "Tamil Nadu", "600026", 13.0500, 80.2121, 3500, 0, 149, "20-30 minutes"],
                    ["Koyambedu", "Chennai", "Tamil Nadu", "600107", 13.0694, 80.1948, 4000, 0, 149, "25-35 minutes"],
                    ["KK Nagar", "Chennai", "Tamil Nadu", "600078", 13.0410, 80.1994, 3500, 0, 149, "20-30 minutes"],
                    ["Alapakkam", "Chennai", "Tamil Nadu", "600116", 13.0475, 80.1601, 3500, 0, 149, "25-35 minutes"],
                    ["Maduravoyal", "Chennai", "Tamil Nadu", "600095", 13.0637, 80.1661, 4000, 0, 149, "25-35 minutes"],
                    ["Anna Nagar", "Chennai", "Tamil Nadu", "600040, 600101, 600102", 13.0850, 80.2100, 4500, 0, 199, "25-40 minutes"],
                    ["T Nagar", "Chennai", "Tamil Nadu", "600017", 13.0418, 80.2341, 4000, 0, 149, "25-35 minutes"],
                    ["Velachery", "Chennai", "Tamil Nadu", "600042", 12.9800, 80.2200, 4500, 0, 149, "25-35 minutes"],
                    ["Adyar", "Chennai", "Tamil Nadu", "600020", 13.0012, 80.2565, 4500, 0, 199, "30-45 minutes"]
                ];

                for (const [name, city, state, pin, lat, lng, rad, charge, minOrd, time] of initial15) {
                    const polygon = [
                        { lat: Number((lat + 0.035).toFixed(6)), lng: Number(lng.toFixed(6)) },
                        { lat: Number((lat + 0.017).toFixed(6)), lng: Number((lng + 0.030).toFixed(6)) },
                        { lat: Number((lat - 0.017).toFixed(6)), lng: Number((lng + 0.030).toFixed(6)) },
                        { lat: Number((lat - 0.035).toFixed(6)), lng: Number(lng.toFixed(6)) },
                        { lat: Number((lat - 0.017).toFixed(6)), lng: Number((lng - 0.030).toFixed(6)) },
                        { lat: Number((lat + 0.017).toFixed(6)), lng: Number((lng - 0.030).toFixed(6)) }
                    ];

                    await pool.query(`
                        INSERT INTO serviceable_areas (
                            area_name, city, state, pincode, boundary_type, boundary_coordinates,
                            latitude, longitude, radius_meters, is_serviceable, is_active,
                            delivery_charge, minimum_order_amount, estimated_delivery_time
                        ) VALUES ($1,$2,$3,$4,'polygon',$5,$6,$7,$8,true,true,$9,$10,$11)
                    `, [name, city, state, pin, JSON.stringify(polygon), lat, lng, rad, charge, minOrd, time]);
                }
                console.log("[+] Initialized 15 default Thulirva Serviceable Areas in database");
            }

            // Ensure shared company-wide coverage default + seed missing Thiruverkadu & Padur zones
            await pool.query("ALTER TABLE serviceable_areas ALTER COLUMN kc_enabled SET DEFAULT true").catch(() => {});
            const missingZones = [
                ["Thiruverkadu", "Chennai", "Tamil Nadu", "600077", 13.0697, 80.1245, 5000, 0, 149, "25-35 minutes"],
                ["Padur", "Chennai / Kanchipuram", "Tamil Nadu", "603103", 12.7983, 80.2227, 5000, 30, 149, "25-35 minutes"]
            ];
            for (const [name, city, state, pin, lat, lng, rad, charge, minOrd, time] of missingZones) {
                const exists = await pool.query("SELECT id FROM serviceable_areas WHERE LOWER(TRIM(area_name)) = LOWER(TRIM($1)) LIMIT 1", [name]);
                if (exists.rows.length === 0) {
                    const poly = [
                        { lat: Number((lat + 0.035).toFixed(6)), lng: Number(lng.toFixed(6)) },
                        { lat: Number((lat + 0.0175).toFixed(6)), lng: Number((lng + 0.03031).toFixed(6)) },
                        { lat: Number((lat - 0.0175).toFixed(6)), lng: Number((lng + 0.03031).toFixed(6)) },
                        { lat: Number((lat - 0.035).toFixed(6)), lng: Number(lng.toFixed(6)) },
                        { lat: Number((lat - 0.0175).toFixed(6)), lng: Number((lng - 0.03031).toFixed(6)) },
                        { lat: Number((lat + 0.0175).toFixed(6)), lng: Number((lng - 0.03031).toFixed(6)) }
                    ];
                    await pool.query(`
                        INSERT INTO serviceable_areas (
                            area_name, city, state, pincode, boundary_type, boundary_coordinates,
                            latitude, longitude, radius_meters, is_serviceable, is_active, service_status,
                            thulirva_enabled, kc_enabled, delivery_charge, minimum_order_amount,
                            thulirva_delivery_charge, kc_delivery_charge, thulirva_min_order, kc_min_order,
                            estimated_delivery_time, thulirva_eta, kc_eta, kc_preorder_enabled
                        ) VALUES ($1,$2,$3,$4,'polygon',$5,$6,$7,$8,true,true,'active',true,true,$9,$10,$9,$11,$10,$10,$12,$12,'Pre-order slot delivery',true)
                    `, [name, city, state, pin, JSON.stringify(poly), lat, lng, rad, charge, minOrd, charge > 0 ? charge : 40, time]);
                    console.log(`[+] Seeded missing common delivery zone: ${name} (${pin})`);
                }
            }

            // One-time migration: align all legacy active zones to shared Thulirva & Kari & Catch geographic coverage
            const migKey = "migration_common_geo_coverage_v1";
            const migDone = await pool.query(
                "SELECT setting_value FROM system_settings WHERE setting_key = $1 LIMIT 1",
                [migKey]
            ).catch(() => ({ rows: [] }));
            if (!migDone.rows || migDone.rows.length === 0) {
                const upd = await pool.query(`
                    UPDATE serviceable_areas
                    SET thulirva_enabled = true,
                        kc_enabled = true,
                        kc_delivery_charge = COALESCE(kc_delivery_charge, CASE WHEN delivery_charge > 0 THEN delivery_charge ELSE 40 END),
                        kc_min_order = COALESCE(kc_min_order, CASE WHEN minimum_order_amount > 0 THEN minimum_order_amount ELSE 149 END),
                        kc_eta = COALESCE(kc_eta, 'Pre-order slot delivery'),
                        kc_preorder_enabled = COALESCE(kc_preorder_enabled, true),
                        updated_at = CURRENT_TIMESTAMP
                    WHERE COALESCE(service_status, 'active') = 'active'
                      AND COALESCE(is_active, true) = true
                      AND (suspension_reason IS NULL OR TRIM(suspension_reason) = '')
                `);
                await pool.query(`
                    INSERT INTO system_settings (setting_key, setting_value)
                    VALUES ($1, '"done"'::jsonb)
                    ON CONFLICT (setting_key) DO UPDATE SET setting_value = '"done"'::jsonb
                `, [migKey]).catch(() => {});
                console.log(`[+] Migrated ${upd.rowCount || 0} active zones to common Thulirva & KC geographic coverage`);
            }
        } catch (e) {
            console.warn("Serviceable areas seed warn:", e.message);
        }

        // Seed 11 delivery locations specified by the user
        const locCheck = await pool.query("SELECT COUNT(*) FROM delivery_locations");
        if (Number(locCheck.rows[0].count) === 0) {
            const locations = [
                ["Oragadam", "603109"],
                ["Padapai", "601301"],
                ["Sriperumbudur", "602105"],
                ["Valasaravakkam", "600087"],
                ["Porur", "600116"],
                ["Virugambakkam", "600092"],
                ["Vadapalani", "600026"],
                ["Koyambedu", "600107"],
                ["KK Nagar", "600078"],
                ["Alapakkam", "600116"],
                ["Maduravoyal", "600095"]
            ];
            for (const [name, pin] of locations) {
                await pool.query(
                    "INSERT INTO delivery_locations (name, pincode, status) VALUES ($1,$2,'active') ON CONFLICT (name) DO NOTHING",
                    [name, pin]
                );
            }
        }

        // ALTER ORDERS FOR PICKUP & VERIFICATION
        await pool.query(`
            ALTER TABLE orders ADD COLUMN IF NOT EXISTS order_number VARCHAR(50);
            ALTER TABLE orders ADD COLUMN IF NOT EXISTS stock_restored BOOLEAN DEFAULT false;
            ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_zone VARCHAR(100);
            ALTER TABLE orders ADD COLUMN IF NOT EXISTS coupon_code VARCHAR(50);
            ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount_amount NUMERIC(10,2) DEFAULT 0;
            ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_type VARCHAR(50) DEFAULT 'delivery';
            ALTER TABLE orders ADD COLUMN IF NOT EXISTS is_pickup BOOLEAN DEFAULT false;
            ALTER TABLE orders ADD COLUMN IF NOT EXISTS pickup_location_id INTEGER;
            ALTER TABLE orders ADD COLUMN IF NOT EXISTS pickup_location_name VARCHAR(150);
            ALTER TABLE orders ADD COLUMN IF NOT EXISTS pickup_slot VARCHAR(100);
            ALTER TABLE orders ADD COLUMN IF NOT EXISTS pickup_collected_at TIMESTAMP;
            ALTER TABLE orders ADD COLUMN IF NOT EXISTS pickup_collected_by VARCHAR(100);
            ALTER TABLE orders ADD COLUMN IF NOT EXISTS rejection_reason TEXT;
            ALTER TABLE orders ADD COLUMN IF NOT EXISTS verified_at TIMESTAMP;
            ALTER TABLE orders ADD COLUMN IF NOT EXISTS verified_by VARCHAR(100);
        `).catch(() => { });

        // Seed official default subscription plans into database if empty
        try {
            const planCheck = await pool.query("SELECT COUNT(*) FROM subscription_plans");
            if (Number(planCheck.rows[0]?.count || 0) === 0) {
                await pool.query(`
                    INSERT INTO subscription_plans (id, product_name, product_image, time_period, frequency, duration_days, price, original_price, discount_percent, description, badge, status)
                    VALUES 
                    (1, 'Fresh Cow Milk (1 Litre)', '/assets/images/products/fresh_cow_milk.jpg', 'Monthly - 1 Litre/day (30 Days)', 'Daily', 30, 2460, 2460, 0, '1 Litre fresh cow milk delivered daily morning to your doorstep for 30 days.', 'Monthly 1L', 'active'),
                    (2, 'Fresh Cow Milk (500ml)', '/assets/images/products/fresh_cow_milk.jpg', 'Monthly - 500 ml/day (30 Days)', 'Daily', 30, 1320, 1320, 0, '500 ml fresh cow milk delivered daily morning to your doorstep for 30 days.', 'Monthly 500ml', 'active'),
                    (3, 'Fresh Cow Milk (1 Litre)', '/assets/images/products/fresh_cow_milk.jpg', 'Weekly - 1 Litre/day (7 Days)', 'Daily', 7, 574, 574, 0, '1 Litre fresh cow milk delivered daily morning to your doorstep for 7 days.', 'Weekly 1L', 'active'),
                    (4, 'Fresh Cow Milk (500ml)', '/assets/images/products/fresh_cow_milk.jpg', 'Weekly - 500 ml/day (7 Days)', 'Daily', 7, 308, 308, 0, '500 ml fresh cow milk delivered daily morning to your doorstep for 7 days.', 'Weekly 500ml', 'active')
                    ON CONFLICT (id) DO NOTHING
                `);
            }
        } catch (_) { }

        // Add unique constraint on order_number if not already present
        await pool.query(`
            DO $$
            BEGIN
                IF NOT EXISTS (
                    SELECT 1 FROM pg_constraint WHERE conname = 'orders_order_number_unique'
                ) THEN
                    ALTER TABLE orders ADD CONSTRAINT orders_order_number_unique UNIQUE (order_number);
                END IF;
            END $$;
        `).catch(() => { });

        // COUPONS TABLE
        await pool.query(`
            CREATE TABLE IF NOT EXISTS coupons (
                id SERIAL PRIMARY KEY,
                code VARCHAR(50) NOT NULL UNIQUE,
                discount_type VARCHAR(20) DEFAULT 'percent',
                discount_value NUMERIC(10,2) NOT NULL DEFAULT 10,
                min_order NUMERIC(10,2) DEFAULT 0,
                max_discount NUMERIC(10,2) DEFAULT 200,
                description TEXT,
                headline VARCHAR(150),
                expiry_date VARCHAR(50) DEFAULT '2027-12-31',
                usage_limit INTEGER DEFAULT 1000,
                usage_count INTEGER DEFAULT 0,
                status VARCHAR(20) DEFAULT 'active',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        // Coupons are managed in the Admin Panel (do not auto-reseed deleted coupons on restart).

        // ANNOUNCEMENTS & NEWS TABLE
        await pool.query(`
            CREATE TABLE IF NOT EXISTS announcements (
                id SERIAL PRIMARY KEY,
                title VARCHAR(200) NOT NULL,
                message TEXT NOT NULL,
                badge VARCHAR(50) DEFAULT 'Announcement',
                target_role VARCHAR(50) DEFAULT 'all',
                is_published BOOLEAN DEFAULT true,
                created_by VARCHAR(100) DEFAULT 'Admin',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        // Seed sample announcement if empty
        const annCheck = await pool.query("SELECT COUNT(*) FROM announcements");
        if (Number(annCheck.rows[0].count) === 0) {
            await pool.query(`
                INSERT INTO announcements (title, message, badge, target_role, is_published)
                VALUES (
                    '🌾 Fresh Morning Milking Dispatched Daily',
                    'Direct from our Kanchipuram pasture farms to your doorstep every morning by 7:00 AM. 100% pure, unadulterated & chilled fresh cow milk.',
                    'Farm Update',
                    'all',
                    true
                )
            `);
        }

        // PICKUP LOCATIONS TABLE
        await pool.query(`
            CREATE TABLE IF NOT EXISTS pickup_locations (
                id SERIAL PRIMARY KEY,
                name VARCHAR(150) NOT NULL,
                address TEXT NOT NULL,
                city VARCHAR(100) DEFAULT 'Kanchipuram',
                pincode VARCHAR(20) DEFAULT '631601',
                phone VARCHAR(30) DEFAULT '+91 93606 71533',
                timings VARCHAR(100) DEFAULT '7:00 AM - 8:00 PM (All 7 Days)',
                instructions TEXT DEFAULT 'Collect directly from the farm store with order reference ID.',
                status VARCHAR(20) DEFAULT 'active',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        // Seed default THULIRVA Farm Store pickup location if empty
        const pickupLocCheck = await pool.query("SELECT COUNT(*) FROM pickup_locations");
        if (Number(pickupLocCheck.rows[0].count) === 0) {
            await pool.query(`
                INSERT INTO pickup_locations (name, address, city, pincode, phone, timings, instructions, status)
                VALUES (
                    'THULIRVA Farm Store',
                    'No 1, Mayana Salai, Thimmarajampettai',
                    'Kanchipuram',
                    '631601',
                    '+91 93606 71533',
                    '7:00 AM - 8:00 PM (All 7 Days)',
                    'Show your Order ID or registered mobile number at the farm store counter to collect.',
                    'active'
                )
            `);
        }

        // PICKUP TIME SLOTS TABLE
        await pool.query(`
            CREATE TABLE IF NOT EXISTS pickup_time_slots (
                id SERIAL PRIMARY KEY,
                location_id INTEGER REFERENCES pickup_locations(id) ON DELETE CASCADE,
                slot_time VARCHAR(100) NOT NULL,
                capacity INTEGER DEFAULT 25,
                is_active BOOLEAN DEFAULT true
            );
        `);

        const slotCheck = await pool.query("SELECT COUNT(*) FROM pickup_time_slots");
        if (Number(slotCheck.rows[0].count) === 0) {
            const slots = [
                '7:00 AM - 9:00 AM',
                '9:00 AM - 12:00 PM',
                '12:00 PM - 3:00 PM',
                '3:00 PM - 6:00 PM',
                '6:00 PM - 8:00 PM'
            ];
            for (const s of slots) {
                await pool.query(
                    "INSERT INTO pickup_time_slots (location_id, slot_time, capacity, is_active) VALUES (1, $1, 30, true)",
                    [s]
                );
            }
        }

        // BANNERS TABLE
        await pool.query(`
            CREATE TABLE IF NOT EXISTS banners (
                id SERIAL PRIMARY KEY,
                title VARCHAR(200) NOT NULL,
                description TEXT,
                image VARCHAR(500) NOT NULL,
                button_label VARCHAR(100) DEFAULT 'Shop Now',
                destination VARCHAR(200) DEFAULT '/shop',
                is_active BOOLEAN DEFAULT true,
                sort_order INTEGER DEFAULT 1,
                starts_at TIMESTAMP,
                expires_at TIMESTAMP,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        // Seed default home banner
        const bannerCheck = await pool.query("SELECT COUNT(*) FROM banners");
        if (Number(bannerCheck.rows[0].count) === 0) {
            await pool.query(`
                INSERT INTO banners (title, description, image, button_label, destination, is_active, sort_order)
                VALUES (
                    'Pure Goodness from Our Pastures',
                    'Fresh cow milk, hand-churned ghee and natural dairy directly to your doorstep.',
                    '/assets/images/home_hero_banner.jpg',
                    'Shop Now',
                    '/shop',
                    true,
                    1
                )
            `);
        }

        // OFFERS TABLE
        await pool.query(`
            CREATE TABLE IF NOT EXISTS offers (
                id SERIAL PRIMARY KEY,
                title VARCHAR(200) NOT NULL,
                description TEXT,
                code VARCHAR(50),
                discount_percent INTEGER DEFAULT 0,
                discount_amount NUMERIC(10,2) DEFAULT 0,
                banner_image VARCHAR(500),
                is_active BOOLEAN DEFAULT true,
                is_published BOOLEAN DEFAULT true,
                starts_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                expires_at TIMESTAMP,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        // Seed default initial offer
        const offerCheck = await pool.query("SELECT COUNT(*) FROM offers");
        if (Number(offerCheck.rows[0].count) === 0) {
            await pool.query(`
                INSERT INTO offers (title, description, code, discount_percent, is_active, is_published)
                VALUES (
                    'Welcome to THULIRVA Dairy!',
                    'Get 10% off on your first monthly milk subscription or farm order.',
                    'THULIRVA10',
                    10,
                    true,
                    true
                )
            `);
        }

        // ============================================================
        // PRODUCT VARIANTS TABLE (Dynamic weights, units, and prices)
        // ============================================================
        await pool.query(`
            CREATE TABLE IF NOT EXISTS product_variants (
                id SERIAL PRIMARY KEY,
                product_id INTEGER REFERENCES products(id) ON DELETE CASCADE,
                name VARCHAR(100) NOT NULL,
                weight_value VARCHAR(50),
                unit VARCHAR(20) DEFAULT 'g',
                price NUMERIC(10,2) NOT NULL DEFAULT 0,
                compare_price NUMERIC(10,2),
                stock INTEGER DEFAULT 100,
                is_default BOOLEAN DEFAULT false,
                is_active BOOLEAN DEFAULT true,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        // ALTER ORDER_ITEMS TO STORE VARIANT INFO
        await pool.query(`
            ALTER TABLE order_items ADD COLUMN IF NOT EXISTS variant_id INTEGER;
            ALTER TABLE order_items ADD COLUMN IF NOT EXISTS variant_name VARCHAR(100);
            ALTER TABLE order_items ADD COLUMN IF NOT EXISTS weight VARCHAR(50);
            ALTER TABLE order_items ADD COLUMN IF NOT EXISTS image VARCHAR(500);
        `).catch(() => { });

        // ============================================================
        // MULTI-STORE PICKUP MANAGEMENT & SETTINGS
        // ============================================================
        await pool.query(`
            CREATE TABLE IF NOT EXISTS pickup_settings (
                id SERIAL PRIMARY KEY,
                pickup_enabled BOOLEAN DEFAULT true,
                instructions TEXT DEFAULT 'Collect your packed fresh order directly from your selected THULIRVA pickup store.',
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        const pSetCheck = await pool.query("SELECT COUNT(*) FROM pickup_settings");
        if (Number(pSetCheck.rows[0].count) === 0) {
            await pool.query("INSERT INTO pickup_settings (pickup_enabled) VALUES (true)");
        }

        // Ensure 3 reference pickup stores exist
        const stores = [
            {
                name: "Thulirva Main Branch",
                address: "No 1, Mayana Salai, Thimmarajampettai",
                city: "Kanchipuram",
                pincode: "631601",
                phone: "+91 93606 71533",
                timings: "7:00 AM - 8:00 PM (All 7 Days)",
                instructions: "Show your Order ID at the main dairy dispatch counter."
            },
            {
                name: "Thulirva Anna Nagar",
                address: "Plot 42, 2nd Avenue, Near Roundtana, Anna Nagar",
                city: "Chennai",
                pincode: "600040",
                phone: "+91 79048 80944",
                timings: "6:30 AM - 9:00 PM (All 7 Days)",
                instructions: "Collect fresh morning & evening batches from customer service desk."
            },
            {
                name: "Thulirva Velachery",
                address: "No 18, Velachery Main Road, Near Vijaya Nagar Bus Stand",
                city: "Chennai",
                pincode: "600042",
                phone: "+91 79048 80944",
                timings: "6:30 AM - 9:00 PM (All 7 Days)",
                instructions: "Express collection counter available for pre-packed orders."
            }
        ];

        for (const st of stores) {
            await pool.query(`
                INSERT INTO pickup_locations (name, address, city, pincode, phone, timings, instructions, status)
                VALUES ($1, $2, $3, $4, $5, $6, $7, 'active')
                ON CONFLICT DO NOTHING
            `, [st.name, st.address, st.city, st.pincode, st.phone, st.timings, st.instructions]).catch(() => { });
        }

        // ============================================================
        // PUSH NOTIFICATIONS & DEVICE TOKENS (STRICT PARTITIONING)
        // ============================================================
        await pool.query(`
            CREATE TABLE IF NOT EXISTS device_tokens (
                id SERIAL PRIMARY KEY,
                user_id VARCHAR(100),
                token TEXT NOT NULL UNIQUE,
                device_type VARCHAR(20) DEFAULT 'android',
                role VARCHAR(50) DEFAULT 'customer',
                app_type VARCHAR(50) DEFAULT 'customer',
                device_id VARCHAR(100),
                is_active BOOLEAN DEFAULT true,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        // Migrate device_tokens to decouple user_id foreign key & ensure app_type exists
        await pool.query(`
            ALTER TABLE device_tokens DROP CONSTRAINT IF EXISTS device_tokens_user_id_fkey;
            ALTER TABLE device_tokens ALTER COLUMN user_id TYPE VARCHAR(100);
            ALTER TABLE device_tokens ADD COLUMN IF NOT EXISTS app_type VARCHAR(50) DEFAULT 'customer';
            ALTER TABLE device_tokens ADD COLUMN IF NOT EXISTS device_id VARCHAR(100);
            CREATE INDEX IF NOT EXISTS idx_device_tokens_role_active ON device_tokens(role, is_active);
            CREATE INDEX IF NOT EXISTS idx_device_tokens_app_type ON device_tokens(app_type);
        `).catch(e => console.warn("device_tokens migration warn:", e.message));

        await pool.query(`
            CREATE TABLE IF NOT EXISTS notification_logs (
                id SERIAL PRIMARY KEY,
                event VARCHAR(100),
                user_id VARCHAR(100),
                recipient_role VARCHAR(50),
                app_type VARCHAR(50),
                for_admin BOOLEAN DEFAULT false,
                title VARCHAR(255),
                message TEXT,
                target_id VARCHAR(100),
                tokens_count INTEGER DEFAULT 0,
                success_count INTEGER DEFAULT 0,
                failure_count INTEGER DEFAULT 0,
                rejection_reason TEXT,
                error_message TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            CREATE INDEX IF NOT EXISTS idx_notification_logs_event ON notification_logs(event);
            CREATE INDEX IF NOT EXISTS idx_notification_logs_role ON notification_logs(recipient_role);
        `).catch(e => console.warn("notification_logs migration warn:", e.message));

        await pool.query(`
            CREATE TABLE IF NOT EXISTS notifications (
                id SERIAL PRIMARY KEY,
                user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
                title VARCHAR(200) NOT NULL,
                message TEXT NOT NULL,
                type VARCHAR(50) DEFAULT 'order',
                target_id VARCHAR(100),
                is_read BOOLEAN DEFAULT false,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS notification_preferences (
                id SERIAL PRIMARY KEY,
                user_id INTEGER REFERENCES users(id) ON DELETE CASCADE UNIQUE,
                order_updates BOOLEAN DEFAULT true,
                offers BOOLEAN DEFAULT true,
                subscription_reminders BOOLEAN DEFAULT true,
                general_alerts BOOLEAN DEFAULT true,
                new_order_alerts BOOLEAN DEFAULT true,
                pickup_alerts BOOLEAN DEFAULT true,
                sound_enabled BOOLEAN DEFAULT true,
                vibration_enabled BOOLEAN DEFAULT true
            );
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS order_status_history (
                id SERIAL PRIMARY KEY,
                order_id INTEGER REFERENCES orders(id) ON DELETE CASCADE,
                status VARCHAR(50) NOT NULL,
                comment TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        // ============================================================
        // 7. DELIVERY PARTNER ECOSYSTEM TABLES
        // ============================================================
        await pool.query(`
            CREATE TABLE IF NOT EXISTS delivery_partners (
                id SERIAL PRIMARY KEY,
                partner_id VARCHAR(50) UNIQUE NOT NULL,
                name VARCHAR(150) NOT NULL,
                phone VARCHAR(30) UNIQUE NOT NULL,
                email VARCHAR(200),
                password VARCHAR(255) NOT NULL,
                profile_photo TEXT,
                address TEXT,
                city VARCHAR(100) DEFAULT 'Chennai',
                pincode VARCHAR(20),
                assigned_area VARCHAR(150) DEFAULT 'Chennai Central',
                vehicle_type VARCHAR(50) DEFAULT 'Scooter',
                vehicle_number VARCHAR(50) DEFAULT 'TN 21 AB 1234',
                driving_licence TEXT,
                identity_documents TEXT,
                emergency_contact VARCHAR(50),
                registration_status VARCHAR(50) DEFAULT 'pending_approval',
                rejection_reason TEXT,
                is_online BOOLEAN DEFAULT false,
                is_active BOOLEAN DEFAULT false,
                is_blocked BOOLEAN DEFAULT false,
                current_latitude NUMERIC(10,7) DEFAULT 13.0827,
                current_longitude NUMERIC(10,7) DEFAULT 80.2707,
                last_active_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                location_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                active_orders_count INTEGER DEFAULT 0,
                max_active_orders INTEGER DEFAULT 1,
                rating NUMERIC(3,2) DEFAULT 5.0,
                total_deliveries_count INTEGER DEFAULT 0,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        // Migration columns for existing databases
        const dpColumns = [
            "ALTER TABLE delivery_partners ADD COLUMN IF NOT EXISTS registration_status VARCHAR(50) DEFAULT 'pending_approval'",
            "ALTER TABLE delivery_partners ADD COLUMN IF NOT EXISTS rejection_reason TEXT",
            "ALTER TABLE delivery_partners ADD COLUMN IF NOT EXISTS city VARCHAR(100) DEFAULT 'Chennai'",
            "ALTER TABLE delivery_partners ADD COLUMN IF NOT EXISTS pincode VARCHAR(20)",
            "ALTER TABLE delivery_partners ADD COLUMN IF NOT EXISTS driving_licence TEXT",
            "ALTER TABLE delivery_partners ADD COLUMN IF NOT EXISTS identity_documents TEXT",
            "ALTER TABLE delivery_partners ADD COLUMN IF NOT EXISTS emergency_contact VARCHAR(50)",
            "ALTER TABLE delivery_partners ADD COLUMN IF NOT EXISTS last_active_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP",
            "ALTER TABLE delivery_partners ADD COLUMN IF NOT EXISTS location_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP",
            "ALTER TABLE delivery_partners ADD COLUMN IF NOT EXISTS kyc_status VARCHAR(50) DEFAULT 'pending_verification'",
            "ALTER TABLE delivery_partners ADD COLUMN IF NOT EXISTS kyc_submitted_at TIMESTAMP",
            "ALTER TABLE delivery_partners ADD COLUMN IF NOT EXISTS aadhaar_front_url TEXT",
            "ALTER TABLE delivery_partners ADD COLUMN IF NOT EXISTS aadhaar_back_url TEXT",
            "UPDATE delivery_partners SET registration_status = 'approved', is_active = true WHERE registration_status IS NULL OR registration_status = ''"
        ];
        for (const colSql of dpColumns) {
            try { await pool.query(colSql); } catch { }
        }

        await pool.query(`
            CREATE TABLE IF NOT EXISTS dispatch_offers (
                id SERIAL PRIMARY KEY,
                order_id VARCHAR(100) NOT NULL,
                subscription_id VARCHAR(100),
                delivery_type VARCHAR(50) DEFAULT 'order',
                partner_id VARCHAR(100) NOT NULL,
                status VARCHAR(50) DEFAULT 'pending',
                offer_time TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                expires_at TIMESTAMP NOT NULL,
                response_time TIMESTAMP,
                rejection_reason TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        // Migration guards for dispatch_offers
        const dispatchColMigrations = [
            "ALTER TABLE dispatch_offers ALTER COLUMN order_id TYPE VARCHAR(100)",
            "ALTER TABLE dispatch_offers ALTER COLUMN partner_id TYPE VARCHAR(100)",
            "ALTER TABLE dispatch_offers ALTER COLUMN subscription_id TYPE VARCHAR(100)",
            "CREATE INDEX IF NOT EXISTS idx_dispatch_offers_lookup ON dispatch_offers (order_id, partner_id, status)",
            "CREATE INDEX IF NOT EXISTS idx_dispatch_offers_partner_pending ON dispatch_offers (partner_id, status, expires_at)",
            "CREATE INDEX IF NOT EXISTS idx_dispatch_offers_order_active ON dispatch_offers (order_id, status)"
        ];
        for (const colSql of dispatchColMigrations) {
            try { await pool.query(colSql); } catch { }
        }

        await pool.query(`
            CREATE TABLE IF NOT EXISTS delivery_assignments (
                id SERIAL PRIMARY KEY,
                assignment_id VARCHAR(100) UNIQUE NOT NULL,
                order_id VARCHAR(100) NOT NULL,
                subscription_id VARCHAR(100),
                delivery_type VARCHAR(50) NOT NULL DEFAULT 'order',
                partner_id VARCHAR(100) NOT NULL,
                status VARCHAR(50) DEFAULT 'assigned',
                assigned_by VARCHAR(100) DEFAULT 'smart_dispatch',
                pickup_time TIMESTAMP,
                delivered_time TIMESTAMP,
                failed_reason TEXT,
                notes TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        // Migration guards for delivery_assignments
        const asgColMigrations = [
            "ALTER TABLE delivery_assignments ALTER COLUMN order_id TYPE VARCHAR(100)",
            "ALTER TABLE delivery_assignments ALTER COLUMN partner_id TYPE VARCHAR(100)",
            "ALTER TABLE delivery_assignments ALTER COLUMN assignment_id TYPE VARCHAR(100)",
            "CREATE INDEX IF NOT EXISTS idx_delivery_assignments_lookup ON delivery_assignments (order_id, partner_id, status)"
        ];
        for (const colSql of asgColMigrations) {
            try { await pool.query(colSql); } catch { }
        }

        await pool.query(`
            CREATE TABLE IF NOT EXISTS daily_subscription_deliveries (
                id SERIAL PRIMARY KEY,
                daily_id VARCHAR(50) UNIQUE NOT NULL,
                subscription_id VARCHAR(50) REFERENCES subscriptions(id) ON DELETE CASCADE,
                delivery_date DATE NOT NULL,
                partner_id VARCHAR(50) REFERENCES delivery_partners(partner_id) ON DELETE SET NULL,
                customer_name VARCHAR(150) NOT NULL,
                customer_phone VARCHAR(30) NOT NULL,
                address TEXT NOT NULL,
                product_name VARCHAR(200) NOT NULL,
                quantity INTEGER DEFAULT 1,
                delivery_slot VARCHAR(50) DEFAULT '6:00 AM - 7:00 AM',
                status VARCHAR(50) DEFAULT 'pending',
                delivered_at TIMESTAMP,
                failed_reason TEXT,
                notes TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                CONSTRAINT unique_sub_delivery_date UNIQUE (subscription_id, delivery_date)
            );
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS partner_location_history (
                id SERIAL PRIMARY KEY,
                partner_id VARCHAR(50) NOT NULL,
                latitude NUMERIC(10,7) NOT NULL,
                longitude NUMERIC(10,7) NOT NULL,
                speed NUMERIC(6,2) DEFAULT 0,
                heading NUMERIC(6,2) DEFAULT 0,
                accuracy NUMERIC(6,2) DEFAULT 0,
                recorded_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS admin_audit_logs (
                id SERIAL PRIMARY KEY,
                admin_name VARCHAR(150) DEFAULT 'Admin Operations',
                action VARCHAR(100) NOT NULL,
                details TEXT,
                ip_address VARCHAR(50),
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);
        for (const colSql of [
            "ALTER TABLE admin_audit_logs ADD COLUMN IF NOT EXISTS admin_id VARCHAR(100)",
            "ALTER TABLE admin_audit_logs ADD COLUMN IF NOT EXISTS admin_email VARCHAR(200)",
            "ALTER TABLE admin_audit_logs ADD COLUMN IF NOT EXISTS module VARCHAR(100)",
            "ALTER TABLE admin_audit_logs ADD COLUMN IF NOT EXISTS target_user_id VARCHAR(100)",
            "ALTER TABLE admin_audit_logs ADD COLUMN IF NOT EXISTS reason TEXT",
            "ALTER TABLE admin_audit_logs ADD COLUMN IF NOT EXISTS before_state JSONB",
            "ALTER TABLE admin_audit_logs ADD COLUMN IF NOT EXISTS after_state JSONB",
            "ALTER TABLE admin_audit_logs ADD COLUMN IF NOT EXISTS service_type VARCHAR(40)"
        ]) {
            await pool.query(colSql).catch(() => {});
        }

        // Financial Ledger & Wallet Balances (Integer Minor Units / Paise)
        await pool.query(`
            CREATE TABLE IF NOT EXISTS partner_wallet_balances (
                partner_id VARCHAR(50) PRIMARY KEY REFERENCES delivery_partners(partner_id) ON DELETE CASCADE,
                lifetime_earned_paise BIGINT DEFAULT 0,
                total_settled_paise BIGINT DEFAULT 0,
                available_payable_paise BIGINT DEFAULT 0,
                reserved_withdrawal_paise BIGINT DEFAULT 0,
                pending_settlement_paise BIGINT DEFAULT 0,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS partner_earning_ledger (
                id VARCHAR(100) PRIMARY KEY,
                partner_id VARCHAR(50) NOT NULL REFERENCES delivery_partners(partner_id) ON DELETE CASCADE,
                entry_type VARCHAR(50) NOT NULL,
                reference_id VARCHAR(100) NOT NULL,
                amount_paise BIGINT NOT NULL,
                description TEXT,
                is_settled BOOLEAN DEFAULT false,
                settlement_id VARCHAR(100),
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            CREATE INDEX IF NOT EXISTS idx_ledger_partner_settled ON partner_earning_ledger(partner_id, is_settled);
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS partner_withdrawal_requests (
                id VARCHAR(100) PRIMARY KEY,
                request_id VARCHAR(100) UNIQUE NOT NULL,
                partner_id VARCHAR(50) NOT NULL REFERENCES delivery_partners(partner_id) ON DELETE CASCADE,
                amount_paise BIGINT NOT NULL,
                status VARCHAR(50) DEFAULT 'pending',
                bank_account_id VARCHAR(100),
                notes TEXT,
                reviewer_notes TEXT,
                utr_number VARCHAR(100),
                requested_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                reviewed_at TIMESTAMP,
                settled_at TIMESTAMP
            );
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS partner_settlements (
                id VARCHAR(100) PRIMARY KEY,
                settlement_id VARCHAR(100) UNIQUE NOT NULL,
                partner_id VARCHAR(50) NOT NULL REFERENCES delivery_partners(partner_id) ON DELETE CASCADE,
                period_start DATE NOT NULL,
                period_end DATE NOT NULL,
                total_orders_count INT DEFAULT 0,
                total_subs_count INT DEFAULT 0,
                gross_amount_paise BIGINT NOT NULL,
                deductions_paise BIGINT DEFAULT 0,
                net_amount_paise BIGINT NOT NULL,
                payment_mode VARCHAR(100) DEFAULT 'Bank Transfer',
                utr_number VARCHAR(100),
                status VARCHAR(50) DEFAULT 'completed',
                settled_by VARCHAR(150),
                settled_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                notes TEXT
            );
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS partner_bank_accounts (
                id VARCHAR(100) PRIMARY KEY,
                partner_id VARCHAR(50) NOT NULL REFERENCES delivery_partners(partner_id) ON DELETE CASCADE,
                account_holder_name VARCHAR(150) NOT NULL,
                account_number VARCHAR(50) NOT NULL,
                ifsc_code VARCHAR(20) NOT NULL,
                bank_name VARCHAR(150) DEFAULT 'Bank',
                branch_name VARCHAR(150),
                passbook_url TEXT,
                is_verified BOOLEAN DEFAULT false,
                is_primary BOOLEAN DEFAULT true,
                verified_at TIMESTAMP,
                verified_by VARCHAR(150),
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS partner_kyc_history (
                id SERIAL PRIMARY KEY,
                partner_id VARCHAR(50) NOT NULL,
                status VARCHAR(50) NOT NULL,
                rejection_reason TEXT,
                notes TEXT,
                changed_by VARCHAR(150),
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS financial_audit_logs (
                id SERIAL PRIMARY KEY,
                action VARCHAR(100) NOT NULL,
                partner_id VARCHAR(50) NOT NULL,
                admin_name VARCHAR(150) DEFAULT 'System',
                amount_paise BIGINT DEFAULT 0,
                before_balance_paise BIGINT DEFAULT 0,
                after_balance_paise BIGINT DEFAULT 0,
                notes TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS distribution_hubs (
                id SERIAL PRIMARY KEY,
                code VARCHAR(50) UNIQUE NOT NULL,
                name VARCHAR(150) NOT NULL,
                address TEXT NOT NULL,
                city VARCHAR(100) DEFAULT 'Chennai',
                state VARCHAR(100) DEFAULT 'Tamil Nadu',
                pincode VARCHAR(20) NOT NULL,
                latitude NUMERIC(10,7) NOT NULL,
                longitude NUMERIC(10,7) NOT NULL,
                contact_phone VARCHAR(30),
                is_active BOOLEAN DEFAULT true,
                serviceable_radius_km INT DEFAULT 15,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS api_idempotency_keys (
                key VARCHAR(255) PRIMARY KEY,
                response_code INT NOT NULL,
                response_body TEXT NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        // Business Configurations Table
        await pool.query(`
            CREATE TABLE IF NOT EXISTS business_configurations (
                id VARCHAR(50) PRIMARY KEY DEFAULT 'main',
                delivery_charges_enabled BOOLEAN DEFAULT true,
                fixed_delivery_charge NUMERIC(10,2) DEFAULT 30.00,
                free_delivery_threshold NUMERIC(10,2) DEFAULT 299.00,
                distance_charges_enabled BOOLEAN DEFAULT false,
                distance_base_km NUMERIC(10,2) DEFAULT 5.0,
                distance_rate_per_km NUMERIC(10,2) DEFAULT 10.0,
                zone_charges JSONB DEFAULT '{}'::jsonb,
                delivery_mode VARCHAR(50) DEFAULT 'morning_evening',
                morning_start_time VARCHAR(20) DEFAULT '06:00 AM',
                morning_end_time VARCHAR(20) DEFAULT '10:00 AM',
                evening_start_time VARCHAR(20) DEFAULT '04:00 PM',
                evening_end_time VARCHAR(20) DEFAULT '08:00 PM',
                holidays JSONB DEFAULT '[]'::jsonb,
                closure_reason TEXT DEFAULT 'Deliveries are temporarily paused for maintenance.',
                geofence_radius_meters INT DEFAULT 100,
                geofence_notifications_enabled BOOLEAN DEFAULT true,
                geofence_alert_title VARCHAR(200) DEFAULT 'Your Thulirva Delivery Partner Has Arrived!',
                geofence_alert_message TEXT DEFAULT 'Your Thulirva delivery partner has arrived near your location!',
                delivery_launch_date VARCHAR(50) DEFAULT '2026-11-25',
                advance_ordering_enabled BOOLEAN DEFAULT true,
                first_delivery_date VARCHAR(50) DEFAULT '2026-11-25',
                zone_launch_dates JSONB DEFAULT '{}'::jsonb,
                launch_banner_enabled BOOLEAN DEFAULT true,
                launch_banner_headline TEXT DEFAULT 'Freshness delivered to your doorstep! Order now.',
                launch_banner_subtitle TEXT DEFAULT 'Pure organic milk and farm-fresh essentials.',
                launch_banner_bg_color VARCHAR(30) DEFAULT '#1B4332',
                launch_banner_image_url TEXT DEFAULT '',
                zone_banners JSONB DEFAULT '{}'::jsonb,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_by VARCHAR(150) DEFAULT 'Super Admin'
            );
        `);

        // Payment QR Configurations Table
        await pool.query(`
            CREATE TABLE IF NOT EXISTS payment_qr_configs (
                id SERIAL PRIMARY KEY,
                upi_id VARCHAR(150) NOT NULL DEFAULT '7904880944@superyes',
                merchant_name VARCHAR(200) DEFAULT 'THULIRVA ORGANICS',
                qr_image_url TEXT NOT NULL,
                is_active BOOLEAN DEFAULT true,
                version INT DEFAULT 1,
                notes TEXT,
                created_by VARCHAR(150) DEFAULT 'Super Admin',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        // Admin Security Credentials Table (for Dedicated Payment QR Password)
        await pool.query(`
            CREATE TABLE IF NOT EXISTS admin_security_credentials (
                id SERIAL PRIMARY KEY,
                credential_type VARCHAR(100) UNIQUE NOT NULL,
                password_hash VARCHAR(255) NOT NULL,
                failed_attempts INT DEFAULT 0,
                locked_until TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_by VARCHAR(150) DEFAULT 'Super Admin'
            );
        `);

        // Delivery Geofence Arrival Events Table
        await pool.query(`
            CREATE TABLE IF NOT EXISTS delivery_geofence_events (
                id SERIAL PRIMARY KEY,
                order_id VARCHAR(100) NOT NULL,
                delivery_type VARCHAR(50) DEFAULT 'order',
                partner_id VARCHAR(100) NOT NULL,
                user_id VARCHAR(100),
                distance_meters NUMERIC(10,2) NOT NULL,
                partner_lat NUMERIC(10,7) NOT NULL,
                partner_lng NUMERIC(10,7) NOT NULL,
                customer_lat NUMERIC(10,7) NOT NULL,
                customer_lng NUMERIC(10,7) NOT NULL,
                notified_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                notification_sent BOOLEAN DEFAULT true
            );
        `);

        // Customer Care & Support System Tables
        await pool.query(`
            CREATE TABLE IF NOT EXISTS support_tickets (
                id SERIAL PRIMARY KEY,
                ticket_number VARCHAR(50) UNIQUE NOT NULL,
                user_id VARCHAR(100) NOT NULL,
                user_name VARCHAR(150),
                user_phone VARCHAR(50),
                user_email VARCHAR(200),
                user_type VARCHAR(50) NOT NULL,
                category VARCHAR(100) NOT NULL,
                subject VARCHAR(255) NOT NULL,
                description TEXT NOT NULL,
                order_id VARCHAR(100),
                priority VARCHAR(50) DEFAULT 'NORMAL',
                status VARCHAR(50) DEFAULT 'OPEN',
                assigned_admin_id VARCHAR(100),
                assigned_admin_name VARCHAR(150),
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                resolved_at TIMESTAMP,
                closed_at TIMESTAMP
            );
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS support_ticket_messages (
                id SERIAL PRIMARY KEY,
                ticket_id VARCHAR(50) NOT NULL,
                ticket_number VARCHAR(50),
                sender_id VARCHAR(100) NOT NULL,
                sender_name VARCHAR(150),
                sender_role VARCHAR(50) NOT NULL,
                message TEXT NOT NULL,
                attachment_url TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                read_at TIMESTAMP
            );
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS support_ticket_internal_notes (
                id SERIAL PRIMARY KEY,
                ticket_id VARCHAR(50) NOT NULL,
                admin_id VARCHAR(100) NOT NULL,
                admin_name VARCHAR(150),
                note TEXT NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS support_ticket_events (
                id SERIAL PRIMARY KEY,
                ticket_id VARCHAR(50) NOT NULL,
                event_type VARCHAR(100) NOT NULL,
                actor_id VARCHAR(100) NOT NULL,
                actor_name VARCHAR(150),
                actor_role VARCHAR(50) NOT NULL,
                event_data JSONB,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        const supportIndexes = [
            "CREATE INDEX IF NOT EXISTS idx_support_tickets_user ON support_tickets (user_id, user_type)",
            "CREATE INDEX IF NOT EXISTS idx_support_tickets_status ON support_tickets (status)",
            "CREATE INDEX IF NOT EXISTS idx_support_tickets_order ON support_tickets (order_id)",
            "CREATE INDEX IF NOT EXISTS idx_support_tickets_created ON support_tickets (created_at DESC)",
            "CREATE INDEX IF NOT EXISTS idx_support_messages_ticket ON support_ticket_messages (ticket_id, created_at ASC)",
            "CREATE INDEX IF NOT EXISTS idx_support_notes_ticket ON support_ticket_internal_notes (ticket_id, created_at ASC)",
            "CREATE INDEX IF NOT EXISTS idx_support_events_ticket ON support_ticket_events (ticket_id, created_at ASC)"
        ];
        for (const idxSql of supportIndexes) {
            try { await pool.query(idxSql); } catch { }
        }

        // Customer App Releases Table & Indexes
        await pool.query(`
            CREATE TABLE IF NOT EXISTS app_releases (
                id SERIAL PRIMARY KEY,
                release_id VARCHAR(100) UNIQUE NOT NULL,
                version VARCHAR(50) NOT NULL,
                version_code INTEGER NOT NULL,
                release_title VARCHAR(255) NOT NULL,
                release_notes TEXT,
                release_date TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                apk_path VARCHAR(255) NOT NULL,
                apk_filename VARCHAR(255) NOT NULL,
                file_size_bytes BIGINT NOT NULL,
                file_size_formatted VARCHAR(50) NOT NULL,
                checksum_sha256 VARCHAR(64) NOT NULL,
                min_supported_version VARCHAR(50) DEFAULT '1.0.0',
                is_mandatory BOOLEAN DEFAULT false,
                status VARCHAR(20) DEFAULT 'draft',
                download_count INTEGER DEFAULT 0,
                uploaded_by VARCHAR(150),
                published_at TIMESTAMP,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        const releaseIndexes = [
            "CREATE INDEX IF NOT EXISTS idx_app_releases_status ON app_releases (status)",
            "CREATE INDEX IF NOT EXISTS idx_app_releases_version_code ON app_releases (version_code)",
            "CREATE INDEX IF NOT EXISTS idx_app_releases_created ON app_releases (created_at DESC)"
        ];
        for (const idxSql of releaseIndexes) {
            try { await pool.query(idxSql); } catch { }
        }

        // Run every migration statement independently so one warning never rolls back an entire migration
        const fsMig = require("fs");
        const pathMig = require("path");
        const migrationFiles = [
            "002_create_ai_loyalty_wallet_tables.sql",
            "003_market_fresh_prepaid_pickup.sql",
            "004_dual_service_ecosystem.sql",
            "005_ecosystem_transformation.sql",
            "006_ecosystem_repair.sql",
            "007_master_dual_service_repair.sql",
            "008_master_system_upgrade.sql",
            "009_fix_branding_and_kc_product_images.sql",
            "010_out_of_stock_control.sql",
            "011_subscription_benefits_system.sql",
            "012_multi_app_distribution.sql"
        ];
        for (const migFile of migrationFiles) {
            try {
                const migPath = pathMig.resolve(__dirname, "..", "migrations", migFile);
                if (fsMig.existsSync(migPath)) {
                    const migSql = fsMig.readFileSync(migPath, "utf-8");
                    await runMigrationStatements(pool, migFile, migSql);
                }
            } catch (migErr) {
                schemaDiagnostics.migrations[migFile] = { error: migErr.message };
                console.warn(`[MIGRATION WARN] ${migFile}:`, migErr.message);
            }
        }

        // Seed dual-service defaults (Meat & Seafood config/slots, Eggs & Meat categories, branding cleanup)
        await seedDualServiceDefaults(pool);

        // Ensure delivery_partners table exists without injecting fake mock data
        console.log("[+] Database tables ready");
        const extraIndexes = [
            "CREATE INDEX IF NOT EXISTS idx_products_category_status ON products (category_id, status)",
            "CREATE INDEX IF NOT EXISTS idx_orders_user_created ON orders (user_id, created_at DESC)",
            "CREATE INDEX IF NOT EXISTS idx_orders_pickup_lookup ON orders (delivery_type, pickup_location_id, order_status)",
            "CREATE INDEX IF NOT EXISTS idx_notifications_user_read ON notifications (user_id, is_read, created_at DESC)"
        ];
        for (const sql of extraIndexes) {
            await pool.query(sql).catch(() => {});
        }

        await syncAuthoritativeData(pool);
    } catch (error) {
        isDatabaseConnected = false;
        schemaDiagnostics.dbConnected = false;
        schemaDiagnostics.initError = error.message;
        console.error("[DATABASE ERROR]", error.message);
        // Always attempt additive migration 006 even if an earlier startup step threw
        try {
            const fsFallback = require("fs");
            const pathFallback = require("path");
            const p006 = pathFallback.resolve(__dirname, "..", "migrations", "006_ecosystem_repair.sql");
            if (fsFallback.existsSync(p006)) {
                await runMigrationStatements(pool, "006_ecosystem_repair.sql", fsFallback.readFileSync(p006, "utf-8"));
                isDatabaseConnected = true;
                schemaDiagnostics.dbConnected = true;
            }
            const p007 = pathFallback.resolve(__dirname, "..", "migrations", "007_master_dual_service_repair.sql");
            if (fsFallback.existsSync(p007)) {
                await runMigrationStatements(pool, "007_master_dual_service_repair.sql", fsFallback.readFileSync(p007, "utf-8"));
            }
            const p008 = pathFallback.resolve(__dirname, "..", "migrations", "008_master_system_upgrade.sql");
            if (fsFallback.existsSync(p008)) {
                await runMigrationStatements(pool, "008_master_system_upgrade.sql", fsFallback.readFileSync(p008, "utf-8"));
            }
            const p009 = pathFallback.resolve(__dirname, "..", "migrations", "009_fix_branding_and_kc_product_images.sql");
            if (fsFallback.existsSync(p009)) {
                await runMigrationStatements(pool, "009_fix_branding_and_kc_product_images.sql", fsFallback.readFileSync(p009, "utf-8"));
            }
            const p010 = pathFallback.resolve(__dirname, "..", "migrations", "010_out_of_stock_control.sql");
            if (fsFallback.existsSync(p010)) {
                await runMigrationStatements(pool, "010_out_of_stock_control.sql", fsFallback.readFileSync(p010, "utf-8"));
            }
            const p011 = pathFallback.resolve(__dirname, "..", "migrations", "011_subscription_benefits_system.sql");
            if (fsFallback.existsSync(p011)) {
                await runMigrationStatements(pool, "011_subscription_benefits_system.sql", fsFallback.readFileSync(p011, "utf-8"));
            }
            const p012 = pathFallback.resolve(__dirname, "..", "migrations", "012_multi_app_distribution.sql");
            if (fsFallback.existsSync(p012)) {
                await runMigrationStatements(pool, "012_multi_app_distribution.sql", fsFallback.readFileSync(p012, "utf-8"));
            }
            await seedDualServiceDefaults(pool);
        } catch (fErr) {
            schemaDiagnostics.failedStatements.push({ file: "006_fallback", index: 0, error: fErr.message, statement: "fallback" });
        }
    }
}

async function syncAuthoritativeData(customPool = pool) {
    const stats = { categories: 0, products: 0, plans: 0 };
    try {
        const fs = require("fs");
        const path = require("path");

        // 1. Seed Categories from categories.json ONLY when categories table is empty
        // Never overwrite or resurrect admin-edited/deleted categories on restart.
        const catCountRes = await customPool.query("SELECT COUNT(*)::int AS cnt FROM categories").catch(() => ({ rows: [{ cnt: 0 }] }));
        const existingCatCount = catCountRes.rows?.[0]?.cnt || 0;
        const catFile = path.resolve(__dirname, "..", "data", "categories.json");
        if (existingCatCount === 0 && fs.existsSync(catFile)) {
            const rawCats = fs.readFileSync(catFile, "utf-8");
            const cats = JSON.parse(rawCats);
            for (const c of cats) {
                try {
                    await customPool.query(`
                        INSERT INTO categories (
                            id, name, display_name, emoji, category_icon, description,
                            category_description, image, category_image, website_image,
                            mobile_image, slug, category_key, is_active, display_order, updated_at
                        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, CURRENT_TIMESTAMP)
                        ON CONFLICT (id) DO NOTHING
                    `, [
                        c.id,
                        c.name || c.category_name,
                        c.display_name || c.displayName || c.name,
                        c.emoji || c.category_icon || "🥛",
                        c.category_icon || c.emoji || "🥛",
                        c.description || c.category_description || null,
                        c.category_description || c.description || null,
                        c.image || c.category_image || null,
                        c.category_image || c.image || null,
                        c.website_image || c.image || null,
                        c.mobile_image || c.image || null,
                        c.slug || c.category_key || c.name.toLowerCase(),
                        c.category_key || c.slug || c.name.toLowerCase(),
                        c.is_active !== false,
                        c.display_order || c.id || 1
                    ]);
                    stats.categories++;
                } catch (catErr) {
                    console.warn(`[SYNC CATEGORY WARN] ${c.name}:`, catErr.message);
                }
            }
        }
        await customPool.query("SELECT setval('categories_id_seq', (SELECT GREATEST(MAX(id), 1) FROM categories))").catch(() => {});

        // 2. Ensure Protected Products (Milk id=1,2; Ghee id=3; Paneer id=4) exist intact
        const prodFile = path.resolve(__dirname, "..", "data", "products.json");
        if (fs.existsSync(prodFile)) {
            const rawProds = fs.readFileSync(prodFile, "utf-8");
            const prods = JSON.parse(rawProds);
            const protectedIds = new Set([1, 2, 3, 4]);
            for (const p of prods.filter(item => protectedIds.has(Number(item.id)))) {
                try {
                    await customPool.query(`
                        INSERT INTO products (id, name, description, category_id, price, compare_price, sku, stock, weight, image, badge, status)
                        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'active')
                        ON CONFLICT (id) DO NOTHING
                    `, [
                        p.id, p.name, p.description || "", p.category_id, p.price,
                        p.compare_price || null, p.sku || `SKU-${p.id}`, p.stock !== undefined ? p.stock : 100,
                        p.weight || "1 Unit", p.image || null, p.badge || null
                    ]);
                    stats.products++;
                } catch (_) {}
            }
            await customPool.query("SELECT setval('products_id_seq', (SELECT GREATEST(MAX(id), 1) FROM products))").catch(() => {});
        }

        // 3. Sync Subscription Plans from subscription_plans.json
        const planFile = path.resolve(__dirname, "..", "data", "subscription_plans.json");
        if (fs.existsSync(planFile)) {
            const rawPlans = fs.readFileSync(planFile, "utf-8");
            const plans = JSON.parse(rawPlans);
            const activePlanIds = [];
            for (const pl of plans) {
                try {
                    activePlanIds.push(pl.id);
                    await customPool.query(`
                        INSERT INTO subscription_plans (
                            id, product_id, product_name, product_image, time_period, frequency,
                            duration_days, price, original_price, discount_percent, description,
                            badge, status, is_active, is_archived, quantity_config, delivery_slot_config,
                            start_date_config, schedule_config, pricing_config, updated_at
                        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16::jsonb, $17::jsonb, $18::jsonb, $19::jsonb, $20::jsonb, CURRENT_TIMESTAMP)
                        ON CONFLICT (id) DO UPDATE SET
                            product_id = EXCLUDED.product_id,
                            product_name = EXCLUDED.product_name,
                            product_image = EXCLUDED.product_image,
                            time_period = EXCLUDED.time_period,
                            frequency = EXCLUDED.frequency,
                            duration_days = EXCLUDED.duration_days,
                            price = EXCLUDED.price,
                            original_price = EXCLUDED.original_price,
                            discount_percent = EXCLUDED.discount_percent,
                            description = EXCLUDED.description,
                            badge = EXCLUDED.badge,
                            status = EXCLUDED.status,
                            is_active = EXCLUDED.is_active,
                            is_archived = EXCLUDED.is_archived,
                            quantity_config = COALESCE(EXCLUDED.quantity_config, subscription_plans.quantity_config),
                            delivery_slot_config = COALESCE(EXCLUDED.delivery_slot_config, subscription_plans.delivery_slot_config),
                            start_date_config = COALESCE(EXCLUDED.start_date_config, subscription_plans.start_date_config),
                            schedule_config = COALESCE(EXCLUDED.schedule_config, subscription_plans.schedule_config),
                            pricing_config = COALESCE(EXCLUDED.pricing_config, subscription_plans.pricing_config),
                            updated_at = CURRENT_TIMESTAMP
                    `, [
                        pl.id,
                        pl.product_id,
                        pl.product_name,
                        pl.product_image,
                        pl.time_period,
                        pl.frequency,
                        pl.duration_days || 30,
                        pl.price,
                        pl.original_price || pl.price,
                        pl.discount_percent || 0,
                        pl.description || "",
                        pl.badge || "Popular",
                        pl.status || "active",
                        pl.is_active !== false,
                        pl.is_archived === true,
                        pl.quantity_config ? JSON.stringify(pl.quantity_config) : JSON.stringify({ enabled: true, minimum: 1, maximum: 5, unit: "Packet" }),
                        pl.delivery_slot_config ? JSON.stringify(pl.delivery_slot_config) : JSON.stringify({ enabled: true, slots: [] }),
                        pl.start_date_config ? JSON.stringify(pl.start_date_config) : JSON.stringify({ enabled: true, allow_immediate_start: false, allow_future_dates: true }),
                        pl.schedule_config ? JSON.stringify(pl.schedule_config) : JSON.stringify({ enabled_schedules: ["Daily", "Weekly", "Monthly"] }),
                        pl.pricing_config ? JSON.stringify(pl.pricing_config) : JSON.stringify({ base_price: pl.price })
                    ]);
                    stats.plans++;
                } catch (planErr) {
                    console.warn(`[SYNC PLAN WARN] ${pl.product_name} (id ${pl.id}):`, planErr.message);
                }
            }
            if (activePlanIds.length > 0) {
                await customPool.query(`UPDATE subscription_plans SET is_archived = true, is_active = false, status = 'archived' WHERE id NOT IN (${activePlanIds.join(",")})`).catch(() => {});
            }
            await customPool.query("SELECT setval('subscription_plans_id_seq', (SELECT GREATEST(MAX(id), 1) FROM subscription_plans))").catch(() => {});
        }

        // 4. Remove any unwanted auto-synced Veg POS / dummy seeded products from catalog DB
        // Preserves Market Fresh, Oyster Mushroom, Milk, Ghee, Paneer, Dairy, and existing order history.
        try {
            const vegRows = await customPool.query(
                `SELECT p.id FROM products p
                 LEFT JOIN categories c ON p.category_id = c.id
                 WHERE LOWER(COALESCE(p.name, '')) NOT LIKE '%oyster mushroom%'
                   AND LOWER(COALESCE(c.name, '')) <> 'market fresh'
                   AND (
                       p.veg_pos_id IS NOT NULL
                       OR p.sku LIKE 'VEGPOS-%'
                       OR p.sku LIKE 'THU-VEG-%'
                       OR p.sku LIKE 'THU-LFY-%'
                       OR p.sku LIKE 'THU-FRT-%'
                       OR p.sku LIKE 'THU-GRO-%'
                       OR p.sku LIKE 'THU-ESS-%'
                       OR LOWER(COALESCE(c.name, '')) IN ('vegetables', 'leafy greens', 'fresh fruits', 'groceries', 'daily essentials')
                   )`
            );
            for (const row of (vegRows.rows || [])) {
                try {
                    await customPool.query("DELETE FROM product_variants WHERE product_id = $1", [row.id]).catch(() => {});
                    await customPool.query("DELETE FROM products WHERE id = $1", [row.id]);
                } catch (_) {
                    await customPool.query(
                        "UPDATE products SET status = 'deleted', deleted_at = COALESCE(deleted_at, CURRENT_TIMESTAMP), is_active = false, veg_pos_id = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = $1",
                        [row.id]
                    ).catch(() => {});
                }
            }
            stats.veg_cleaned = (vegRows.rows || []).length;
        } catch (vegCleanErr) {
            console.warn("[CLEANUP VEG POS WARN]:", vegCleanErr.message);
        }

        console.log(`[+] Authoritative Data Sync complete: ${stats.categories} categories, ${stats.products} protected products, ${stats.plans} plans.`);
    } catch (syncErr) {
        console.error("[AUTHORITATIVE DATA SYNC ERROR]:", syncErr.message);
    }
    return stats;
}

function isDbOnline() {
    return isDatabaseConnected;
}

async function seedDualServiceDefaults(customPool = pool) {
    try {
        // 1. Default Meat & Seafood Pre-Order Config
        const cfgCheck = await customPool.query("SELECT COUNT(*)::int AS cnt FROM meat_preorder_config").catch(() => ({ rows: [{ cnt: 0 }] }));
        if ((cfgCheck.rows?.[0]?.cnt || 0) === 0) {
            await customPool.query(`
                INSERT INTO meat_preorder_config (cutoff_time_hour, cutoff_time_minute, min_advance_days, max_advance_days, same_day_allowed, blocked_dates)
                VALUES (21, 0, 1, 7, false, '[]'::jsonb)
            `).catch(() => {});
        }

        // 2. Default Meat & Seafood Pre-Order Slots
        const slotCheck = await customPool.query("SELECT COUNT(*)::int AS cnt FROM meat_preorder_slots").catch(() => ({ rows: [{ cnt: 0 }] }));
        if ((slotCheck.rows?.[0]?.cnt || 0) === 0) {
            const defaultSlots = [
                ["Morning Slot (7:00 AM - 9:00 AM)", "07:00", "09:00", 40, 1],
                ["Mid-Day Slot (11:00 AM - 1:00 PM)", "11:00", "13:00", 35, 2],
                ["Evening Slot (5:00 PM - 7:00 PM)", "17:00", "19:00", 35, 3]
            ];
            for (const [label, start, end, maxOrd, sortOrd] of defaultSlots) {
                await customPool.query(
                    `INSERT INTO meat_preorder_slots (slot_label, start_time, end_time, max_orders, is_active, sort_order)
                     VALUES ($1, $2, $3, $4, true, $5)`,
                    [label, start, end, maxOrd, sortOrd]
                ).catch(() => {});
            }
        }

        // 3. Ensure Eggs category (Daily Essentials) and Meat & Seafood categories exist
        const ensureCategories = [
            {
                name: "Eggs",
                display_name: "Fresh Eggs",
                slug: "eggs",
                emoji: "🥚",
                description: "Fresh country eggs and white eggs packed hygienically for everyday family nutrition.",
                image: "/assets/images/products/country_eggs.jpg",
                service_type: "daily_essentials",
                display_order: 8
            },
            {
                name: "Fresh Chicken",
                display_name: "Fresh Chicken",
                slug: "fresh_chicken",
                emoji: "🍗",
                description: "Antibiotic-free fresh chicken cut and cleaned to order for curries, biryani, and grills.",
                image: "/assets/images/products/kc_fresh_chicken.jpg",
                service_type: "meat_seafood",
                display_order: 1
            },
            {
                name: "Country Chicken",
                display_name: "Country Chicken (Nattu Kozhi)",
                slug: "country_chicken",
                emoji: "🐓",
                description: "Traditional free-range country chicken (Nattu Kozhi), rich in authentic flavour.",
                image: "/assets/images/products/kc_country_chicken.jpg",
                service_type: "meat_seafood",
                display_order: 2
            },
            {
                name: "Mutton",
                display_name: "Fresh Mutton",
                slug: "mutton",
                emoji: "🥩",
                description: "Tender, pasture-raised goat mutton with custom curry, biryani, and boneless cuts.",
                image: "/assets/images/products/kc_mutton.jpg",
                service_type: "meat_seafood",
                display_order: 3
            },
            {
                name: "Fish",
                display_name: "Fresh Fish",
                slug: "fish",
                emoji: "🐟",
                description: "Daily coastal catch fresh fish, descaled, gutted, and cut into steaks or fillets.",
                image: "/assets/images/products/kc_seer_fish.jpg",
                service_type: "meat_seafood",
                display_order: 4
            },
            {
                name: "Prawns",
                display_name: "Fresh Prawns",
                slug: "prawns",
                emoji: "🦐",
                description: "Sweet, juicy sea & tiger prawns cleaned and deveined fresh before dispatch.",
                image: "/assets/images/products/kc_prawns.jpg",
                service_type: "meat_seafood",
                display_order: 5
            },
            {
                name: "Seafood",
                display_name: "Specialty Seafood",
                slug: "seafood",
                emoji: "🦀",
                description: "Fresh crabs, squid, and coastal seafood delicacies prepared to order.",
                image: "/assets/images/products/kc_blue_crab.jpg",
                service_type: "meat_seafood",
                display_order: 6
            },
            {
                name: "KC Eggs",
                display_name: "Fresh Eggs",
                slug: "kc_eggs",
                emoji: "🥚",
                description: "Fresh country eggs (Nattu Kozhi Mutta) and white eggs packed hygienically for KC orders.",
                image: "/assets/images/products/country_eggs.jpg",
                service_type: "meat_seafood",
                display_order: 7
            },
            {
                name: "Ready-to-Cook",
                display_name: "Ready to Cook",
                slug: "ready_to_cook",
                emoji: "🍳",
                description: "Marinated cuts, biryani packs, and coastal fry packs ready to cook in minutes.",
                image: "/assets/images/products/kc_malabar_chicken_fry.jpg",
                service_type: "meat_seafood",
                display_order: 8
            }
        ];

        // Ensure sequences are aligned BEFORE seeding categories so inserts never hit pkey collision
        await customPool.query("SELECT setval('categories_id_seq', (SELECT GREATEST(MAX(id), 1) FROM categories))").catch(() => {});
        await customPool.query("SELECT setval('products_id_seq', (SELECT GREATEST(MAX(id), 1) FROM products))").catch(() => {});

        for (const c of ensureCategories) {
            const altSlug = c.slug.replace(/_/g, "-");
            const exists = await customPool.query(
                "SELECT id FROM categories WHERE LOWER(slug) IN (LOWER($1), LOWER($2)) OR LOWER(name) = LOWER($3) LIMIT 1",
                [c.slug, altSlug, c.name]
            ).catch(() => ({ rows: [] }));

            if (!exists.rows || exists.rows.length === 0) {
                await customPool.query(
                    `INSERT INTO categories (
                        name, display_name, emoji, category_icon, description, category_description,
                        image, category_image, website_image, mobile_image, slug, category_key,
                        service_type, is_active, display_order
                    ) VALUES ($1,$2,$3,$3,$4,$4,$5,$5,$5,$5,$6,$6,$7,true,$8)`,
                    [c.name, c.display_name, c.emoji, c.description, c.image, c.slug, c.service_type, c.display_order]
                ).catch((e) => {
                    schemaDiagnostics.failedStatements.push({ file: "seed_cat", index: 0, error: e.message, statement: c.name });
                    console.warn(`[SEED CAT WARN] ${c.name}:`, e.message);
                });
            } else {
                await customPool.query(
                    `UPDATE categories SET service_type = $1, slug = COALESCE(NULLIF(slug, ''), $2), category_key = COALESCE(NULLIF(category_key, ''), $2) WHERE id = $3`,
                    [c.service_type, c.slug, exists.rows[0].id]
                ).catch((e) => console.warn(`[SEED CAT UPDATE WARN] ${c.name}:`, e.message));
            }
        }
        await customPool.query("SELECT setval('categories_id_seq', (SELECT GREATEST(MAX(id), 1) FROM categories))").catch(() => {});

        // 4. Ensure starter Eggs products if none exist under Eggs category
        const eggsCatRes = await customPool.query("SELECT id FROM categories WHERE LOWER(slug) = 'eggs' LIMIT 1").catch(() => ({ rows: [] }));
        if (eggsCatRes.rows?.[0]?.id) {
            const eggsCatId = eggsCatRes.rows[0].id;
            const eggsProdCheck = await customPool.query(
                "SELECT COUNT(*)::int AS cnt FROM products WHERE category_id = $1 AND status <> 'deleted'",
                [eggsCatId]
            ).catch(() => ({ rows: [{ cnt: 0 }] }));
            if ((eggsProdCheck.rows?.[0]?.cnt || 0) === 0) {
                const countryEggRes = await customPool.query(
                    `INSERT INTO products (name, short_description, description, category_id, price, compare_price, sku, stock, weight, image, badge, status, service_type)
                     VALUES ('Country Eggs (Nattu Kozhi Mutta)', 'Rich protein country eggs from free-foraging hens.', 'Naturally nutritious brown-shelled country eggs, hygienically cleaned and packed.', $1, 90, 105, 'THU-EGG-CTY-6', 120, '6 Eggs', '/assets/images/products/country_eggs.jpg', 'Fresh Daily', 'active', 'daily_essentials')
                     RETURNING id`,
                    [eggsCatId]
                ).catch(() => ({ rows: [] }));
                if (countryEggRes.rows?.[0]?.id) {
                    const pid = countryEggRes.rows[0].id;
                    await customPool.query(
                        `INSERT INTO product_variants (product_id, name, weight_value, unit, price, compare_price, stock, is_default, is_active) VALUES
                         ($1, 'Pack of 6 Eggs', '6', 'eggs', 90, 105, 120, true, true),
                         ($1, 'Pack of 12 Eggs', '12', 'eggs', 175, 200, 100, false, true),
                         ($1, 'Tray of 30 Eggs', '30', 'eggs', 420, 480, 60, false, true)`,
                        [pid]
                    ).catch(() => {});
                }

                const whiteEggRes = await customPool.query(
                    `INSERT INTO products (name, short_description, description, category_id, price, compare_price, sku, stock, weight, image, badge, status, service_type)
                     VALUES ('Fresh White Eggs', 'Clean, protein-rich white eggs packed fresh every morning.', 'Grade-A fresh white eggs ideal for daily breakfast, baking, and high-protein meals.', $1, 48, 56, 'THU-EGG-WHT-6', 200, '6 Eggs', '/assets/images/products/white_eggs.jpg', 'Daily Essential', 'active', 'daily_essentials')
                     RETURNING id`,
                    [eggsCatId]
                ).catch(() => {});
                if (whiteEggRes.rows?.[0]?.id) {
                    const pid = whiteEggRes.rows[0].id;
                    await customPool.query(
                        `INSERT INTO product_variants (product_id, name, weight_value, unit, price, compare_price, stock, is_default, is_active) VALUES
                         ($1, 'Pack of 6 Eggs', '6', 'eggs', 48, 56, 200, true, true),
                         ($1, 'Pack of 12 Eggs', '12', 'eggs', 92, 108, 150, false, true),
                         ($1, 'Tray of 30 Eggs', '30', 'eggs', 220, 260, 80, false, true)`,
                        [pid]
                    ).catch(() => {});
                }
            }
        }

        // 5. Ensure starter Meat & Seafood products exist if no active KC products exist yet
        const meatProdCheck = await customPool.query(
            "SELECT COUNT(*)::int AS cnt FROM products WHERE service_type = 'meat_seafood' AND LOWER(COALESCE(status, 'active')) = 'active' AND deleted_at IS NULL AND is_active IS NOT FALSE"
        ).catch(() => ({ rows: [{ cnt: 0 }] }));

        if ((meatProdCheck.rows?.[0]?.cnt || 0) === 0) {
            const meatCatRows = await customPool.query(
                "SELECT id, slug, category_key, name FROM categories WHERE service_type = 'meat_seafood'"
            ).catch(() => ({ rows: [] }));
            const meatCatMap = {};
            for (const r of (meatCatRows.rows || [])) {
                if (r.slug) {
                    meatCatMap[r.slug.toLowerCase()] = r.id;
                    meatCatMap[r.slug.toLowerCase().replace(/-/g, "_")] = r.id;
                }
                if (r.category_key) {
                    meatCatMap[r.category_key.toLowerCase().replace(/-/g, "_")] = r.id;
                }
                if (r.name) {
                    meatCatMap[r.name.toLowerCase().replace(/[\s-]+/g, "_")] = r.id;
                }
            }

            const starterMeatProducts = [
                {
                    slug: "fresh_chicken",
                    name: "Fresh Chicken (Curry Cut)",
                    short_description: "Tender, antibiotic-free fresh chicken cut to order.",
                    description: "Freshly dressed chicken cut and cleaned hygienically right before your scheduled delivery slot.",
                    price: 165, compare_price: 190, sku: "THU-MEAT-CHK-500", stock: 80, weight: "500 g",
                    badge: "Pre-Order Fresh",
                    cuts: ["Curry Cut (Skinless)", "Curry Cut (With Skin)", "Biryani Cut", "Boneless Cubes"],
                    cleanings: ["Standard Cleaned", "Halal & Washed", "Turmeric Washed"]
                },
                {
                    slug: "country_chicken",
                    name: "Country Chicken (Nattu Kozhi)",
                    short_description: "Authentic free-range Nattu Kozhi with rich traditional taste.",
                    description: "Traditional country chicken freshly prepared for flavourful curries, rasam, and roast.",
                    price: 295, compare_price: 340, sku: "THU-MEAT-NCK-500", stock: 45, weight: "500 g",
                    badge: "Nattu Kozhi",
                    cuts: ["Curry Cut (With Skin)", "Curry Cut (Skinless)", "Whole Cleaned"],
                    cleanings: ["Flame Singed & Cleaned", "Turmeric Washed"]
                },
                {
                    slug: "mutton",
                    name: "Fresh Goat Mutton",
                    short_description: "Soft, tender goat mutton cuts prepared to order.",
                    description: "Freshly sourced young goat mutton, expertly trimmed into uniform curry or biryani pieces.",
                    price: 460, compare_price: 510, sku: "THU-MEAT-MUT-500", stock: 40, weight: "500 g",
                    badge: "Tender Cut",
                    cuts: ["Curry Cut (Bone-in)", "Biryani Cut", "Boneless", "Chops / Ribs"],
                    cleanings: ["Trimmed & Cleaned", "Extra Lean Trim"]
                },
                {
                    slug: "fish",
                    name: "Seer Fish (Vanjaram)",
                    short_description: "Premium coastal Vanjaram steaks, freshly sliced.",
                    description: "Wild-caught Seer Fish (Vanjaram), descaled, cleaned, and sliced into even steaks for fry or curry.",
                    price: 540, compare_price: 600, sku: "THU-SEA-VAN-500", stock: 35, weight: "500 g",
                    badge: "Coastal Catch",
                    cuts: ["Steaks (Fry Cut)", "Curry Pieces", "Boneless Fillet"],
                    cleanings: ["Descaled & Gutted", "Cleaned & Turmeric Washed"]
                },
                {
                    slug: "prawns",
                    name: "Fresh Sea Prawns (Cleaned)",
                    short_description: "Sweet, firm sea prawns peeled and deveined.",
                    description: "Fresh coastal sea prawns, cleaned, peeled, and deveined so they are ready for the pan.",
                    price: 360, compare_price: 410, sku: "THU-SEA-PRW-500", stock: 50, weight: "500 g",
                    badge: "Deveined",
                    cuts: ["Peeled & Deveined", "Tail-On Cleaned", "Whole Unpeeled"],
                    cleanings: ["Cleaned & Deveined", "Turmeric & Salt Washed"]
                },
                {
                    slug: "seafood",
                    name: "Blue Swimmer Crab (Nandu)",
                    short_description: "Fresh coastal crab cleaned and halved for masala & soup.",
                    description: "Freshly caught blue swimmer crab, cleaned, cracked, and ready for spicy crab masala or rasam.",
                    price: 320, compare_price: 360, sku: "THU-SEA-CRB-500", stock: 30, weight: "500 g",
                    badge: "Fresh Catch",
                    cuts: ["Cleaned & Halved", "Whole Cleaned"],
                    cleanings: ["Shell Scrubbed & Gutted"]
                },
                {
                    slug: "kc_eggs",
                    name: "Country Eggs (Nattu Kozhi Mutta)",
                    short_description: "Brown-shelled protein-rich country eggs packed fresh.",
                    description: "Naturally nutritious country eggs hygienically checked and packed for safe doorstep delivery.",
                    price: 90, compare_price: 105, sku: "KC-EGG-CTY-6", stock: 120, weight: "Pack of 6 Eggs",
                    badge: "Fresh Daily",
                    cuts: ["Pack of 6 Eggs", "Pack of 12 Eggs", "Tray of 30 Eggs"],
                    cleanings: ["Standard Hygienic Pack"]
                },
                {
                    slug: "kc_eggs",
                    name: "Fresh White Eggs",
                    short_description: "Clean, Grade-A white eggs ideal for daily meals.",
                    description: "Fresh white eggs packed securely in cushioned cartons to prevent breakage during delivery.",
                    price: 48, compare_price: 56, sku: "KC-EGG-WHT-6", stock: 200, weight: "Pack of 6 Eggs",
                    badge: "Daily Essential",
                    cuts: ["Pack of 6 Eggs", "Pack of 12 Eggs", "Tray of 30 Eggs"],
                    cleanings: ["Standard Hygienic Pack"]
                },
                {
                    slug: "ready_to_cook",
                    name: "Malabar Chicken Fry Pack (Marinated)",
                    short_description: "Fresh boneless chicken marinated in coastal spices, ready to pan-fry.",
                    description: "Freshly cut chicken marinated in traditional South Indian spice blend with zero artificial preservatives.",
                    price: 240, compare_price: 280, sku: "KC-RTC-MCF-500", stock: 30, weight: "500 g",
                    badge: "Ready to Cook",
                    cuts: ["Boneless Bites", "Bone-in Fry Pieces"],
                    cleanings: ["Marinated & Sealed Fresh"]
                }
            ];

            for (const mp of starterMeatProducts) {
                const catId = meatCatMap[mp.slug] || meatCatMap[mp.slug.replace(/_/g, "-")] || null;
                if (!catId) {
                    console.warn(`[SEED MEAT SKIP] No category for slug=${mp.slug}`);
                    continue;
                }
                const imgBySlug = {
                    fresh_chicken: "/assets/images/products/kc_fresh_chicken.jpg",
                    country_chicken: "/assets/images/products/kc_country_chicken.jpg",
                    mutton: "/assets/images/products/kc_mutton.jpg",
                    fish: "/assets/images/products/kc_seer_fish.jpg",
                    prawns: "/assets/images/products/kc_prawns.jpg",
                    seafood: "/assets/images/products/kc_blue_crab.jpg",
                    ready_to_cook: "/assets/images/products/kc_malabar_chicken_fry.jpg"
                };
                const imgUrl = mp.slug === "kc_eggs"
                    ? (mp.name.toLowerCase().includes("white") ? "/assets/images/products/white_eggs.jpg" : "/assets/images/products/country_eggs.jpg")
                    : (imgBySlug[mp.slug] || "/assets/images/products/kc_fresh_chicken.jpg");
                const pRes = await customPool.query(
                    `INSERT INTO products (
                        name, short_description, description, category_id, price, compare_price, mrp, sku, stock, weight, unit,
                        image, badge, status, is_active, service_type, cut_options, cleaning_options, preorder_only
                    ) VALUES ($1,$2,$3,$4,$5,$6,$6,$7,$8,$9,$9,$10,$11,'active',true,'meat_seafood',$12::jsonb,$13::jsonb,true)
                    RETURNING id`,
                    [
                        mp.name, mp.short_description, mp.description, catId, mp.price, mp.compare_price,
                        mp.sku, mp.stock, mp.weight, imgUrl, mp.badge, JSON.stringify(mp.cuts), JSON.stringify(mp.cleanings)
                    ]
                ).catch((e) => {
                    schemaDiagnostics.failedStatements.push({ file: "seed_meat", index: 0, error: e.message, statement: mp.name });
                    console.warn(`[SEED MEAT WARN] ${mp.name}:`, e.message);
                    return { rows: [] };
                });
                if (pRes.rows?.[0]?.id) {
                    const pid = pRes.rows[0].id;
                    await customPool.query(
                        `INSERT INTO product_variants (product_id, name, weight_value, unit, price, compare_price, stock, is_default, is_active) VALUES
                         ($1, '500 g', '500', 'g', $2, $3, $4, true, true),
                         ($1, '1 kg', '1', 'kg', $5, $6, $4, false, true)`,
                        [pid, mp.price, mp.compare_price, mp.stock, Math.round(mp.price * 1.95), Math.round(mp.compare_price * 1.95)]
                    ).catch(() => {});
                }
            }
        }

        // 6. Sanitize outdated "A2 Milk", "A2", and "Farm Fresh" copy in DB records (non-destructive)
        const sanitizeQueries = [
            `UPDATE products SET name = REGEXP_REPLACE(REGEXP_REPLACE(REGEXP_REPLACE(name, 'Farm Fresh ', 'Fresh ', 'gi'), '\\bA2\\s+Milk\\b', 'Cow Milk', 'gi'), '\\bA2\\s+', '', 'gi')
             WHERE name ~* '(a2|farm fresh)'`,
            `UPDATE products SET short_description = REGEXP_REPLACE(REGEXP_REPLACE(short_description, 'farm[- ]fresh', 'fresh', 'gi'), '\\bA2\\s+', '', 'gi')
             WHERE short_description ~* '(a2|farm[- ]fresh)'`,
            `UPDATE products SET description = REGEXP_REPLACE(REGEXP_REPLACE(description, 'farm[- ]fresh', 'fresh', 'gi'), '\\bA2\\s+', '', 'gi')
             WHERE description ~* '(a2|farm[- ]fresh)'`,
            `UPDATE products SET badge = 'Fresh' WHERE badge ~* 'farm fresh'`,
            `UPDATE categories SET description = REGEXP_REPLACE(REGEXP_REPLACE(description, 'farm[- ]fresh', 'fresh', 'gi'), '\\bA2\\s+', '', 'gi')
             WHERE description ~* '(a2|farm[- ]fresh)'`,
            `UPDATE banners SET description = REGEXP_REPLACE(REGEXP_REPLACE(description, 'farm[- ]fresh', 'fresh', 'gi'), '\\bA2\\s+', '', 'gi')
             WHERE description ~* '(a2|farm[- ]fresh)'`
        ];
        for (const q of sanitizeQueries) {
            await customPool.query(q).catch(() => {});
        }
    } catch (err) {
        console.warn("[DUAL SERVICE SEED WARN]:", err.message);
    }
}

module.exports = {
    pool,
    initializeDatabase,
    isDbOnline,
    syncAuthoritativeData,
    getSchemaDiagnostics,
    splitSqlStatements
};
