-- =============================================================================
-- Migration 005: Complete Thulirva + Kari & Catch Ecosystem Transformation
-- Backward-compatible, fully idempotent (safe to re-run on live PostgreSQL).
-- =============================================================================

-- 1. Fix admin_audit_logs schema collision (database.js vs migration 002)
ALTER TABLE admin_audit_logs ADD COLUMN IF NOT EXISTS admin_id VARCHAR(100);
ALTER TABLE admin_audit_logs ADD COLUMN IF NOT EXISTS admin_email VARCHAR(200);
ALTER TABLE admin_audit_logs ADD COLUMN IF NOT EXISTS module VARCHAR(100);
ALTER TABLE admin_audit_logs ADD COLUMN IF NOT EXISTS target_user_id VARCHAR(100);
ALTER TABLE admin_audit_logs ADD COLUMN IF NOT EXISTS reason TEXT;
ALTER TABLE admin_audit_logs ADD COLUMN IF NOT EXISTS before_state JSONB;
ALTER TABLE admin_audit_logs ADD COLUMN IF NOT EXISTS after_state JSONB;
ALTER TABLE admin_audit_logs ADD COLUMN IF NOT EXISTS service_type VARCHAR(40);

-- 2. Fix orders & order_status_history & daily_subscription_deliveries mismatches
ALTER TABLE orders ADD COLUMN IF NOT EXISTS cancellation_reason TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS wallet_used NUMERIC(12,2) DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS loyalty_points_redeemed INTEGER DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS loyalty_discount NUMERIC(12,2) DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS stock_restored BOOLEAN DEFAULT false;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS tax_total NUMERIC(12,2) DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS invoice_snapshot JSONB;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS billing_source VARCHAR(40) DEFAULT 'online';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS invoice_number VARCHAR(80);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS version INTEGER DEFAULT 1;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP;

ALTER TABLE order_status_history ADD COLUMN IF NOT EXISTS notes TEXT;
ALTER TABLE order_status_history ADD COLUMN IF NOT EXISTS changed_by VARCHAR(120);
ALTER TABLE order_status_history ADD COLUMN IF NOT EXISTS updated_by VARCHAR(120);

ALTER TABLE daily_subscription_deliveries ADD COLUMN IF NOT EXISTS latitude NUMERIC(10,7);
ALTER TABLE daily_subscription_deliveries ADD COLUMN IF NOT EXISTS longitude NUMERIC(10,7);

-- 3. Centralized Products: multi-image, tax/HSN, versioning, soft delete, sync columns
ALTER TABLE products ADD COLUMN IF NOT EXISTS images JSONB DEFAULT '[]'::jsonb;
ALTER TABLE products ADD COLUMN IF NOT EXISTS tax_rate NUMERIC(5,2) DEFAULT 0;
ALTER TABLE products ADD COLUMN IF NOT EXISTS hsn_code VARCHAR(32);
ALTER TABLE products ADD COLUMN IF NOT EXISTS is_featured BOOLEAN DEFAULT false;
ALTER TABLE products ADD COLUMN IF NOT EXISTS is_subscription_eligible BOOLEAN DEFAULT false;
ALTER TABLE products ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT true;
ALTER TABLE products ADD COLUMN IF NOT EXISTS category VARCHAR(150);
ALTER TABLE products ADD COLUMN IF NOT EXISTS version INTEGER DEFAULT 1;
ALTER TABLE products ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMP;
ALTER TABLE products ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP;

-- Backfill safe defaults for existing products
UPDATE products
SET images = jsonb_build_array(jsonb_build_object('url', image, 'is_primary', true, 'sort_order', 0))
WHERE (images IS NULL OR images = '[]'::jsonb) AND image IS NOT NULL AND TRIM(image) <> '';

UPDATE products p
SET category = c.name
FROM categories c
WHERE p.category_id = c.id AND (p.category IS NULL OR TRIM(p.category) = '');

UPDATE products
SET is_active = CASE WHEN LOWER(COALESCE(status, 'active')) IN ('inactive', 'disabled', 'archived', 'deleted') THEN false ELSE true END
WHERE is_active IS NULL;

-- 4. Product Variants: SKU, tax, service_type, versioning
ALTER TABLE product_variants ADD COLUMN IF NOT EXISTS sku VARCHAR(100);
ALTER TABLE product_variants ADD COLUMN IF NOT EXISTS tax_rate NUMERIC(5,2) DEFAULT 0;
ALTER TABLE product_variants ADD COLUMN IF NOT EXISTS service_type VARCHAR(40);
ALTER TABLE product_variants ADD COLUMN IF NOT EXISTS version INTEGER DEFAULT 1;
ALTER TABLE product_variants ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT true;
ALTER TABLE product_variants ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP;

-- 5. Categories: slug, banner, thumbnail, icon, parent hierarchy, versioning
ALTER TABLE categories ADD COLUMN IF NOT EXISTS slug VARCHAR(160);
ALTER TABLE categories ADD COLUMN IF NOT EXISTS banner_image VARCHAR(500);
ALTER TABLE categories ADD COLUMN IF NOT EXISTS thumbnail_image VARCHAR(500);
ALTER TABLE categories ADD COLUMN IF NOT EXISTS icon VARCHAR(120);
ALTER TABLE categories ADD COLUMN IF NOT EXISTS parent_id INTEGER;
ALTER TABLE categories ADD COLUMN IF NOT EXISTS version INTEGER DEFAULT 1;
ALTER TABLE categories ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP;

UPDATE categories
SET slug = LOWER(REGEXP_REPLACE(TRIM(COALESCE(category_key, name, 'cat_' || id)), '[^a-zA-Z0-9]+', '-', 'g'))
WHERE slug IS NULL OR TRIM(slug) = '';

CREATE UNIQUE INDEX IF NOT EXISTS idx_categories_service_slug_unique
    ON categories (COALESCE(service_type, 'daily_essentials'), LOWER(slug))
    WHERE slug IS NOT NULL AND TRIM(slug) <> '';

-- 6. Missing service_type & version columns on announcements & subscriptions
ALTER TABLE announcements ADD COLUMN IF NOT EXISTS service_type VARCHAR(40) DEFAULT 'all';
ALTER TABLE subscription_plans ADD COLUMN IF NOT EXISTS service_type VARCHAR(40) DEFAULT 'daily_essentials';
ALTER TABLE subscription_plans ADD COLUMN IF NOT EXISTS version INTEGER DEFAULT 1;
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS service_type VARCHAR(40) DEFAULT 'daily_essentials';
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS version INTEGER DEFAULT 1;

-- 7. Deduplication constraints (safe partial unique indexes)
-- Deduplicate only if needed is skipped; IF NOT EXISTS handles clean state safely inside DO block
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_indexes WHERE indexname = 'idx_orders_txn_id_unique'
    ) THEN
        BEGIN
            CREATE UNIQUE INDEX idx_orders_txn_id_unique
                ON orders (transaction_id)
                WHERE transaction_id IS NOT NULL AND TRIM(transaction_id) <> '' AND UPPER(transaction_id) NOT IN ('COD', 'CASH', 'NA', 'N/A', 'PENDING');
        EXCEPTION WHEN unique_violation THEN
            RAISE NOTICE 'Skipped idx_orders_txn_id_unique due to existing duplicate transaction_id rows';
        END;
    END IF;
END $$;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_indexes WHERE indexname = 'idx_payment_audit_idemp_unique'
    ) THEN
        BEGIN
            CREATE UNIQUE INDEX idx_payment_audit_idemp_unique
                ON payment_audit_logs (idempotency_key)
                WHERE idempotency_key IS NOT NULL AND TRIM(idempotency_key) <> '';
        EXCEPTION WHEN unique_violation THEN
            RAISE NOTICE 'Skipped idx_payment_audit_idemp_unique due to existing duplicate rows';
        END;
    END IF;
END $$;

-- 8. Centralized Catalog Version Tracker
CREATE TABLE IF NOT EXISTS catalog_sync_versions (
    service_type VARCHAR(40) PRIMARY KEY,
    catalog_version BIGINT NOT NULL DEFAULT 1,
    products_version BIGINT NOT NULL DEFAULT 1,
    categories_version BIGINT NOT NULL DEFAULT 1,
    last_entity VARCHAR(40),
    last_entity_id VARCHAR(80),
    last_action VARCHAR(40),
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO catalog_sync_versions (service_type, catalog_version, products_version, categories_version)
VALUES ('daily_essentials', 1, 1, 1), ('meat_seafood', 1, 1, 1)
ON CONFLICT (service_type) DO NOTHING;

-- 9. Centralized Inventory Movement Ledger (Thulirva + KC)
CREATE TABLE IF NOT EXISTS inventory_movements (
    id BIGSERIAL PRIMARY KEY,
    product_id INTEGER,
    variant_id INTEGER,
    service_type VARCHAR(40) NOT NULL DEFAULT 'daily_essentials',
    change_qty NUMERIC(12,3) NOT NULL,
    balance_before NUMERIC(12,3),
    balance_after NUMERIC(12,3),
    reason VARCHAR(80) NOT NULL,
    notes TEXT,
    reference_type VARCHAR(60),
    reference_id VARCHAR(100),
    actor_id VARCHAR(100),
    actor_name VARCHAR(150),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_inv_mov_product ON inventory_movements(product_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_inv_mov_service ON inventory_movements(service_type, created_at DESC);

-- 10. Employee Management & Granular RBAC Tables
CREATE TABLE IF NOT EXISTS roles (
    id SERIAL PRIMARY KEY,
    role_key VARCHAR(64) UNIQUE NOT NULL,
    role_name VARCHAR(120) NOT NULL,
    description TEXT,
    is_system BOOLEAN DEFAULT false,
    permissions JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS employees (
    id SERIAL PRIMARY KEY,
    employee_code VARCHAR(40) UNIQUE NOT NULL,
    login_id VARCHAR(120) UNIQUE NOT NULL,
    full_name VARCHAR(150) NOT NULL,
    email VARCHAR(180),
    phone VARCHAR(30),
    password_hash VARCHAR(255) NOT NULL,
    role_key VARCHAR(64) NOT NULL REFERENCES roles(role_key) ON UPDATE CASCADE,
    service_access VARCHAR(30) NOT NULL DEFAULT 'both' CHECK (service_access IN ('daily_essentials', 'meat_seafood', 'both')),
    custom_permissions JSONB,
    must_change_password BOOLEAN DEFAULT true,
    is_suspended BOOLEAN DEFAULT false,
    token_version INTEGER NOT NULL DEFAULT 1,
    last_login_at TIMESTAMP,
    created_by VARCHAR(120),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS employee_login_history (
    id BIGSERIAL PRIMARY KEY,
    employee_id INTEGER REFERENCES employees(id) ON DELETE CASCADE,
    employee_code VARCHAR(40),
    login_id VARCHAR(120),
    success BOOLEAN NOT NULL,
    failure_reason VARCHAR(200),
    ip_address VARCHAR(80),
    user_agent TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS employee_audit_logs (
    id BIGSERIAL PRIMARY KEY,
    actor_type VARCHAR(40) NOT NULL DEFAULT 'employee',
    actor_id VARCHAR(100),
    actor_name VARCHAR(150),
    actor_role VARCHAR(64),
    module VARCHAR(80) NOT NULL,
    action VARCHAR(80) NOT NULL,
    service_type VARCHAR(40),
    target_id VARCHAR(120),
    reason TEXT,
    before_state JSONB,
    after_state JSONB,
    ip_address VARCHAR(80),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_emp_audit_created ON employee_audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_emp_audit_module ON employee_audit_logs(module, created_at DESC);

-- Seed 8 Default System Roles idempotently
INSERT INTO roles (role_key, role_name, description, is_system, permissions) VALUES
('super_admin', 'Super Admin', 'Full unrestricted access to all modules, services, settings, and employee management.', true, '{"*":["*"]}'::jsonb),
('order_manager', 'Order Manager', 'Manage authorized orders, status transitions, and dispatch assignment.', true, '{"dashboard":["view"],"orders":["view","edit","assign","export"],"pickup":["view","edit"],"meat_preorders":["view","edit"]}'::jsonb),
('customer_support', 'Customer Support', 'Handle customer support tickets, replies, and view customer profiles.', true, '{"dashboard":["view"],"support":["view","create","edit","assign"],"customers":["view"],"orders":["view"]}'::jsonb),
('product_manager', 'Product Manager', 'Manage products, categories, images, variants, pricing, and CSV catalogs.', true, '{"dashboard":["view"],"products":["view","create","edit","delete","export"],"categories":["view","create","edit","delete"],"banners":["view","create","edit"]}'::jsonb),
('inventory_manager', 'Inventory Manager', 'Manage stock levels, adjustments, low-stock alerts, and stock movement history.', true, '{"dashboard":["view"],"inventory":["view","create","edit","export"],"products":["view","edit"]}'::jsonb),
('payment_staff', 'Payment Staff', 'Verify order and subscription payments, inspect UTR proofs, and manage payment history.', true, '{"dashboard":["view"],"payments":["view","approve","reject","export"],"orders":["view"],"subscriptions":["view","approve","reject"]}'::jsonb),
('subscription_manager', 'Subscription Manager', 'Manage subscription plans, schedules, renewals, pause/resume, and daily deliveries.', true, '{"dashboard":["view"],"subscriptions":["view","create","edit","approve","reject","export"],"customers":["view"]}'::jsonb),
('delivery_manager', 'Delivery Manager', 'Manage delivery partners, attendance, tracking, assignments, and service areas.', true, '{"dashboard":["view"],"delivery":["view","create","edit","assign","approve","reject","export"],"serviceability":["view","create","edit"],"orders":["view","assign"]}'::jsonb)
ON CONFLICT (role_key) DO NOTHING;

-- 11. Optional service_type on Veg POS tables (guarded if tables already exist)
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'veg_pos_products') THEN
        ALTER TABLE veg_pos_products ADD COLUMN IF NOT EXISTS service_type VARCHAR(40) DEFAULT 'daily_essentials';
    END IF;
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'veg_pos_bills') THEN
        ALTER TABLE veg_pos_bills ADD COLUMN IF NOT EXISTS service_type VARCHAR(40) DEFAULT 'daily_essentials';
    END IF;
END $$;

-- 12. Performance indexes matching real columns
CREATE INDEX IF NOT EXISTS idx_orders_user_service ON orders(user_id, service_type, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_products_service_active ON products(service_type, is_active);
CREATE INDEX IF NOT EXISTS idx_categories_service_active ON categories(service_type, is_active);
CREATE INDEX IF NOT EXISTS idx_notifications_user_service ON notifications(user_id, service_type, created_at DESC);

