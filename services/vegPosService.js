const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const { pool, isDbOnline } = require("../config/database");

const DATA_DIR = path.resolve(__dirname, "..", "data", "veg_pos");

function ensureDir(dir) {
    if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
    }
}

function getJsonPath(filename) {
    ensureDir(DATA_DIR);
    return path.join(DATA_DIR, filename);
}

function readJsonFile(filename, fallback = []) {
    try {
        const filePath = getJsonPath(filename);
        if (fs.existsSync(filePath)) {
            const raw = fs.readFileSync(filePath, "utf8");
            return JSON.parse(raw);
        }
    } catch (e) {
        console.error(`[VEG_POS] Error reading ${filename}:`, e.message);
    }
    return fallback;
}

function writeJsonFile(filename, data) {
    try {
        const filePath = getJsonPath(filename);
        fs.writeFileSync(filePath, JSON.stringify(data, null, 2), "utf8");
    } catch (e) {
        console.error(`[VEG_POS] Error writing ${filename}:`, e.message);
    }
}

/* ============================================================
   DEFAULT SEED DATA
============================================================ */

const DEFAULT_CATEGORIES = [
    {
        id: "cat_all",
        name_en: "All Vegetables",
        name_ta: "அனைத்தும்",
        icon: "🥦",
        display_order: 1,
        is_active: true
    },
    {
        id: "cat_fresh",
        name_en: "Fresh Veggies",
        name_ta: "காய்கறிகள்",
        icon: "🍅",
        display_order: 2,
        is_active: true
    },
    {
        id: "cat_greens",
        name_en: "Leafy Greens",
        name_ta: "கீரை வகைகள்",
        icon: "🥬",
        display_order: 3,
        is_active: true
    },
    {
        id: "cat_roots",
        name_en: "Root Veggies",
        name_ta: "கிழங்கு வகைகள்",
        icon: "🥔",
        display_order: 4,
        is_active: true
    },
    {
        id: "cat_spices",
        name_en: "Spices & Herbs",
        name_ta: "வாசனை & காரம்",
        icon: "🌶️",
        display_order: 5,
        is_active: true
    },
    {
        id: "cat_fruits",
        name_en: "Fruits & Coconut",
        name_ta: "பழங்கள் & தேங்காய்",
        icon: "🥥",
        display_order: 6,
        is_active: true
    }
];

const DEFAULT_PRODUCTS = [
    {
        id: "veg_tom_01",
        code: "TOM01",
        name_en: "Tomato (Naatu / Country)",
        name_ta: "நாட்டு தக்காளி",
        category_id: "cat_fresh",
        price_per_kg: 40.0,
        unit: "kg",
        unit_type: "weight",
        is_available: true,
        is_active: true,
        is_favorite: true,
        display_order: 1,
        stock_qty: 150.0,
        min_stock_alert: 20.0,
        image_url: "/assets/images/veg/tomato.jpg"
    },
    {
        id: "veg_oni_01",
        code: "ONI01",
        name_en: "Onion (Big / Bellary)",
        name_ta: "பெரிய வெங்காயம்",
        category_id: "cat_fresh",
        price_per_kg: 45.0,
        unit: "kg",
        unit_type: "weight",
        is_available: true,
        is_active: true,
        is_favorite: true,
        display_order: 2,
        stock_qty: 200.0,
        min_stock_alert: 30.0,
        image_url: "/assets/images/veg/onion.jpg"
    },
    {
        id: "veg_oni_02",
        code: "ONI02",
        name_en: "Small Onion (Shallots)",
        name_ta: "சின்ன வெங்காயம்",
        category_id: "cat_fresh",
        price_per_kg: 85.0,
        unit: "kg",
        unit_type: "weight",
        is_available: true,
        is_active: true,
        is_favorite: true,
        display_order: 3,
        stock_qty: 80.0,
        min_stock_alert: 15.0,
        image_url: "/assets/images/veg/small_onion.jpg"
    },
    {
        id: "veg_pot_01",
        code: "POT01",
        name_en: "Potato (Hassan / Ooty)",
        name_ta: "உருளைக்கிழங்கு",
        category_id: "cat_roots",
        price_per_kg: 38.0,
        unit: "kg",
        unit_type: "weight",
        is_available: true,
        is_active: true,
        is_favorite: true,
        display_order: 4,
        stock_qty: 180.0,
        min_stock_alert: 25.0,
        image_url: "/assets/images/veg/potato.jpg"
    },
    {
        id: "veg_car_01",
        code: "CAR01",
        name_en: "Carrot (Ooty Sweet)",
        name_ta: "ஊட்டி கேரட்",
        category_id: "cat_roots",
        price_per_kg: 60.0,
        unit: "kg",
        unit_type: "weight",
        is_available: true,
        is_active: true,
        is_favorite: true,
        display_order: 5,
        stock_qty: 75.0,
        min_stock_alert: 15.0,
        image_url: "/assets/images/veg/carrot.jpg"
    },
    {
        id: "veg_bee_01",
        code: "BEE01",
        name_en: "Beetroot",
        name_ta: "பீட்ரூட்",
        category_id: "cat_roots",
        price_per_kg: 45.0,
        unit: "kg",
        unit_type: "weight",
        is_available: true,
        is_active: true,
        is_favorite: false,
        display_order: 6,
        stock_qty: 60.0,
        min_stock_alert: 10.0,
        image_url: "/assets/images/veg/beetroot.jpg"
    },
    {
        id: "veg_dru_01",
        code: "DRU01",
        name_en: "Drumstick",
        name_ta: "முருங்கைக்காய்",
        category_id: "cat_fresh",
        price_per_kg: 60.0,
        unit: "kg",
        unit_type: "weight",
        is_available: true,
        is_active: true,
        is_favorite: true,
        display_order: 7,
        stock_qty: 50.0,
        min_stock_alert: 10.0,
        image_url: "/assets/images/veg/drumstick.jpg"
    },
    {
        id: "veg_lad_01",
        code: "LAD01",
        name_en: "Ladies Finger (Bhindi)",
        name_ta: "வெண்டைக்காய்",
        category_id: "cat_fresh",
        price_per_kg: 50.0,
        unit: "kg",
        unit_type: "weight",
        is_available: true,
        is_active: true,
        is_favorite: true,
        display_order: 8,
        stock_qty: 60.0,
        min_stock_alert: 12.0,
        image_url: "/assets/images/veg/ladies_finger.jpg"
    },
    {
        id: "veg_bri_01",
        code: "BRI01",
        name_en: "Brinjal (Purple Varikathiri)",
        name_ta: "வரி கத்திரிக்காய்",
        category_id: "cat_fresh",
        price_per_kg: 45.0,
        unit: "kg",
        unit_type: "weight",
        is_available: true,
        is_active: true,
        is_favorite: false,
        display_order: 9,
        stock_qty: 55.0,
        min_stock_alert: 10.0,
        image_url: "/assets/images/veg/brinjal.jpg"
    },
    {
        id: "veg_chi_01",
        code: "CHI01",
        name_en: "Green Chilli",
        name_ta: "பச்சை மிளகாய்",
        category_id: "cat_spices",
        price_per_kg: 70.0,
        unit: "kg",
        unit_type: "weight",
        is_available: true,
        is_active: true,
        is_favorite: true,
        display_order: 10,
        stock_qty: 40.0,
        min_stock_alert: 8.0,
        image_url: "/assets/images/veg/green_chilli.jpg"
    },
    {
        id: "veg_gin_01",
        code: "GIN01",
        name_en: "Fresh Ginger",
        name_ta: "நாட்டு இஞ்சி",
        category_id: "cat_spices",
        price_per_kg: 120.0,
        unit: "kg",
        unit_type: "weight",
        is_available: true,
        is_active: true,
        is_favorite: true,
        display_order: 11,
        stock_qty: 35.0,
        min_stock_alert: 5.0,
        image_url: "/assets/images/veg/ginger.jpg"
    },
    {
        id: "veg_gar_01",
        code: "GAR01",
        name_en: "Garlic (Country)",
        name_ta: "பூண்டு",
        category_id: "cat_spices",
        price_per_kg: 180.0,
        unit: "kg",
        unit_type: "weight",
        is_available: true,
        is_active: true,
        is_favorite: true,
        display_order: 12,
        stock_qty: 50.0,
        min_stock_alert: 10.0,
        image_url: "/assets/images/veg/garlic.jpg"
    },
    {
        id: "veg_cor_01",
        code: "COR01",
        name_en: "Coriander Leaves",
        name_ta: "கொத்தமல்லி தழை",
        category_id: "cat_greens",
        price_per_kg: 20.0,
        unit: "bunch",
        unit_type: "quantity",
        is_available: true,
        is_active: true,
        is_favorite: true,
        display_order: 13,
        stock_qty: 100.0,
        min_stock_alert: 20.0,
        image_url: "/assets/images/veg/coriander.jpg"
    },
    {
        id: "veg_min_01",
        code: "MIN01",
        name_en: "Mint Leaves (Pudina)",
        name_ta: "புதினா",
        category_id: "cat_greens",
        price_per_kg: 15.0,
        unit: "bunch",
        unit_type: "quantity",
        is_available: true,
        is_active: true,
        is_favorite: true,
        display_order: 14,
        stock_qty: 80.0,
        min_stock_alert: 15.0,
        image_url: "/assets/images/veg/mint.jpg"
    },
    {
        id: "veg_cur_01",
        code: "CUR01",
        name_en: "Curry Leaves",
        name_ta: "கறிவேப்பிலை",
        category_id: "cat_greens",
        price_per_kg: 10.0,
        unit: "bunch",
        unit_type: "quantity",
        is_available: true,
        is_active: true,
        is_favorite: true,
        display_order: 15,
        stock_qty: 90.0,
        min_stock_alert: 20.0,
        image_url: "/assets/images/veg/curry_leaves.jpg"
    },
    {
        id: "veg_spi_01",
        code: "SPI01",
        name_en: "Palak (Spinach)",
        name_ta: "பசலைக்கீரை",
        category_id: "cat_greens",
        price_per_kg: 25.0,
        unit: "bunch",
        unit_type: "quantity",
        is_available: true,
        is_active: true,
        is_favorite: false,
        display_order: 16,
        stock_qty: 40.0,
        min_stock_alert: 10.0,
        image_url: "/assets/images/veg/palak.jpg"
    },
    {
        id: "veg_cabb_01",
        code: "CAB01",
        name_en: "Cabbage",
        name_ta: "முட்டைக்கோஸ்",
        category_id: "cat_fresh",
        price_per_kg: 25.0,
        unit: "piece",
        unit_type: "quantity",
        is_available: true,
        is_active: true,
        is_favorite: false,
        display_order: 17,
        stock_qty: 60.0,
        min_stock_alert: 10.0,
        image_url: "/assets/images/veg/cabbage.jpg"
    },
    {
        id: "veg_caul_01",
        code: "CAU01",
        name_en: "Cauliflower",
        name_ta: "காலிஃபிளவர்",
        category_id: "cat_fresh",
        price_per_kg: 40.0,
        unit: "piece",
        unit_type: "quantity",
        is_available: true,
        is_active: true,
        is_favorite: true,
        display_order: 18,
        stock_qty: 40.0,
        min_stock_alert: 8.0,
        image_url: "/assets/images/veg/cauliflower.jpg"
    },
    {
        id: "veg_corn_01",
        code: "CRN01",
        name_en: "Sweet Corn",
        name_ta: "மக்காச்சோளம் (சோளம்)",
        category_id: "cat_fresh",
        price_per_kg: 15.0,
        unit: "piece",
        unit_type: "quantity",
        is_available: true,
        is_active: true,
        is_favorite: true,
        display_order: 19,
        stock_qty: 80.0,
        min_stock_alert: 15.0,
        image_url: "/assets/images/veg/corn.jpg"
    },
    {
        id: "veg_cuc_01",
        code: "CUC01",
        name_en: "Cucumber",
        name_ta: "வெள்ளரிக்காய்",
        category_id: "cat_fresh",
        price_per_kg: 30.0,
        unit: "kg",
        unit_type: "weight",
        is_available: true,
        is_active: true,
        is_favorite: false,
        display_order: 19,
        stock_qty: 50.0,
        min_stock_alert: 10.0,
        image_url: "/assets/images/veg/cucumber.jpg"
    },
    {
        id: "veg_coc_01",
        code: "COC01",
        name_en: "Fresh Coconut",
        name_ta: "தேங்காய்",
        category_id: "cat_fruits",
        price_per_kg: 35.0,
        unit: "piece",
        unit_type: "quantity",
        is_available: true,
        is_active: true,
        is_favorite: true,
        display_order: 20,
        stock_qty: 120.0,
        min_stock_alert: 25.0,
        image_url: "/assets/images/veg/coconut.jpg"
    },
    {
        id: "veg_lem_01",
        code: "LEM01",
        name_en: "Lemon",
        name_ta: "எலுமிச்சை",
        category_id: "cat_fruits",
        price_per_kg: 5.0,
        unit: "piece",
        unit_type: "quantity",
        is_available: true,
        is_active: true,
        is_favorite: true,
        display_order: 21,
        stock_qty: 250.0,
        min_stock_alert: 50.0,
        image_url: "/assets/images/veg/lemon.jpg"
    }
];

const DEFAULT_SETTINGS = {
    shop_name_en: "THULIRVA VEG MART",
    shop_name_ta: "துளிர்வா காய்கறி அங்காடி",
    tagline_en: "Fresh from Farm • Rooted in Nature",
    tagline_ta: "இயற்கை வழி விளைந்த காய்கறிகள்",
    phone: "+91 98401 22334",
    address: "No. 12/4, GST Road, Tambaram, Chennai - 600045",
    currency: "₹",
    thermal_width: "58mm",
    receipt_header: "THULIRVA VEGETABLE SHOP\nFresh & Natural Daily Produce",
    receipt_footer: "நன்றி! மீண்டும் வருக!\nThank You! Visit Again!",
    default_language: "en",
    receipt_language: "both",
    stock_tracking_enabled: true,
    allow_staff_discounts: true,
    max_staff_discount_percent: 20,
    smart_weight_gram_min: 100,
    smart_weight_gram_max: 999,
    max_weight_limit_kg: 100,
    upi_vpa: "thulirva@icici",
    upi_merchant_name: "Thulirva Agro Foods",
    upi_qr_image_url: "",
    upi_qr_mode: "dynamic",
    updated_at: new Date().toISOString()
};

const DEFAULT_ADMIN_USERS = [
    {
        id: "user_veg_01",
        username: "vegadmin",
        full_name: "Vegetable Store Manager",
        role: "super_admin",
        pin: "1412",
        // Bcrypt hash of 'ThulirvaVeg@2026'
        password_hash: "$2b$10$wB5WlQnJ605tO50g7p87d.R4iH0uS9g8rR8h5wP7a6b4c3d2e1f",
        is_active: true,
        created_at: new Date().toISOString()
    },
    {
        id: "user_veg_02",
        username: "cashier1",
        full_name: "Counter Billing Staff 1",
        role: "cashier",
        pin: "1111",
        is_active: true,
        created_at: new Date().toISOString()
    }
];

/* ============================================================
   DATABASE INITIALIZATION (POSTGRESQL + JSON DUAL LAYER)
============================================================ */

async function initializeVegPosDb() {
    ensureDir(DATA_DIR);

    // Seed local JSON store files if missing
    if (!fs.existsSync(getJsonPath("categories.json"))) {
        writeJsonFile("categories.json", DEFAULT_CATEGORIES);
    }
    if (!fs.existsSync(getJsonPath("products.json"))) {
        writeJsonFile("products.json", DEFAULT_PRODUCTS);
    }
    if (!fs.existsSync(getJsonPath("settings.json"))) {
        writeJsonFile("settings.json", DEFAULT_SETTINGS);
    }
    if (!fs.existsSync(getJsonPath("users.json"))) {
        writeJsonFile("users.json", DEFAULT_ADMIN_USERS);
    }
    if (!fs.existsSync(getJsonPath("bills.json"))) {
        writeJsonFile("bills.json", []);
    }
    if (!fs.existsSync(getJsonPath("inventory_movements.json"))) {
        writeJsonFile("inventory_movements.json", []);
    }
    if (!fs.existsSync(getJsonPath("devices.json"))) {
        writeJsonFile("devices.json", []);
    }
    if (!fs.existsSync(getJsonPath("audit_logs.json"))) {
        writeJsonFile("audit_logs.json", []);
    }

    // Initialize PostgreSQL tables if DB is connected
    try {
        if (!isDbOnline()) return;

        await pool.query(`
            CREATE TABLE IF NOT EXISTS veg_pos_categories (
                id VARCHAR(50) PRIMARY KEY,
                name_en VARCHAR(100) NOT NULL,
                name_ta VARCHAR(100),
                icon VARCHAR(50),
                display_order INTEGER DEFAULT 1,
                is_active BOOLEAN DEFAULT true,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS veg_pos_products (
                id VARCHAR(50) PRIMARY KEY,
                code VARCHAR(50) UNIQUE,
                name_en VARCHAR(150) NOT NULL,
                name_ta VARCHAR(150),
                category_id VARCHAR(50) REFERENCES veg_pos_categories(id) ON DELETE SET NULL,
                price_per_kg NUMERIC(10,2) NOT NULL,
                unit VARCHAR(20) DEFAULT 'kg',
                unit_type VARCHAR(20) DEFAULT 'weight',
                is_available BOOLEAN DEFAULT true,
                is_active BOOLEAN DEFAULT true,
                is_favorite BOOLEAN DEFAULT false,
                display_order INTEGER DEFAULT 1,
                stock_qty NUMERIC(10,3) DEFAULT 0,
                min_stock_alert NUMERIC(10,3) DEFAULT 5,
                image_url VARCHAR(500),
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS veg_pos_bills (
                id VARCHAR(60) PRIMARY KEY,
                bill_number VARCHAR(60) UNIQUE NOT NULL,
                device_id VARCHAR(100),
                user_id VARCHAR(50),
                cashier_name VARCHAR(100),
                subtotal NUMERIC(10,2) NOT NULL,
                discount_amount NUMERIC(10,2) DEFAULT 0,
                discount_type VARCHAR(20) DEFAULT 'none',
                discount_value NUMERIC(10,2) DEFAULT 0,
                grand_total NUMERIC(10,2) NOT NULL,
                payment_method VARCHAR(30) NOT NULL,
                amount_received NUMERIC(10,2) DEFAULT 0,
                change_returned NUMERIC(10,2) DEFAULT 0,
                upi_reference VARCHAR(100),
                total_items INTEGER NOT NULL,
                total_weight_kg NUMERIC(10,3) DEFAULT 0,
                status VARCHAR(30) DEFAULT 'completed',
                cancel_reason TEXT,
                cancelled_at TIMESTAMP,
                cancelled_by VARCHAR(50),
                sync_status VARCHAR(20) DEFAULT 'synced',
                bill_date DATE DEFAULT CURRENT_DATE,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS veg_pos_bill_items (
                id SERIAL PRIMARY KEY,
                bill_id VARCHAR(60) REFERENCES veg_pos_bills(id) ON DELETE CASCADE,
                product_id VARCHAR(50),
                name_en VARCHAR(150) NOT NULL,
                name_ta VARCHAR(150),
                unit VARCHAR(20) NOT NULL,
                unit_type VARCHAR(20) NOT NULL,
                input_value NUMERIC(10,3) NOT NULL,
                weight_in_grams NUMERIC(10,2),
                normalized_weight_kg NUMERIC(10,3) NOT NULL,
                price_per_unit NUMERIC(10,2) NOT NULL,
                item_total NUMERIC(10,2) NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS veg_pos_inventory_movements (
                id SERIAL PRIMARY KEY,
                product_id VARCHAR(50) NOT NULL,
                movement_type VARCHAR(30) NOT NULL, -- 'sale', 'adjustment', 'purchase', 'waste', 'cancellation'
                quantity_change NUMERIC(10,3) NOT NULL,
                previous_stock NUMERIC(10,3) NOT NULL,
                new_stock NUMERIC(10,3) NOT NULL,
                reference_id VARCHAR(100),
                notes TEXT,
                user_id VARCHAR(50),
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS veg_pos_settings (
                key VARCHAR(100) PRIMARY KEY,
                value JSONB NOT NULL,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS veg_pos_devices (
                device_id VARCHAR(100) PRIMARY KEY,
                device_name VARCHAR(150),
                app_version VARCHAR(50),
                ip_address VARCHAR(60),
                last_sync_at TIMESTAMP,
                is_active BOOLEAN DEFAULT true,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS veg_pos_users (
                id VARCHAR(50) PRIMARY KEY,
                username VARCHAR(100) UNIQUE NOT NULL,
                full_name VARCHAR(150) NOT NULL,
                role VARCHAR(30) NOT NULL,
                pin VARCHAR(10),
                password_hash VARCHAR(255),
                is_active BOOLEAN DEFAULT true,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS veg_pos_audit_logs (
                id SERIAL PRIMARY KEY,
                action VARCHAR(100) NOT NULL,
                entity VARCHAR(50) NOT NULL,
                entity_id VARCHAR(100),
                user_id VARCHAR(50),
                device_id VARCHAR(100),
                details JSONB,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        // Safe schema migrations for purchase price & historical profit snapshots
        await pool.query(`
            ALTER TABLE veg_pos_products ADD COLUMN IF NOT EXISTS purchase_price NUMERIC(10,2) DEFAULT 0;
            ALTER TABLE veg_pos_bills ADD COLUMN IF NOT EXISTS total_purchase_cost NUMERIC(12,2) DEFAULT 0;
            ALTER TABLE veg_pos_bills ADD COLUMN IF NOT EXISTS gross_profit NUMERIC(12,2) DEFAULT 0;
            ALTER TABLE veg_pos_bill_items ADD COLUMN IF NOT EXISTS purchase_cost_per_unit NUMERIC(10,2) DEFAULT 0;
            ALTER TABLE veg_pos_bill_items ADD COLUMN IF NOT EXISTS purchase_cost_total NUMERIC(12,2) DEFAULT 0;
            ALTER TABLE veg_pos_bill_items ADD COLUMN IF NOT EXISTS gross_profit NUMERIC(12,2) DEFAULT 0;
        `).catch(() => {});

        // Seed Postgres default tables if empty
        const catCnt = await pool.query("SELECT COUNT(*) FROM veg_pos_categories");
        if (parseInt(catCnt.rows[0].count, 10) === 0) {
            for (const c of DEFAULT_CATEGORIES) {
                await pool.query(
                    `INSERT INTO veg_pos_categories (id, name_en, name_ta, icon, display_order, is_active)
                     VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (id) DO NOTHING`,
                    [c.id, c.name_en, c.name_ta, c.icon, c.display_order, c.is_active]
                );
            }
        }

        const prodCnt = await pool.query("SELECT COUNT(*) FROM veg_pos_products");
        if (parseInt(prodCnt.rows[0].count, 10) === 0) {
            for (const p of DEFAULT_PRODUCTS) {
                await pool.query(
                    `INSERT INTO veg_pos_products 
                     (id, code, name_en, name_ta, category_id, price_per_kg, unit, unit_type, is_available, is_active, is_favorite, display_order, stock_qty, min_stock_alert, image_url)
                     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) ON CONFLICT (id) DO NOTHING`,
                    [
                        p.id, p.code, p.name_en, p.name_ta, p.category_id, p.price_per_kg,
                        p.unit, p.unit_type, p.is_available, p.is_active, p.is_favorite,
                        p.display_order, p.stock_qty, p.min_stock_alert, p.image_url
                    ]
                );
            }
        }

        console.log("[VEG_POS] PostgreSQL tables and seeds ready.");
    } catch (e) {
        console.warn("[VEG_POS] PostgreSQL init skipped or offline:", e.message);
    }
}

initializeVegPosDb();

/* ============================================================
   SMART WEIGHT CALCULATION ENGINE
============================================================ */

/**
 * Intelligent weight calculation rules:
 * - Whole numbers from 100 to 999: interpret as grams (e.g. 100 -> 100g, 250 -> 250g, 750 -> 750g)
 * - Whole numbers below 100: interpret as kilograms (e.g. 1 -> 1kg, 2 -> 2kg, 5 -> 5kg)
 * - Decimal numbers: interpret as kilograms (e.g. 1.5 -> 1.5kg, 1.25 -> 1.25kg, 0.5 -> 0.5kg)
 * - Always normalizes internally to kilograms for exact decimal calculation.
 * 
 * @param {string|number} rawInput
 * @param {string} unitType - 'weight' | 'quantity'
 * @param {string} manualUnit - optional override 'g' | 'kg' | 'piece' | 'bunch'
 */
function interpretSmartWeight(rawInput, unitType = "weight", manualUnit = null) {
    const inputStr = String(rawInput || "").trim();
    const val = parseFloat(inputStr);

    if (isNaN(val) || val <= 0) {
        return {
            isValid: false,
            error: "Please enter a valid positive number"
        };
    }

    if (unitType === "quantity") {
        return {
            isValid: true,
            inputValue: val,
            detectedUnit: manualUnit || "piece",
            normalizedQty: Math.round(val),
            displayString: `${Math.round(val)} ${manualUnit || "piece"}`
        };
    }

    // Weight interpretation
    let detectedUnit = "kg";
    let normalizedKg = 0.0;
    let weightInGrams = 0.0;

    if (manualUnit === "g") {
        detectedUnit = "g";
        weightInGrams = val;
        normalizedKg = val / 1000.0;
    } else if (manualUnit === "kg") {
        detectedUnit = "kg";
        normalizedKg = val;
        weightInGrams = val * 1000.0;
    } else {
        // Automatic Detection Rule
        const isDecimal = inputStr.includes(".");
        if (!isDecimal && val >= 100 && val <= 999) {
            // Whole number 100-999 is GRAMS
            detectedUnit = "g";
            weightInGrams = val;
            normalizedKg = val / 1000.0;
        } else {
            // Whole number below 100 OR decimal is KILOGRAMS
            detectedUnit = "kg";
            normalizedKg = val;
            weightInGrams = Math.round(val * 1000.0);
        }
    }

    // Decimal-safe rounding for kilograms (3 decimal places)
    normalizedKg = Math.round(normalizedKg * 1000) / 1000;

    let displayString = "";
    if (detectedUnit === "g") {
        displayString = `${Math.round(weightInGrams)} g`;
    } else {
        displayString = `${normalizedKg} kg`;
    }

    return {
        isValid: true,
        inputValue: val,
        detectedUnit,
        weightInGrams,
        normalizedKg,
        displayString
    };
}

/**
 * Decimal-safe item total calculation:
 * Amount = Price per unit × Normalized Quantity
 */
function calculateItemAmount(pricePerUnit, normalizedQty) {
    const p = Number(pricePerUnit) || 0;
    const q = Number(normalizedQty) || 0;
    const amount = p * q;
    // Round to 2 decimal places reliably
    return Math.round((amount + Number.EPSILON) * 100) / 100;
}

/* ============================================================
   CATEGORIES CRUD
============================================================ */

async function getCategories() {
    if (isDbOnline()) {
        try {
            const res = await pool.query(
                "SELECT * FROM veg_pos_categories WHERE is_active = true ORDER BY display_order ASC, name_en ASC"
            );
            if (res.rows.length > 0) return res.rows;
        } catch (_) {}
    }
    const local = readJsonFile("categories.json", DEFAULT_CATEGORIES);
    return local.filter(c => c.is_active !== false).sort((a, b) => (a.display_order || 0) - (b.display_order || 0));
}

async function createCategory(data, userId = "system") {
    const id = data.id || `cat_${Date.now()}`;
    const newCat = {
        id,
        name_en: data.name_en || "New Category",
        name_ta: data.name_ta || "",
        icon: data.icon || "🥦",
        display_order: parseInt(data.display_order, 10) || 99,
        is_active: data.is_active !== false,
        created_at: new Date().toISOString()
    };

    if (isDbOnline()) {
        try {
            await pool.query(
                `INSERT INTO veg_pos_categories (id, name_en, name_ta, icon, display_order, is_active)
                 VALUES ($1, $2, $3, $4, $5, $6)`,
                [newCat.id, newCat.name_en, newCat.name_ta, newCat.icon, newCat.display_order, newCat.is_active]
            );
        } catch (_) {}
    }

    const list = readJsonFile("categories.json", DEFAULT_CATEGORIES);
    list.push(newCat);
    writeJsonFile("categories.json", list);

    await recordAuditLog("create", "category", id, userId, null, newCat);
    return newCat;
}

async function updateCategory(id, data, userId = "system") {
    const list = readJsonFile("categories.json", DEFAULT_CATEGORIES);
    const idx = list.findIndex(c => c.id === id);
    if (idx === -1) throw new Error("Category not found");

    const updated = {
        ...list[idx],
        ...data,
        updated_at: new Date().toISOString()
    };
    list[idx] = updated;
    writeJsonFile("categories.json", list);

    if (isDbOnline()) {
        try {
            await pool.query(
                `UPDATE veg_pos_categories 
                 SET name_en = COALESCE($1, name_en),
                     name_ta = COALESCE($2, name_ta),
                     icon = COALESCE($3, icon),
                     display_order = COALESCE($4, display_order),
                     is_active = COALESCE($5, is_active),
                     updated_at = NOW()
                 WHERE id = $6`,
                [data.name_en, data.name_ta, data.icon, data.display_order, data.is_active, id]
            );
        } catch (_) {}
    }

    await recordAuditLog("update", "category", id, userId, null, data);
    return updated;
}

async function deleteCategory(id, userId = "system") {
    const list = readJsonFile("categories.json", DEFAULT_CATEGORIES);
    const filtered = list.filter(c => c.id !== id);
    writeJsonFile("categories.json", filtered);

    if (isDbOnline()) {
        try {
            await pool.query("DELETE FROM veg_pos_categories WHERE id = $1", [id]);
        } catch (_) {}
    }

    await recordAuditLog("delete", "category", id, userId, null, { id });
    return { success: true };
}

/* ============================================================
   PRODUCTS CRUD
============================================================ */

async function getProducts(options = {}) {
    const { category_id, search, active_only = false } = options;

    let products = [];
    try {
        let q = "SELECT * FROM veg_pos_products WHERE 1=1";
            const params = [];
            if (active_only) {
                params.push(true);
                q += ` AND is_active = $${params.length} AND is_available = true`;
            }
            if (category_id && category_id !== "cat_all") {
                params.push(category_id);
                q += ` AND category_id = $${params.length}`;
            }
            if (search) {
                params.push(`%${search.toLowerCase()}%`);
                q += ` AND (LOWER(name_en) LIKE $${params.length} OR LOWER(name_ta) LIKE $${params.length} OR LOWER(code) LIKE $${params.length})`;
            }
            q += " ORDER BY is_favorite DESC, display_order ASC, name_en ASC";

            const res = await pool.query(q, params);
            if (res.rows.length > 0) {
                products = res.rows.map(r => ({
                    ...r,
                    price_per_kg: parseFloat(r.price_per_kg),
                    purchase_price: parseFloat(r.purchase_price || 0),
                    stock_qty: parseFloat(r.stock_qty || 0),
                    min_stock_alert: parseFloat(r.min_stock_alert || 5)
                }));
            }
        } catch (_) {}

    if (products.length === 0) {
        products = readJsonFile("products.json", DEFAULT_PRODUCTS);
        if (active_only) {
            products = products.filter(p => p.is_active !== false && p.is_available !== false);
        }
        if (category_id && category_id !== "cat_all") {
            products = products.filter(p => p.category_id === category_id);
        }
        if (search) {
            const s = search.toLowerCase();
            products = products.filter(p =>
                (p.name_en && p.name_en.toLowerCase().includes(s)) ||
                (p.name_ta && p.name_ta.toLowerCase().includes(s)) ||
                (p.code && p.code.toLowerCase().includes(s))
            );
        }
        products.sort((a, b) => {
            if (a.is_favorite !== b.is_favorite) return a.is_favorite ? -1 : 1;
            return (a.display_order || 0) - (b.display_order || 0);
        });
    }

    return products;
}

async function getProductById(id) {
    if (isDbOnline()) {
        try {
            const res = await pool.query("SELECT * FROM veg_pos_products WHERE id = $1", [id]);
            if (res.rows.length > 0) {
                const r = res.rows[0];
                return {
                    ...r,
                    price_per_kg: parseFloat(r.price_per_kg),
                    purchase_price: parseFloat(r.purchase_price || 0),
                    stock_qty: parseFloat(r.stock_qty || 0),
                    min_stock_alert: parseFloat(r.min_stock_alert || 5)
                };
            }
        } catch (_) {}
    }
    const products = readJsonFile("products.json", DEFAULT_PRODUCTS);
    return products.find(p => p.id === id || p.code === id) || null;
}

function saveBase64Image(rawImage, prefix = "veg") {
    if (!rawImage || typeof rawImage !== "string") return null;
    const trimmed = rawImage.trim();

    // 1. If it's a device private sandbox path (e.g. /data/user/0/..., file://...), ignore / discard it!
    if (trimmed.startsWith("/data/") || trimmed.includes("/app_flutter/") || trimmed.includes("veg_pos_images") || trimmed.startsWith("file://")) {
        return null; // Don't persist private phone paths
    }

    // 2. If it's a base64 image (starts with data:image/ or is long base64 string)
    if (trimmed.startsWith("data:image/") || (trimmed.length > 200 && !trimmed.startsWith("http") && !trimmed.startsWith("/"))) {
        try {
            const uploadDir = path.resolve(__dirname, "..", "public", "uploads", "veg_pos");
            ensureDir(uploadDir);

            let ext = ".jpg";
            const match = trimmed.match(/^data:image\/(\w+);base64,/);
            if (match && match[1]) {
                const sub = match[1].toLowerCase();
                ext = sub === "png" ? ".png" : sub === "webp" ? ".webp" : ".jpg";
            }

            const cleanBase64 = trimmed.includes(",") ? trimmed.split(",")[1] : trimmed;
            const buffer = Buffer.from(cleanBase64, "base64");
            const filename = `${prefix}_${Date.now()}_${Math.random().toString(36).substring(2, 8)}${ext}`;
            const targetPath = path.join(uploadDir, filename);

            fs.writeFileSync(targetPath, buffer);
            return `/uploads/veg_pos/${filename}`;
        } catch (e) {
            console.error(`[VEG_POS] Error saving base64 image:`, e.message);
            // Return raw trimmed data URI so client can still render it
            return trimmed;
        }
    }

    // 3. Already a valid URL or relative path
    return trimmed;
}

async function createProduct(data, userId = "system") {
    if (!data.name_en || data.price_per_kg === undefined) {
        throw new Error("Product English name and price per kg are required");
    }

    const id = data.id || `veg_${Date.now()}`;
    const code = (data.code || id.slice(-6)).toUpperCase();

    let finalImageUrl = saveBase64Image(data.image_url || data.image_base64, "veg");
    if (!finalImageUrl) {
        finalImageUrl = "/assets/images/veg/vegetable_default.jpg";
    }

    const newProd = {
        id,
        code,
        name_en: data.name_en.trim(),
        name_ta: (data.name_ta || "").trim(),
        category_id: data.category_id || "cat_fresh",
        price_per_kg: parseFloat(data.price_per_kg),
        purchase_price: parseFloat(data.purchase_price || 0),
        unit: data.unit || "kg",
        unit_type: data.unit_type || (data.unit === "piece" || data.unit === "bunch" ? "quantity" : "weight"),
        is_available: data.is_available !== false,
        is_active: data.is_active !== false,
        is_favorite: !!data.is_favorite,
        display_order: parseInt(data.display_order, 10) || 50,
        stock_qty: parseFloat(data.stock_qty || 100),
        min_stock_alert: parseFloat(data.min_stock_alert || 10),
        image_url: finalImageUrl,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
    };

    if (isDbOnline()) {
        try {
            await pool.query(
                `INSERT INTO veg_pos_products 
                 (id, code, name_en, name_ta, category_id, price_per_kg, purchase_price, unit, unit_type, is_available, is_active, is_favorite, display_order, stock_qty, min_stock_alert, image_url)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
                [
                    newProd.id, newProd.code, newProd.name_en, newProd.name_ta, newProd.category_id,
                    newProd.price_per_kg, newProd.purchase_price, newProd.unit, newProd.unit_type, newProd.is_available,
                    newProd.is_active, newProd.is_favorite, newProd.display_order,
                    newProd.stock_qty, newProd.min_stock_alert, newProd.image_url
                ]
            );
        } catch (_) {}
    }

    const products = readJsonFile("products.json", DEFAULT_PRODUCTS);
    products.push(newProd);
    writeJsonFile("products.json", products);

    await recordAuditLog("create", "product", id, userId, null, newProd);
    return newProd;
}

async function updateProduct(id, data, userId = "system") {
    const products = readJsonFile("products.json", DEFAULT_PRODUCTS);
    let idx = products.findIndex(p => p.id === id);
    let prev = idx !== -1 ? products[idx] : null;

    if (!prev && isDbOnline()) {
        try {
            const dbRes = await pool.query("SELECT * FROM veg_pos_products WHERE id = $1", [id]);
            if (dbRes.rows.length > 0) {
                prev = {
                    ...dbRes.rows[0],
                    price_per_kg: parseFloat(dbRes.rows[0].price_per_kg),
                    stock_qty: parseFloat(dbRes.rows[0].stock_qty || 0),
                    min_stock_alert: parseFloat(dbRes.rows[0].min_stock_alert || 5)
                };
            }
        } catch (_) {}
    }

    if (!prev) throw new Error("Product not found");

    let finalImageUrl = prev.image_url;
    if (data.image_url !== undefined || data.image_base64 !== undefined) {
        const processed = saveBase64Image(data.image_url || data.image_base64, "veg");
        if (processed) {
            finalImageUrl = processed;
        } else if (data.image_url === "") {
            finalImageUrl = "";
        }
    }

    const updated = {
        ...prev,
        ...data,
        price_per_kg: data.price_per_kg !== undefined ? parseFloat(data.price_per_kg) : prev.price_per_kg,
        purchase_price: data.purchase_price !== undefined ? parseFloat(data.purchase_price || 0) : parseFloat(prev.purchase_price || 0),
        stock_qty: data.stock_qty !== undefined ? parseFloat(data.stock_qty) : prev.stock_qty,
        min_stock_alert: data.min_stock_alert !== undefined ? parseFloat(data.min_stock_alert) : prev.min_stock_alert,
        image_url: finalImageUrl,
        updated_at: new Date().toISOString()
    };

    if (idx !== -1) {
        products[idx] = updated;
    } else {
        products.push(updated);
    }
    writeJsonFile("products.json", products);

    if (isDbOnline()) {
        try {
            await pool.query(
                `UPDATE veg_pos_products
                 SET name_en = COALESCE($1, name_en),
                     name_ta = COALESCE($2, name_ta),
                     category_id = COALESCE($3, category_id),
                     price_per_kg = COALESCE($4, price_per_kg),
                     purchase_price = COALESCE($5, purchase_price),
                     unit = COALESCE($6, unit),
                     unit_type = COALESCE($7, unit_type),
                     is_available = COALESCE($8, is_available),
                     is_active = COALESCE($9, is_active),
                     is_favorite = COALESCE($10, is_favorite),
                     display_order = COALESCE($11, display_order),
                     stock_qty = COALESCE($12, stock_qty),
                     min_stock_alert = COALESCE($13, min_stock_alert),
                     image_url = COALESCE($14, image_url),
                     code = COALESCE($15, code),
                     updated_at = NOW()
                 WHERE id = $16`,
                [
                    data.name_en, data.name_ta, data.category_id, data.price_per_kg,
                    data.purchase_price !== undefined ? parseFloat(data.purchase_price || 0) : null,
                    data.unit, data.unit_type, data.is_available, data.is_active,
                    data.is_favorite, data.display_order, data.stock_qty,
                    data.min_stock_alert, finalImageUrl, data.code, id
                ]
            );
        } catch (_) {}
    }

    await recordAuditLog("update", "product", id, userId, null, { before: prev, after: updated });
    return updated;
}

async function deleteProduct(id, userId = "system") {
    const products = readJsonFile("products.json", DEFAULT_PRODUCTS);
    const filtered = products.filter(p => p.id !== id);
    writeJsonFile("products.json", filtered);

    if (isDbOnline()) {
        try {
            await pool.query("DELETE FROM veg_pos_products WHERE id = $1", [id]);
        } catch (_) {}
    }

    await recordAuditLog("delete", "product", id, userId, null, { id });
    return { success: true };
}

/* ============================================================
   BILLS & POS SALES ENGINE
============================================================ */

/**
 * Generate collision-safe sequential Bill Number:
 * Format: VEG-YYYYMMDD-[DEVICE_PREFIX]-XXXX
 */
function normalizeVegPosService(raw, billNumber = "") {
    const s = String(raw || "").toLowerCase().trim();
    if (s === "meat_seafood" || s === "kc" || s === "kari_and_catch" || s === "kari_catch") {
        return "meat_seafood";
    }
    if (s === "thulirva" || s === "daily_essentials" || s === "dairy_agro" || s === "dairy" || s === "veg") {
        return "thulirva";
    }
    if (String(billNumber || "").toUpperCase().startsWith("KC-")) {
        return "meat_seafood";
    }
    return "thulirva";
}

function generateBillNumber(deviceId = "MAIN", serviceType = "thulirva") {
    const now = new Date();
    const yyyy = now.getFullYear();
    const mm = String(now.getMonth() + 1).padStart(2, "0");
    const dd = String(now.getDate()).padStart(2, "0");
    const dateStr = `${yyyy}${mm}${dd}`;

    // Clean device prefix to 3 chars
    const devClean = (deviceId || "POS").replace(/[^a-zA-Z0-9]/g, "").slice(0, 3).toUpperCase();
    const prefix = normalizeVegPosService(serviceType) === "meat_seafood" ? "KC" : "THU";
    const bills = readJsonFile("bills.json", []);
    const countToday = bills.filter(b => b.bill_date === `${yyyy}-${mm}-${dd}` && normalizeVegPosService(b.service_type, b.bill_number) === normalizeVegPosService(serviceType)).length + 1;
    const seq = String(countToday).padStart(4, "0");

    return `${prefix}-${dateStr}-${devClean}-${seq}`;
}

/**
 * Complete and save a POS Bill transaction.
 * Creates immutable snapshot of all products and line prices.
 */
async function createBill(billData, userOrDevice = {}) {
    const items = billData.items || [];
    if (!Array.isArray(items) || items.length === 0) {
        throw new Error("Cannot create bill: No items provided in cart");
    }

    const deviceId = billData.device_id || userOrDevice.deviceId || "DEV-01";
    const userId = billData.user_id || userOrDevice.userId || "cashier";
    const cashierName = billData.cashier_name || "Counter Cashier";

    // Deduplicate / check offline ID
    const bills = readJsonFile("bills.json", []);
    if (billData.offline_id) {
        const existing = bills.find(b => b.offline_id === billData.offline_id || b.id === billData.offline_id);
        if (existing) {
            return {
                isDuplicate: true,
                bill: existing,
                message: "Bill already synced"
            };
        }
    }

    const billService = normalizeVegPosService(billData.service_type, billData.bill_number);
    // Reject mixed-service carts if items carry explicit conflicting service_type
    for (const it of items) {
        if (it.service_type) {
            const itSvc = normalizeVegPosService(it.service_type);
            if (itSvc !== billService) {
                throw new Error("Cross-service billing blocked: cannot mix Thulirva and Kari & Catch products in one invoice.");
            }
        }
    }

    const billId = billData.id || `bill_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
    const billNumber = billData.bill_number || generateBillNumber(deviceId, billService);

    // Snapshot items & calculate totals decimal-safely
    let subtotal = 0.0;
    let totalWeightKg = 0.0;
    let totalPurchaseCost = 0.0;
    const snapItems = [];

    const products = await getProducts({ active_only: false });
    const prodMap = new Map(products.map(p => [p.id, p]));

    for (const item of items) {
        const prod = prodMap.get(item.product_id) || {};
        const unit = item.unit || prod.unit || "kg";
        const unitType = item.unit_type || prod.unit_type || "weight";
        const pricePerUnit = parseFloat(item.price_per_unit || prod.price_per_kg || 0);
        const purchaseCostPerUnit = parseFloat(
            item.purchase_cost_per_unit !== undefined && item.purchase_cost_per_unit !== null
                ? item.purchase_cost_per_unit
                : (prod.purchase_price || 0)
        );

        // Calculate normalized weight/quantity
        const manualOverride = item.manual_unit || (item.is_manual ? item.unit : null);
        const interpretation = interpretSmartWeight(
            item.input_value || item.weight || item.quantity,
            unitType,
            manualOverride
        );

        const normalizedQty = unitType === "quantity"
            ? (interpretation.normalizedQty || 1)
            : (interpretation.normalizedKg || 0.1);

        const itemTotal = calculateItemAmount(pricePerUnit, normalizedQty);
        const purchaseCostTotal = Math.round(((purchaseCostPerUnit * normalizedQty) + Number.EPSILON) * 100) / 100;
        const itemGrossProfit = Math.round(((itemTotal - purchaseCostTotal) + Number.EPSILON) * 100) / 100;

        subtotal += itemTotal;
        totalPurchaseCost += purchaseCostTotal;
        if (unitType === "weight") {
            totalWeightKg += normalizedQty;
        }

        snapItems.push({
            product_id: item.product_id,
            name_en: item.name_en || prod.name_en || "Vegetable",
            name_ta: item.name_ta || prod.name_ta || "",
            unit,
            unit_type: unitType,
            input_value: interpretation.inputValue,
            weight_in_grams: interpretation.weightInGrams || (normalizedQty * 1000),
            normalized_weight_kg: normalizedQty,
            price_per_unit: pricePerUnit,
            item_total: itemTotal,
            purchase_cost_per_unit: purchaseCostPerUnit,
            purchase_cost_total: purchaseCostTotal,
            gross_profit: itemGrossProfit
        });
    }

    subtotal = Math.round((subtotal + Number.EPSILON) * 100) / 100;
    totalPurchaseCost = Math.round((totalPurchaseCost + Number.EPSILON) * 100) / 100;
    totalWeightKg = Math.round(totalWeightKg * 1000) / 1000;

    // Discount calculations
    let discountAmount = 0.0;
    const discountType = billData.discount_type || "none"; // 'percentage' | 'fixed' | 'none'
    const discountValue = parseFloat(billData.discount_value || 0);

    if (discountType === "percentage" && discountValue > 0) {
        discountAmount = Math.round((subtotal * (discountValue / 100.0) + Number.EPSILON) * 100) / 100;
    } else if (discountType === "fixed" && discountValue > 0) {
        discountAmount = discountValue;
    }
    if (discountAmount > subtotal) {
        discountAmount = subtotal;
    }

    const grandTotal = Math.round((subtotal - discountAmount + Number.EPSILON) * 100) / 100;
    const billGrossProfit = Math.round(((grandTotal - totalPurchaseCost) + Number.EPSILON) * 100) / 100;

    // Payment Calculations
    const paymentMethod = (billData.payment_method || "cash").toLowerCase();
    const amountReceived = parseFloat(billData.amount_received || (paymentMethod === "cash" ? grandTotal : grandTotal));
    let changeReturned = 0.0;
    if (paymentMethod === "cash" && amountReceived >= grandTotal) {
        changeReturned = Math.round((amountReceived - grandTotal + Number.EPSILON) * 100) / 100;
    }

    const now = new Date();
    const billDate = now.toISOString().slice(0, 10);

    const completeBill = {
        id: billId,
        offline_id: billData.offline_id || billId,
        bill_number: billNumber,
        service_type: billService,
        device_id: deviceId,
        user_id: userId,
        cashier_name: cashierName,
        subtotal,
        discount_amount: discountAmount,
        discount_type: discountType,
        discount_value: discountValue,
        grand_total: grandTotal,
        total_purchase_cost: totalPurchaseCost,
        gross_profit: billGrossProfit,
        payment_method: paymentMethod,
        amount_received: amountReceived,
        change_returned: changeReturned,
        upi_reference: billData.upi_reference || "",
        customer_phone: billData.customer_phone || "",
        customer_name: billData.customer_name || "",
        invoice_status: billData.invoice_status || "completed",
        total_items: snapItems.length,
        total_weight_kg: totalWeightKg,
        items: snapItems,
        status: "completed",
        sync_status: "synced",
        bill_date: billDate,
        created_at: billData.created_at || now.toISOString()
    };

    // Deduct stock if enabled
    const settings = readJsonFile("settings.json", DEFAULT_SETTINGS);
    if (settings.stock_tracking_enabled !== false) {
        for (const item of snapItems) {
            await adjustStockInternal(item.product_id, -item.normalized_weight_kg, "sale", billNumber, userId);
        }
    }

    // Persist to local JSON
    bills.unshift(completeBill);
    writeJsonFile("bills.json", bills);

    // Persist to Postgres if online
    if (isDbOnline()) {
        try {
            await pool.query(
                `INSERT INTO veg_pos_bills 
                 (id, bill_number, device_id, user_id, cashier_name, subtotal, discount_amount, discount_type, discount_value, grand_total, total_purchase_cost, gross_profit, payment_method, amount_received, change_returned, upi_reference, total_items, total_weight_kg, status, sync_status, bill_date, created_at)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)
                 ON CONFLICT (id) DO NOTHING`,
                [
                    completeBill.id, completeBill.bill_number, completeBill.device_id, completeBill.user_id,
                    completeBill.cashier_name, completeBill.subtotal, completeBill.discount_amount,
                    completeBill.discount_type, completeBill.discount_value, completeBill.grand_total,
                    completeBill.total_purchase_cost, completeBill.gross_profit,
                    completeBill.payment_method, completeBill.amount_received, completeBill.change_returned,
                    completeBill.upi_reference, completeBill.total_items, completeBill.total_weight_kg,
                    completeBill.status, completeBill.sync_status, completeBill.bill_date, completeBill.created_at
                ]
            );

            for (const item of snapItems) {
                await pool.query(
                    `INSERT INTO veg_pos_bill_items
                     (bill_id, product_id, name_en, name_ta, unit, unit_type, input_value, weight_in_grams, normalized_weight_kg, price_per_unit, item_total, purchase_cost_per_unit, purchase_cost_total, gross_profit)
                     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
                    [
                        completeBill.id, item.product_id, item.name_en, item.name_ta, item.unit,
                        item.unit_type, item.input_value, item.weight_in_grams, item.normalized_weight_kg,
                        item.price_per_unit, item.item_total, item.purchase_cost_per_unit,
                        item.purchase_cost_total, item.gross_profit
                    ]
                );
            }
        } catch (dbErr) {
            console.warn("[VEG_POS] PostgreSQL bill save fallback to JSON:", dbErr.message);
        }
    }

    return {
        success: true,
        bill: completeBill
    };
}

/**
 * Adjust stock internally and record audit movement
 */
async function adjustStockInternal(productId, changeQty, movementType, refId, userId) {
    const products = readJsonFile("products.json", DEFAULT_PRODUCTS);
    const idx = products.findIndex(p => p.id === productId);
    if (idx === -1) return;

    const prevStock = parseFloat(products[idx].stock_qty || 0);
    const newStock = Math.round((prevStock + changeQty + Number.EPSILON) * 1000) / 1000;

    products[idx].stock_qty = newStock;
    products[idx].updated_at = new Date().toISOString();
    writeJsonFile("products.json", products);

    // Record movement
    const movements = readJsonFile("inventory_movements.json", []);
    const mov = {
        id: movements.length + 1,
        product_id: productId,
        movement_type: movementType,
        quantity_change: changeQty,
        previous_stock: prevStock,
        new_stock: newStock,
        reference_id: refId || "",
        user_id: userId || "system",
        created_at: new Date().toISOString()
    };
    movements.unshift(mov);
    writeJsonFile("inventory_movements.json", movements);

    if (isDbOnline()) {
        try {
            await pool.query(
                "UPDATE veg_pos_products SET stock_qty = $1, updated_at = NOW() WHERE id = $2",
                [newStock, productId]
            );
            await pool.query(
                `INSERT INTO veg_pos_inventory_movements 
                 (product_id, movement_type, quantity_change, previous_stock, new_stock, reference_id, user_id)
                 VALUES ($1,$2,$3,$4,$5,$6,$7)`,
                [productId, movementType, changeQty, prevStock, newStock, refId, userId]
            );
        } catch (_) {}
    }
}

async function getBills(options = {}) {
    const { date_from, date_to, search, payment_method, status = "all", service_type = "all", limit = 50, offset = 0 } = options;

    let bills = [];
    try {
        const billsRes = await pool.query(`
                SELECT b.*,
                       COALESCE(
                           json_agg(
                               json_build_object(
                                   'product_id', bi.product_id,
                                   'name_en', bi.name_en,
                                   'name_ta', bi.name_ta,
                                   'unit', bi.unit,
                                   'unit_type', bi.unit_type,
                                   'input_value', bi.input_value,
                                   'weight_in_grams', bi.weight_in_grams,
                                   'normalized_weight_kg', bi.normalized_weight_kg,
                                   'price_per_unit', bi.price_per_unit,
                                   'item_total', bi.item_total
                               )
                           ) FILTER (WHERE bi.id IS NOT NULL),
                           '[]'::json
                       ) AS items
                FROM veg_pos_bills b
                LEFT JOIN veg_pos_bill_items bi ON bi.bill_id = b.id
                GROUP BY b.id
                ORDER BY b.created_at DESC
                LIMIT 500
            `);
            if (billsRes.rows && billsRes.rows.length > 0) {
                bills = billsRes.rows.map(r => ({
                    ...r,
                    bill_date: r.bill_date instanceof Date ? r.bill_date.toISOString().slice(0, 10) : String(r.bill_date || "").slice(0, 10),
                    subtotal: parseFloat(r.subtotal || 0),
                    discount_amount: parseFloat(r.discount_amount || 0),
                    discount_value: parseFloat(r.discount_value || 0),
                    grand_total: parseFloat(r.grand_total || 0),
                    amount_received: parseFloat(r.amount_received || 0),
                    change_returned: parseFloat(r.change_returned || 0),
                    total_weight_kg: parseFloat(r.total_weight_kg || 0)
                }));
            }
        } catch (err) {
            console.warn("[VEG_POS] DB getBills fallback to JSON:", err.message);
        }

    if (bills.length === 0) {
        bills = readJsonFile("bills.json", []);
    }

    if (status && status !== "all") {
        bills = bills.filter(b => b.status === status);
    }
    if (service_type && service_type !== "all") {
        const wantedSvc = normalizeVegPosService(service_type);
        bills = bills.filter(b => normalizeVegPosService(b.service_type, b.bill_number) === wantedSvc);
    }
    if (payment_method && payment_method !== "all") {
        bills = bills.filter(b => (b.payment_method || "").toLowerCase() === payment_method.toLowerCase());
    }
    if (date_from) {
        bills = bills.filter(b => b.bill_date >= date_from);
    }
    if (date_to) {
        bills = bills.filter(b => b.bill_date <= date_to);
    }
    if (search) {
        const s = search.toLowerCase();
        bills = bills.filter(b =>
            (b.bill_number && b.bill_number.toLowerCase().includes(s)) ||
            (b.cashier_name && b.cashier_name.toLowerCase().includes(s)) ||
            (b.items && b.items.some(i => (i.name_en || "").toLowerCase().includes(s) || (i.name_ta || "").includes(s)))
        );
    }

    const total = bills.length;
    const paginated = bills.slice(offset, offset + limit);

    return {
        total,
        limit,
        offset,
        bills: paginated
    };
}

async function getBillById(id) {
    if (isDbOnline()) {
        try {
            const res = await pool.query(`
                SELECT b.*,
                       COALESCE(
                           json_agg(
                               json_build_object(
                                   'product_id', bi.product_id,
                                   'name_en', bi.name_en,
                                   'name_ta', bi.name_ta,
                                   'unit', bi.unit,
                                   'unit_type', bi.unit_type,
                                   'input_value', bi.input_value,
                                   'weight_in_grams', bi.weight_in_grams,
                                   'normalized_weight_kg', bi.normalized_weight_kg,
                                   'price_per_unit', bi.price_per_unit,
                                   'item_total', bi.item_total
                               )
                           ) FILTER (WHERE bi.id IS NOT NULL),
                           '[]'::json
                       ) AS items
                FROM veg_pos_bills b
                LEFT JOIN veg_pos_bill_items bi ON bi.bill_id = b.id
                WHERE b.id = $1 OR b.bill_number = $1
                GROUP BY b.id
            `, [id]);
            if (res.rows.length > 0) return res.rows[0];
        } catch (_) {}
    }
    const bills = readJsonFile("bills.json", []);
    return bills.find(b => b.id === id || b.bill_number === id) || null;
}

async function deleteBill(id, userId = "admin", reason = "Deleted from Billing App") {
    const bills = readJsonFile("bills.json", []);
    const idx = bills.findIndex(b => b.id === id || b.bill_number === id || b.offline_id === id);
    let targetBill = idx !== -1 ? bills[idx] : null;

    if (!targetBill && isDbOnline()) {
        targetBill = await getBillById(id);
    }

    if (!targetBill) {
        throw new Error("Bill not found");
    }

    // Restore stock if the bill was not already cancelled and stock tracking is enabled
    const settings = await getSettings();
    if (targetBill.status !== "cancelled" && settings.stock_tracking_enabled !== false && Array.isArray(targetBill.items)) {
        for (const item of targetBill.items) {
            if (item.product_id) {
                await adjustStockInternal(
                    item.product_id,
                    Number(item.normalized_weight_kg || item.input_value || 0),
                    "bill_deletion",
                    targetBill.bill_number || id,
                    userId
                ).catch(() => {});
            }
        }
    }

    // Remove from JSON
    const remaining = bills.filter(b => b.id !== targetBill.id && b.bill_number !== targetBill.bill_number && b.offline_id !== id);
    writeJsonFile("bills.json", remaining);

    // Remove from PostgreSQL (cascade deletes veg_pos_bill_items)
    if (isDbOnline()) {
        try {
            await pool.query(
                "DELETE FROM veg_pos_bills WHERE id = $1 OR bill_number = $2",
                [targetBill.id, targetBill.bill_number || id]
            );
        } catch (err) {
            console.warn("[VEG_POS] DB deleteBill warn:", err.message);
        }
    }

    // Record full audit snapshot so paid/synced bill deletion is safely audited
    await recordAuditLog("delete", "bill", targetBill.bill_number || targetBill.id, userId, targetBill.device_id, {
        reason,
        deleted_bill_snapshot: {
            id: targetBill.id,
            bill_number: targetBill.bill_number,
            grand_total: targetBill.grand_total,
            payment_method: targetBill.payment_method,
            status: targetBill.status,
            sync_status: targetBill.sync_status,
            bill_date: targetBill.bill_date,
            items_count: Array.isArray(targetBill.items) ? targetBill.items.length : targetBill.total_items
        }
    });

    return {
        message: "Bill deleted successfully",
        deleted_id: targetBill.id,
        bill_number: targetBill.bill_number
    };
}

async function updateBill(id, billData, userId = "admin") {
    const items = billData.items || [];
    if (!Array.isArray(items) || items.length === 0) {
        throw new Error("Cannot update bill: At least one product is required.");
    }

    const bills = readJsonFile("bills.json", []);
    const idx = bills.findIndex(b => b.id === id || b.bill_number === id || b.offline_id === id);
    let existingBill = idx !== -1 ? bills[idx] : null;
    if (!existingBill) {
        existingBill = await getBillById(id);
    }
    if (!existingBill) {
        throw new Error("Bill not found");
    }
    if (existingBill.status === "cancelled") {
        throw new Error("Cancelled bills cannot be edited");
    }

    const settings = await getSettings();
    const products = await getProducts({ active_only: false });
    const prodMap = new Map(products.map(p => [p.id, p]));

    // 1. Restore stock for previous items
    if (settings.stock_tracking_enabled !== false && Array.isArray(existingBill.items)) {
        for (const prevItem of existingBill.items) {
            if (prevItem.product_id) {
                await adjustStockInternal(
                    prevItem.product_id,
                    Number(prevItem.normalized_weight_kg || prevItem.input_value || 0),
                    "bill_edit_restore",
                    existingBill.bill_number || id,
                    userId
                ).catch(() => {});
            }
        }
    }

    // 2. Recalculate new items snapshot & totals
    let subtotal = 0.0;
    let totalPurchaseCost = 0.0;
    let totalWeightKg = 0.0;
    const snapItems = [];

    for (const item of items) {
        const prod = prodMap.get(item.product_id) || {};
        const unit = item.unit || prod.unit || "kg";
        const unitType = item.unit_type || prod.unit_type || "weight";
        const pricePerUnit = parseFloat(prod.price_per_kg ?? item.price_per_unit ?? 0);
        const purchaseCostPerUnit = parseFloat(prod.purchase_cost_per_kg ?? item.purchase_cost_per_unit ?? 0);

        const manualOverride = item.manual_unit || (item.is_manual ? item.unit : null);
        const interpretation = interpretSmartWeight(
            item.input_value ?? item.normalized_weight_kg ?? item.weight ?? item.quantity,
            unitType,
            manualOverride
        );

        const normalizedQty = unitType === "quantity"
            ? (interpretation.normalizedQty || Number(item.normalized_weight_kg) || 1)
            : (interpretation.normalizedKg || Number(item.normalized_weight_kg) || 0.1);

        const itemTotal = calculateItemAmount(pricePerUnit, normalizedQty);
        const itemCostTotal = Math.round((purchaseCostPerUnit * normalizedQty + Number.EPSILON) * 100) / 100;
        subtotal += itemTotal;
        totalPurchaseCost += itemCostTotal;
        if (unitType === "weight") {
            totalWeightKg += normalizedQty;
        }

        snapItems.push({
            product_id: item.product_id,
            name_en: item.name_en || prod.name_en || "Vegetable",
            name_ta: item.name_ta || prod.name_ta || "",
            unit,
            unit_type: unitType,
            input_value: interpretation.inputValue || normalizedQty,
            weight_in_grams: interpretation.weightInGrams || Math.round(normalizedQty * 1000),
            normalized_weight_kg: normalizedQty,
            price_per_unit: pricePerUnit,
            purchase_cost_per_unit: purchaseCostPerUnit,
            purchase_cost_total: itemCostTotal,
            item_total: itemTotal
        });
    }

    subtotal = Math.round((subtotal + Number.EPSILON) * 100) / 100;
    totalPurchaseCost = Math.round((totalPurchaseCost + Number.EPSILON) * 100) / 100;
    totalWeightKg = Math.round(totalWeightKg * 1000) / 1000;

    // 3. Discount & Grand Total
    let discountAmount = 0.0;
    const discountType = billData.discount_type !== undefined ? billData.discount_type : (existingBill.discount_type || "none");
    const discountValue = billData.discount_value !== undefined ? parseFloat(billData.discount_value || 0) : parseFloat(existingBill.discount_value || 0);
    if (discountType === "percentage" && discountValue > 0) {
        discountAmount = Math.round((subtotal * (discountValue / 100.0) + Number.EPSILON) * 100) / 100;
    } else if (discountType === "fixed" && discountValue > 0) {
        discountAmount = discountValue;
    }
    if (discountAmount > subtotal) discountAmount = subtotal;
    const grandTotal = Math.round((subtotal - discountAmount + Number.EPSILON) * 100) / 100;
    const billGrossProfit = Math.round(((grandTotal - totalPurchaseCost) + Number.EPSILON) * 100) / 100;

    const paymentMethod = (billData.payment_method || existingBill.payment_method || "cash").toLowerCase();
    const amountReceived = billData.amount_received !== undefined
        ? parseFloat(billData.amount_received)
        : (paymentMethod === "cash" ? grandTotal : grandTotal);
    const changeReturned = (paymentMethod === "cash" && amountReceived >= grandTotal)
        ? Math.round((amountReceived - grandTotal + Number.EPSILON) * 100) / 100
        : 0.0;

    // 4. Deduct stock for updated items
    if (settings.stock_tracking_enabled !== false) {
        for (const newItem of snapItems) {
            if (newItem.product_id) {
                await adjustStockInternal(
                    newItem.product_id,
                    -Number(newItem.normalized_weight_kg || 0),
                    "bill_edit_sale",
                    existingBill.bill_number || id,
                    userId
                ).catch(() => {});
            }
        }
    }

    const updatedBill = {
        ...existingBill,
        subtotal,
        discount_amount: discountAmount,
        discount_type: discountType,
        discount_value: discountValue,
        grand_total: grandTotal,
        total_purchase_cost: totalPurchaseCost,
        gross_profit: billGrossProfit,
        payment_method: paymentMethod,
        amount_received: amountReceived,
        change_returned: changeReturned,
        upi_reference: billData.upi_reference !== undefined ? billData.upi_reference : (existingBill.upi_reference || ""),
        total_items: snapItems.length,
        total_weight_kg: totalWeightKg,
        items: snapItems,
        updated_at: new Date().toISOString()
    };

    if (idx !== -1) {
        bills[idx] = updatedBill;
    } else {
        bills.unshift(updatedBill);
    }
    writeJsonFile("bills.json", bills);

    try {
        await pool.query(
            `UPDATE veg_pos_bills
             SET subtotal = $1, discount_amount = $2, discount_type = $3, discount_value = $4,
                 grand_total = $5, payment_method = $6, amount_received = $7, change_returned = $8,
                 upi_reference = $9, total_items = $10, total_weight_kg = $11
             WHERE id = $12`,
            [
                subtotal, discountAmount, discountType, discountValue,
                grandTotal, paymentMethod, amountReceived, changeReturned,
                updatedBill.upi_reference, snapItems.length, totalWeightKg, existingBill.id
            ]
        );
        await pool.query("DELETE FROM veg_pos_bill_items WHERE bill_id = $1", [existingBill.id]);
        for (const it of snapItems) {
            await pool.query(
                `INSERT INTO veg_pos_bill_items
                 (bill_id, product_id, name_en, name_ta, unit, unit_type, input_value, weight_in_grams, normalized_weight_kg, price_per_unit, item_total)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
                [
                    existingBill.id, it.product_id, it.name_en, it.name_ta, it.unit, it.unit_type,
                    it.input_value, it.weight_in_grams, it.normalized_weight_kg, it.price_per_unit, it.item_total
                ]
            );
        }
    } catch (err) {
        console.warn("[VEG_POS] DB updateBill warn:", err.message);
    }

    await recordAuditLog("update", "bill", existingBill.bill_number || existingBill.id, userId, existingBill.device_id, {
        previous_total: existingBill.grand_total,
        new_total: grandTotal,
        previous_items: existingBill.total_items,
        new_items: snapItems.length
    });

    return {
        bill: updatedBill,
        data: updatedBill,
        message: "Bill updated successfully"
    };
}

async function cancelBill(id, reason, userId = "admin") {
    if (!reason || reason.trim().length < 3) {
        throw new Error("A valid cancellation reason is required (min 3 characters)");
    }

    const bills = readJsonFile("bills.json", []);
    const idx = bills.findIndex(b => b.id === id || b.bill_number === id);
    if (idx === -1) throw new Error("Bill not found");

    if (bills[idx].status === "cancelled") {
        throw new Error("This bill has already been cancelled");
    }

    const targetBill = bills[idx];
    targetBill.status = "cancelled";
    targetBill.cancel_reason = reason.trim();
    targetBill.cancelled_at = new Date().toISOString();
    targetBill.cancelled_by = userId;

    // Restore stock if enabled
    const settings = readJsonFile("settings.json", DEFAULT_SETTINGS);
    if (settings.stock_tracking_enabled !== false && Array.isArray(targetBill.items)) {
        for (const item of targetBill.items) {
            await adjustStockInternal(item.product_id, item.normalized_weight_kg, "cancellation", targetBill.bill_number, userId);
        }
    }

    bills[idx] = targetBill;
    writeJsonFile("bills.json", bills);

    if (isDbOnline()) {
        try {
            await pool.query(
                `UPDATE veg_pos_bills 
                 SET status = 'cancelled', cancel_reason = $1, cancelled_at = NOW(), cancelled_by = $2
                 WHERE id = $3 OR bill_number = $3`,
                [reason.trim(), userId, id]
            );
        } catch (_) {}
    }

    await recordAuditLog("cancel", "bill", targetBill.bill_number, userId, targetBill.device_id, { reason });
    return targetBill;
}

/**
 * Batch synchronize bills created offline
 */
async function syncOfflineBills(billsArray, deviceId) {
    if (!Array.isArray(billsArray)) {
        throw new Error("Invalid bills array for offline sync");
    }

    const results = {
        total: billsArray.length,
        synced: 0,
        skipped: 0,
        errors: []
    };

    for (const b of billsArray) {
        try {
            const res = await createBill(b, { deviceId: deviceId || b.device_id });
            if (res.isDuplicate) {
                results.skipped++;
            } else {
                results.synced++;
            }
        } catch (err) {
            results.errors.push({
                bill_number: b.bill_number || b.id,
                error: err.message
            });
        }
    }

    await updateDeviceHeartbeat(deviceId, { last_sync_count: results.synced });
    return results;
}

/* ============================================================
   INVENTORY & STOCK MANAGEMENT
============================================================ */

async function getInventory() {
    const products = readJsonFile("products.json", DEFAULT_PRODUCTS);
    return products.map(p => ({
        id: p.id,
        code: p.code,
        name_en: p.name_en,
        name_ta: p.name_ta,
        category_id: p.category_id,
        unit: p.unit,
        price_per_kg: p.price_per_kg,
        stock_qty: p.stock_qty || 0,
        min_stock_alert: p.min_stock_alert || 5,
        is_low_stock: (p.stock_qty || 0) <= (p.min_stock_alert || 5),
        is_out_of_stock: (p.stock_qty || 0) <= 0
    }));
}

async function adjustStock(productId, changeQty, reason, userId = "admin") {
    if (isNaN(changeQty) || changeQty === 0) {
        throw new Error("Adjustment quantity must be non-zero");
    }
    await adjustStockInternal(productId, changeQty, "adjustment", reason, userId);
    const prod = await getProductById(productId);
    await recordAuditLog("stock_adjustment", "inventory", productId, userId, null, {
        changeQty,
        reason,
        currentStock: prod?.stock_qty
    });
    return prod;
}

async function getStockMovements(productId = null, limit = 50) {
    let movements = readJsonFile("inventory_movements.json", []);
    if (productId) {
        movements = movements.filter(m => m.product_id === productId);
    }
    return movements.slice(0, limit);
}

/* ============================================================
   SALES REPORTS & DASHBOARD
============================================================ */

async function getDashboardSummary(dateStr = null) {
    const targetDate = dateStr || new Date().toISOString().slice(0, 10);
    const bills = readJsonFile("bills.json", []);
    const products = readJsonFile("products.json", DEFAULT_PRODUCTS);

    const dayBills = bills.filter(b => b.bill_date === targetDate);
    const completedDayBills = dayBills.filter(b => b.status === "completed");
    const cancelledDayBills = dayBills.filter(b => b.status === "cancelled");

    let totalRevenue = 0.0;
    let cashSales = 0.0;
    let upiSales = 0.0;
    let totalDiscount = 0.0;
    let totalItemsSold = 0;
    let totalWeightKgSold = 0.0;

    const prodSalesMap = new Map();

    for (const b of completedDayBills) {
        totalRevenue += parseFloat(b.grand_total || 0);
        totalDiscount += parseFloat(b.discount_amount || 0);
        totalWeightKgSold += parseFloat(b.total_weight_kg || 0);

        if (b.payment_method === "cash") {
            cashSales += parseFloat(b.grand_total || 0);
        } else if (b.payment_method === "upi") {
            upiSales += parseFloat(b.grand_total || 0);
        }

        if (Array.isArray(b.items)) {
            for (const it of b.items) {
                totalItemsSold++;
                const curr = prodSalesMap.get(it.product_id) || {
                    product_id: it.product_id,
                    name_en: it.name_en,
                    name_ta: it.name_ta,
                    unit: it.unit,
                    total_qty: 0,
                    total_revenue: 0
                };
                curr.total_qty += parseFloat(it.normalized_weight_kg || 0);
                curr.total_revenue += parseFloat(it.item_total || 0);
                prodSalesMap.set(it.product_id, curr);
            }
        }
    }

    const topSelling = Array.from(prodSalesMap.values())
        .sort((a, b) => b.total_revenue - a.total_revenue)
        .slice(0, 5);

    const lowStock = products.filter(p => (p.stock_qty || 0) <= (p.min_stock_alert || 5));

    return {
        date: targetDate,
        total_bills: completedDayBills.length,
        cancelled_bills: cancelledDayBills.length,
        total_revenue: Math.round((totalRevenue + Number.EPSILON) * 100) / 100,
        cash_sales: Math.round((cashSales + Number.EPSILON) * 100) / 100,
        upi_sales: Math.round((upiSales + Number.EPSILON) * 100) / 100,
        other_sales: Math.round((totalRevenue - cashSales - upiSales + Number.EPSILON) * 100) / 100,
        total_discount: Math.round((totalDiscount + Number.EPSILON) * 100) / 100,
        average_bill_value: completedDayBills.length > 0 ? Math.round(((totalRevenue / completedDayBills.length) + Number.EPSILON) * 100) / 100 : 0.0,
        total_weight_kg_sold: Math.round(totalWeightKgSold * 1000) / 1000,
        total_items_sold: totalItemsSold,
        top_selling: topSelling,
        low_stock_count: lowStock.length,
        low_stock_items: lowStock.slice(0, 5)
    };
}

async function getSalesReport(options = {}) {
    const { date_from, date_to } = options;
    const bills = readJsonFile("bills.json", []);

    let filtered = bills.filter(b => b.status === "completed");
    if (date_from) filtered = filtered.filter(b => b.bill_date >= date_from);
    if (date_to) filtered = filtered.filter(b => b.bill_date <= date_to);

    let totalRevenue = 0.0;
    let cashSales = 0.0;
    let upiSales = 0.0;
    let discountTotal = 0.0;
    const dateBreakdown = {};
    const productStats = {};

    for (const b of filtered) {
        totalRevenue += parseFloat(b.grand_total || 0);
        discountTotal += parseFloat(b.discount_amount || 0);

        if (b.payment_method === "cash") cashSales += parseFloat(b.grand_total || 0);
        else if (b.payment_method === "upi") upiSales += parseFloat(b.grand_total || 0);

        // Date breakdown
        const d = b.bill_date;
        if (!dateBreakdown[d]) {
            dateBreakdown[d] = { date: d, bills: 0, revenue: 0, cash: 0, upi: 0 };
        }
        dateBreakdown[d].bills++;
        dateBreakdown[d].revenue += parseFloat(b.grand_total || 0);
        if (b.payment_method === "cash") dateBreakdown[d].cash += parseFloat(b.grand_total || 0);
        if (b.payment_method === "upi") dateBreakdown[d].upi += parseFloat(b.grand_total || 0);

        // Product stats
        if (Array.isArray(b.items)) {
            for (const it of b.items) {
                if (!productStats[it.product_id]) {
                    productStats[it.product_id] = {
                        name_en: it.name_en,
                        name_ta: it.name_ta,
                        unit: it.unit,
                        qty: 0,
                        revenue: 0
                    };
                }
                productStats[it.product_id].qty += parseFloat(it.normalized_weight_kg || 0);
                productStats[it.product_id].revenue += parseFloat(it.item_total || 0);
            }
        }
    }

    return {
        date_from: date_from || "all",
        date_to: date_to || "all",
        total_bills: filtered.length,
        total_revenue: Math.round(totalRevenue * 100) / 100,
        cash_sales: Math.round(cashSales * 100) / 100,
        upi_sales: Math.round(upiSales * 100) / 100,
        discounts: Math.round(discountTotal * 100) / 100,
        daily_breakdown: Object.values(dateBreakdown).sort((a, b) => a.date.localeCompare(b.date)),
        products: Object.values(productStats).sort((a, b) => b.revenue - a.revenue)
    };
}

/* ============================================================
   SETTINGS MANAGEMENT
============================================================ */

async function getSettings() {
    let settings = readJsonFile("settings.json", DEFAULT_SETTINGS);

    try {
        const res = await pool.query("SELECT value FROM veg_pos_settings WHERE key = 'shop_settings'");
        if (res.rows.length > 0 && res.rows[0].value) {
            const dbVal = typeof res.rows[0].value === "string" ? JSON.parse(res.rows[0].value) : res.rows[0].value;
            settings = { ...settings, ...dbVal };
        }
    } catch (_) {}

    // Website store_settings is the Single Source of Truth for the business/store address
    try {
        const storeRes = await pool.query("SELECT value FROM store_settings WHERE key = 'store_config'");
        if (storeRes.rows.length > 0 && storeRes.rows[0].value) {
            const storeCfg = typeof storeRes.rows[0].value === "string" ? JSON.parse(storeRes.rows[0].value) : storeRes.rows[0].value;
            if (storeCfg.store_address && String(storeCfg.store_address).trim().length > 0) {
                settings.address = String(storeCfg.store_address).trim();
                settings.website_address = settings.address;
            }
        }
    } catch (_) {}

    return settings;
}

async function updateSettings(newSettings, userId = "admin") {
    const current = await getSettings();
    let upiQrImageUrl = newSettings.upi_qr_image_url !== undefined ? newSettings.upi_qr_image_url : current.upi_qr_image_url;
    if (upiQrImageUrl) {
        const processed = saveBase64Image(upiQrImageUrl, "qr");
        if (processed) upiQrImageUrl = processed;
    }

    const updated = {
        ...current,
        ...newSettings,
        upi_qr_image_url: upiQrImageUrl || "",
        updated_at: new Date().toISOString()
    };
    writeJsonFile("settings.json", updated);

    try {
        await pool.query(
            `INSERT INTO veg_pos_settings (key, value, updated_at)
             VALUES ('shop_settings', $1, NOW())
             ON CONFLICT (key) DO UPDATE SET value = $1, updated_at = NOW()`,
            [JSON.stringify(updated)]
        );
    } catch (_) {}

    await recordAuditLog("update", "settings", "shop_settings", userId, null, newSettings);
    return updated;
}

/* ============================================================
   DEVICE MANAGEMENT
============================================================ */

async function registerDevice(deviceData) {
    const devices = readJsonFile("devices.json", []);
    const deviceId = deviceData.device_id || `DEV_${Date.now()}`;
    const idx = devices.findIndex(d => d.device_id === deviceId);
    const prev = idx >= 0 ? devices[idx] : null;

    const device = {
        device_id: deviceId,
        device_name: deviceData.device_name || prev?.device_name || `Counter Device ${devices.length + 1}`,
        app_version: deviceData.app_version || "1.0.0",
        ip_address: deviceData.ip_address || "127.0.0.1",
        last_sync_at: new Date().toISOString(),
        is_active: prev ? prev.is_active !== false : true,
        permissions: prev?.permissions || deviceData.permissions || ["billing", "catalog_read", "offline_sync"],
        created_at: prev?.created_at || new Date().toISOString()
    };

    if (idx >= 0) {
        devices[idx] = { ...prev, ...device };
    } else {
        devices.push(device);
    }
    writeJsonFile("devices.json", devices);

    if (isDbOnline()) {
        try {
            await pool.query(
                `INSERT INTO veg_pos_devices (device_id, device_name, app_version, ip_address, last_sync_at, is_active)
                 VALUES ($1,$2,$3,$4,NOW(),$5)
                 ON CONFLICT (device_id) DO UPDATE SET last_sync_at = NOW(), app_version = $3, ip_address = $4`,
                [device.device_id, device.device_name, device.app_version, device.ip_address, device.is_active]
            );
        } catch (_) {}
    }

    return device;
}

async function isDeviceAuthorized(deviceId) {
    if (!deviceId) return true;
    const devices = readJsonFile("devices.json", []);
    const d = devices.find(x => x.device_id === deviceId);
    if (d && d.is_active === false) return false;
    if (isDbOnline()) {
        try {
            const res = await pool.query("SELECT is_active FROM veg_pos_devices WHERE device_id = $1 LIMIT 1", [deviceId]);
            if (res.rows[0] && res.rows[0].is_active === false) return false;
        } catch (_) {}
    }
    return true;
}

async function setDeviceActive(deviceId, isActive) {
    const devices = readJsonFile("devices.json", []);
    const idx = devices.findIndex(d => d.device_id === deviceId);
    if (idx === -1) throw new Error("Device not found");
    devices[idx].is_active = Boolean(isActive);
    devices[idx].updated_at = new Date().toISOString();
    writeJsonFile("devices.json", devices);
    if (isDbOnline()) {
        await pool.query("UPDATE veg_pos_devices SET is_active = $1 WHERE device_id = $2", [Boolean(isActive), deviceId]).catch(() => {});
    }
    return devices[idx];
}

async function updateDevicePermissions(deviceId, permissions) {
    const devices = readJsonFile("devices.json", []);
    const idx = devices.findIndex(d => d.device_id === deviceId);
    if (idx === -1) throw new Error("Device not found");
    devices[idx].permissions = Array.isArray(permissions) ? permissions : [];
    devices[idx].updated_at = new Date().toISOString();
    writeJsonFile("devices.json", devices);
    return devices[idx];
}

async function getDevices() {
    const devices = readJsonFile("devices.json", []);
    const now = Date.now();
    return devices.map(d => {
        const lastMs = d.last_sync_at ? new Date(d.last_sync_at).getTime() : 0;
        const isOnline = d.is_active !== false && (now - lastMs) < 120000;
        return { ...d, online_status: isOnline ? "online" : "offline" };
    });
}

async function updateDeviceHeartbeat(deviceId, stats = {}) {
    if (!deviceId) return;
    const devices = readJsonFile("devices.json", []);
    const idx = devices.findIndex(d => d.device_id === deviceId);
    if (idx >= 0) {
        devices[idx].last_sync_at = new Date().toISOString();
        if (stats.last_sync_count !== undefined) {
            devices[idx].last_sync_count = stats.last_sync_count;
        }
        writeJsonFile("devices.json", devices);
    }
}

/* ============================================================
   AUTHENTICATION & IN-APP ADMIN PERMISSIONS
============================================================ */

async function authenticatePosUser({ username, pin, password }) {
    const users = readJsonFile("users.json", DEFAULT_ADMIN_USERS);

    let matchedUser = null;
    if (username) {
        matchedUser = users.find(u => u.username.toLowerCase() === username.toLowerCase().trim() && u.is_active !== false);
    } else if (pin) {
        matchedUser = users.find(u => u.pin === String(pin).trim() && u.is_active !== false);
    }

    if (!matchedUser) {
        throw new Error("Invalid credentials or user not found");
    }

    // Verify PIN if provided
    if (pin) {
        if (matchedUser.pin !== String(pin).trim()) {
            throw new Error("Invalid 4-digit PIN");
        }
    } else if (password) {
        // Password verification (no hardcoded plaintext backdoor)
        if (matchedUser.password_hash) {
            const ok = await bcrypt.compare(password, matchedUser.password_hash);
            if (!ok) {
                throw new Error("Invalid password");
            }
        } else {
            throw new Error("Password login not configured for this user. Use PIN login.");
        }
    }

    // Generate JWT-like session token
    const tokenPayload = {
        userId: matchedUser.id,
        username: matchedUser.username,
        role: matchedUser.role,
        full_name: matchedUser.full_name,
        system: "veg_pos"
    };

    const { signToken } = require("../utils/jwtConfig");
    return {
        success: true,
        user: {
            id: matchedUser.id,
            username: matchedUser.username,
            full_name: matchedUser.full_name,
            role: matchedUser.role
        },
        token: signToken(tokenPayload, { expiresIn: "12h" })
    };
}

async function verifyAdminPin(pin) {
    if (!pin) return false;
    const users = readJsonFile("users.json", DEFAULT_ADMIN_USERS);
    const adminUser = users.find(u => u.role === "super_admin" || u.role === "admin");
    return adminUser && adminUser.pin === String(pin).trim();
}

/* ============================================================
   AUDIT LOGGING
============================================================ */

async function recordAuditLog(action, entity, entityId, userId = "system", deviceId = null, details = null) {
    const logs = readJsonFile("audit_logs.json", []);
    const entry = {
        id: logs.length + 1,
        action,
        entity,
        entity_id: entityId,
        user_id: userId,
        device_id: deviceId,
        details: details || {},
        created_at: new Date().toISOString()
    };
    logs.unshift(entry);
    // Keep max 1000 logs in JSON
    if (logs.length > 1000) logs.pop();
    writeJsonFile("audit_logs.json", logs);

    if (isDbOnline()) {
        try {
            await pool.query(
                `INSERT INTO veg_pos_audit_logs (action, entity, entity_id, user_id, device_id, details)
                 VALUES ($1,$2,$3,$4,$5,$6)`,
                [action, entity, entityId, userId, deviceId, JSON.stringify(details || {})]
            );
        } catch (_) {}
    }
}

/**
 * Synchronize Billing App (Veg POS) available vegetables to the Website & Customer App catalog (`products` table).
 * - Preserves Milk, Ghee, and Paneer intact.
 * - Upserts currently available & active Veg POS vegetables without creating duplicates.
 * - Archives outdated/unavailable vegetables and unwanted non-protected products.
 */
function resolveWebsiteVegImage(vp) {
    const raw = (vp.image_url || "").trim();
    if (raw.startsWith("/uploads/") || raw.startsWith("http://") || raw.startsWith("https://")) {
        return raw;
    }
    const productsImgDir = path.resolve(__dirname, "..", "..", "website", "website", "assets", "images", "products");
    const n = (vp.name_en || "").toLowerCase();
    const map = [
        ["tomato", "prod_vegetables_tomato.png"],
        ["small onion", "prod_vegetables_small_onion_shallots.png"],
        ["shallot", "prod_vegetables_small_onion_shallots.png"],
        ["onion", "prod_vegetables_onion.png"],
        ["sweet potato", "prod_vegetables_sweet_potato.png"],
        ["potato", "prod_vegetables_potato.png"],
        ["carrot", "prod_vegetables_carrot.png"],
        ["beetroot", "prod_vegetables_beetroot.png"],
        ["drumstick", "prod_vegetables_drumstick.png"],
        ["ladies finger", "prod_vegetables_ladies_finger.png"],
        ["bhindi", "prod_vegetables_ladies_finger.png"],
        ["brinjal", "prod_vegetables_brinjal.png"],
        ["kathirikai", "prod_vegetables_brinjal.png"],
        ["green chilli", "prod_vegetables_green_chilli.png"],
        ["ginger", "prod_vegetables_ginger.png"],
        ["garlic", "prod_vegetables_garlic.png"],
        ["coriander", "prod_leafy_greens_coriander_leaves.png"],
        ["mint", "prod_leafy_greens_mint_leaves.png"],
        ["pudina", "prod_leafy_greens_mint_leaves.png"],
        ["curry leaves", "prod_leafy_greens_curry_leaves.png"],
        ["spinach", "prod_leafy_greens_arai_keerai.png"],
        ["palak", "prod_leafy_greens_arai_keerai.png"],
        ["cabbage", "prod_vegetables_cabbage.png"],
        ["cauliflower", "prod_vegetables_cauliflower.png"],
        ["corn", "prod_vegetables_corn.png"],
        ["cucumber", "prod_vegetables_cucumber.png"],
        ["coconut", "prod_fruits_coconut.png"],
        ["lemon", "prod_vegetables_lemon.png"],
        ["beans", "prod_vegetables_beans.png"],
        ["surakai", "prod_vegetables_bottle_gourd.png"],
        ["pirkangai", "prod_vegetables_ridge_gourd.png"],
        ["pudalankai", "prod_vegetables_snake_gourd.png"],
        ["green peas", "prod_vegetables_green_peas.png"],
        ["vazhai kai", "prod_vegetables_raw_banana.png"],
        ["radish", "prod_vegetables_radish.png"],
        ["chow chow", "prod_vegetables_chow_chow.png"]
    ];
    for (const [kw, file] of map) {
        if (n.includes(kw) && fs.existsSync(path.join(productsImgDir, file))) {
            return `/assets/images/products/${file}`;
        }
    }
    if (vp.category_id === "cat_greens") return "/assets/images/products/cat_leafy_greens.png";
    if (vp.category_id === "cat_fruits") return "/assets/images/products/cat_fruits.png";
    return "/assets/images/products/cat_vegetables.png";
}

function mapVegCategoryIdToCatalog(vegCatId) {
    if (vegCatId === "cat_greens") return 9; // Leafy Greens
    if (vegCatId === "cat_fruits") return 10; // Fresh Fruits
    return 8; // Vegetables
}

async function syncVegPosToCatalog() {
    return {
        skipped: true,
        synced_vegetables: 0,
        archived_others: 0,
        protected_kept: 0,
        message: "Veg POS auto-sync into website/app products is disabled."
    };
}

module.exports = {
    initializeVegPosDb,
    interpretSmartWeight,
    calculateItemAmount,
    // Categories
    getCategories,
    createCategory,
    updateCategory,
    deleteCategory,
    // Products
    getProducts,
    getProductById,
    createProduct,
    updateProduct,
    deleteProduct,
    syncVegPosToCatalog,
    // Bills & Sales
    generateBillNumber,
    createBill,
    getBills,
    getBillById,
    cancelBill,
    updateBill,
    deleteBill,
    syncOfflineBills,
    // Inventory
    getInventory,
    adjustStock,
    getStockMovements,
    // Reports
    getDashboardSummary,
    getSalesReport,
    // Settings
    getSettings,
    updateSettings,
    // Devices
    registerDevice,
    isDeviceAuthorized,
    setDeviceActive,
    updateDevicePermissions,
    getDevices,
    updateDeviceHeartbeat,
    // Auth
    authenticatePosUser,
    verifyAdminPin,
    recordAuditLog
};
