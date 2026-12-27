-- =============================================================================
-- Migration 006: Complete Ecosystem Schema Repair & Reconciliation
-- 100% additive, idempotent, safe on live PostgreSQL (never drops/deletes data).
-- Fixes migration cascade blocker (admin_audit_logs.module), missing pricing
-- columns (products.mrp, products.unit, product_variants.weight), system_settings,
-- delivery_partners zone columns, and ensures RBAC/employees/inventory tables exist.
-- =============================================================================

-- 1. Fix admin_audit_logs schema collision before any index references module
CREATE TABLE IF NOT EXISTS admin_audit_logs (
    id SERIAL PRIMARY KEY,
    admin_name VARCHAR(150) DEFAULT 'Admin Operations',
    action VARCHAR(100) NOT NULL,
    details TEXT,
    ip_address VARCHAR(50),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
ALTER TABLE admin_audit_logs ADD COLUMN IF NOT EXISTS admin_id VARCHAR(100);
ALTER TABLE admin_audit_logs ADD COLUMN IF NOT EXISTS admin_email VARCHAR(200);
ALTER TABLE admin_audit_logs ADD COLUMN IF NOT EXISTS module VARCHAR(100);
ALTER TABLE admin_audit_logs ADD COLUMN IF NOT EXISTS target_user_id VARCHAR(100);
ALTER TABLE admin_audit_logs ADD COLUMN IF NOT EXISTS reason TEXT;
ALTER TABLE admin_audit_logs ADD COLUMN IF NOT EXISTS before_state JSONB;
ALTER TABLE admin_audit_logs ADD COLUMN IF NOT EXISTS after_state JSONB;
ALTER TABLE admin_audit_logs ADD COLUMN IF NOT EXISTS service_type VARCHAR(40);
CREATE INDEX IF NOT EXISTS idx_audit_module ON admin_audit_logs (module, created_at DESC);

-- 2. System settings table (referenced by database.js startup)
CREATE TABLE IF NOT EXISTS system_settings (
    setting_key VARCHAR(120) PRIMARY KEY,
    setting_value JSONB,
    description TEXT,
    updated_by VARCHAR(150),
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- 3. Products: safe pricing & catalog columns (never overwrites selling price)
ALTER TABLE products ADD COLUMN IF NOT EXISTS mrp NUMERIC(12,2);
ALTER TABLE products ADD COLUMN IF NOT EXISTS unit VARCHAR(60);
ALTER TABLE products ADD COLUMN IF NOT EXISTS sku VARCHAR(100);
ALTER TABLE products ADD COLUMN IF NOT EXISTS service_type VARCHAR(50) DEFAULT 'daily_essentials';
ALTER TABLE products ADD COLUMN IF NOT EXISTS tax_rate NUMERIC(5,2) DEFAULT 0;
ALTER TABLE products ADD COLUMN IF NOT EXISTS hsn_code VARCHAR(32);
ALTER TABLE products ADD COLUMN IF NOT EXISTS images JSONB DEFAULT '[]'::jsonb;
ALTER TABLE products ADD COLUMN IF NOT EXISTS is_featured BOOLEAN DEFAULT false;
ALTER TABLE products ADD COLUMN IF NOT EXISTS is_subscription_eligible BOOLEAN DEFAULT false;
ALTER TABLE products ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT true;
ALTER TABLE products ADD COLUMN IF NOT EXISTS category VARCHAR(150);
ALTER TABLE products ADD COLUMN IF NOT EXISTS low_stock_threshold INTEGER DEFAULT 10;
ALTER TABLE products ADD COLUMN IF NOT EXISTS cut_options JSONB DEFAULT '[]'::jsonb;
ALTER TABLE products ADD COLUMN IF NOT EXISTS cleaning_options JSONB DEFAULT '[]'::jsonb;
ALTER TABLE products ADD COLUMN IF NOT EXISTS preorder_only BOOLEAN DEFAULT false;
ALTER TABLE products ADD COLUMN IF NOT EXISTS version INTEGER DEFAULT 1;
ALTER TABLE products ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMP;
ALTER TABLE products ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP;

-- Backfill mrp ONLY from compare_price where mrp is NULL (preserves selling price)
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'products' AND column_name = 'compare_price') THEN
        EXECUTE 'UPDATE products SET mrp = compare_price WHERE mrp IS NULL AND compare_price IS NOT NULL';
    END IF;
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'products' AND column_name = 'weight') THEN
        EXECUTE 'UPDATE products SET unit = weight::text WHERE (unit IS NULL OR TRIM(unit::text) = '''') AND weight IS NOT NULL AND TRIM(weight::text) <> ''''';
    END IF;
END $$;

-- 4. Product Variants: safe weight, sku, tax, service_type columns
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'product_variants') THEN
        ALTER TABLE product_variants ADD COLUMN IF NOT EXISTS weight VARCHAR(60);
        ALTER TABLE product_variants ADD COLUMN IF NOT EXISTS sku VARCHAR(100);
        ALTER TABLE product_variants ADD COLUMN IF NOT EXISTS tax_rate NUMERIC(5,2) DEFAULT 0;
        ALTER TABLE product_variants ADD COLUMN IF NOT EXISTS service_type VARCHAR(40);
        ALTER TABLE product_variants ADD COLUMN IF NOT EXISTS version INTEGER DEFAULT 1;
        ALTER TABLE product_variants ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT true;
        ALTER TABLE product_variants ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP;
        IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'product_variants' AND column_name = 'weight_value') THEN
            EXECUTE 'UPDATE product_variants SET weight = weight_value::text WHERE (weight IS NULL OR TRIM(weight) = '''') AND weight_value IS NOT NULL';
        END IF;
    END IF;
END $$;

-- 5. Delivery partners zone columns (after table exists)
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'delivery_partners') THEN
        ALTER TABLE delivery_partners ADD COLUMN IF NOT EXISTS assigned_zone_ids JSONB;
        ALTER TABLE delivery_partners ADD COLUMN IF NOT EXISTS service_types JSONB;
    END IF;
END $$;

-- 6. Guarded ALTERs on orders, order_items, categories, banners, offers, coupons, notifications
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'orders') THEN
        ALTER TABLE orders ADD COLUMN IF NOT EXISTS service_type VARCHAR(50) DEFAULT 'daily_essentials';
        ALTER TABLE orders ADD COLUMN IF NOT EXISTS is_preorder BOOLEAN DEFAULT false;
        ALTER TABLE orders ADD COLUMN IF NOT EXISTS scheduled_delivery_date DATE;
        ALTER TABLE orders ADD COLUMN IF NOT EXISTS scheduled_slot_id INTEGER;
        ALTER TABLE orders ADD COLUMN IF NOT EXISTS scheduled_slot_label VARCHAR(120);
        ALTER TABLE orders ADD COLUMN IF NOT EXISTS preparation_status VARCHAR(50);
        ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_gateway_ref VARCHAR(150);
        ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_verified_at TIMESTAMP;
        ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_verified_by VARCHAR(150);
        ALTER TABLE orders ADD COLUMN IF NOT EXISTS refund_status VARCHAR(50);
        ALTER TABLE orders ADD COLUMN IF NOT EXISTS refund_amount NUMERIC(10,2) DEFAULT 0;
        ALTER TABLE orders ADD COLUMN IF NOT EXISTS refund_reason TEXT;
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
    END IF;

    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'order_items') THEN
        ALTER TABLE order_items ADD COLUMN IF NOT EXISTS cut_type VARCHAR(100);
        ALTER TABLE order_items ADD COLUMN IF NOT EXISTS cleaning_option VARCHAR(100);
        ALTER TABLE order_items ADD COLUMN IF NOT EXISTS special_instructions TEXT;
    END IF;

    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'order_status_history') THEN
        ALTER TABLE order_status_history ADD COLUMN IF NOT EXISTS notes TEXT;
        ALTER TABLE order_status_history ADD COLUMN IF NOT EXISTS changed_by VARCHAR(120);
        ALTER TABLE order_status_history ADD COLUMN IF NOT EXISTS updated_by VARCHAR(120);
    END IF;

    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'categories') THEN
        ALTER TABLE categories ADD COLUMN IF NOT EXISTS service_type VARCHAR(50) DEFAULT 'daily_essentials';
        ALTER TABLE categories ADD COLUMN IF NOT EXISTS slug VARCHAR(160);
        ALTER TABLE categories ADD COLUMN IF NOT EXISTS banner_image VARCHAR(500);
        ALTER TABLE categories ADD COLUMN IF NOT EXISTS thumbnail_image VARCHAR(500);
        ALTER TABLE categories ADD COLUMN IF NOT EXISTS icon VARCHAR(120);
        ALTER TABLE categories ADD COLUMN IF NOT EXISTS parent_id INTEGER;
        ALTER TABLE categories ADD COLUMN IF NOT EXISTS version INTEGER DEFAULT 1;
        ALTER TABLE categories ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP;
    END IF;

    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'banners') THEN
        ALTER TABLE banners ADD COLUMN IF NOT EXISTS service_type VARCHAR(50) DEFAULT 'daily_essentials';
    END IF;
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'offers') THEN
        ALTER TABLE offers ADD COLUMN IF NOT EXISTS service_type VARCHAR(50) DEFAULT 'daily_essentials';
    END IF;
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'coupons') THEN
        ALTER TABLE coupons ADD COLUMN IF NOT EXISTS service_type VARCHAR(50) DEFAULT 'all';
    END IF;
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'notifications') THEN
        ALTER TABLE notifications ADD COLUMN IF NOT EXISTS service_type VARCHAR(50) DEFAULT 'daily_essentials';
    END IF;
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'delivery_assignments') THEN
        ALTER TABLE delivery_assignments ADD COLUMN IF NOT EXISTS service_type VARCHAR(50) DEFAULT 'daily_essentials';
    END IF;
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'announcements') THEN
        ALTER TABLE announcements ADD COLUMN IF NOT EXISTS service_type VARCHAR(40) DEFAULT 'all';
    END IF;
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'subscriptions') THEN
        ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS service_type VARCHAR(40) DEFAULT 'daily_essentials';
        ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS version INTEGER DEFAULT 1;
    END IF;
END $$;

-- 7. Ensure supporting dual-service & audit tables exist
CREATE TABLE IF NOT EXISTS meat_preorder_config (
    id SERIAL PRIMARY KEY,
    cutoff_time_hour INTEGER DEFAULT 21,
    cutoff_time_minute INTEGER DEFAULT 0,
    min_advance_days INTEGER DEFAULT 1,
    max_advance_days INTEGER DEFAULT 7,
    same_day_allowed BOOLEAN DEFAULT false,
    blocked_dates JSONB DEFAULT '[]'::jsonb,
    default_preparation_notes TEXT DEFAULT 'Cut & cleaned fresh before dispatch',
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS meat_preorder_slots (
    id SERIAL PRIMARY KEY,
    slot_label VARCHAR(120) NOT NULL,
    start_time VARCHAR(20) NOT NULL,
    end_time VARCHAR(20) NOT NULL,
    max_orders INTEGER DEFAULT 40,
    is_active BOOLEAN DEFAULT true,
    sort_order INTEGER DEFAULT 1,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS meat_slot_bookings (
    id SERIAL PRIMARY KEY,
    slot_id INTEGER REFERENCES meat_preorder_slots(id) ON DELETE CASCADE,
    delivery_date DATE NOT NULL,
    booked_count INTEGER DEFAULT 0,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT unique_meat_slot_date UNIQUE (slot_id, delivery_date)
);

CREATE TABLE IF NOT EXISTS payment_audit_logs (
    id SERIAL PRIMARY KEY,
    order_id INTEGER,
    order_number VARCHAR(100),
    service_type VARCHAR(50) DEFAULT 'daily_essentials',
    action VARCHAR(80) NOT NULL,
    gateway VARCHAR(80),
    transaction_id VARCHAR(150),
    amount NUMERIC(10,2) DEFAULT 0,
    previous_status VARCHAR(50),
    new_status VARCHAR(50),
    actor VARCHAR(150),
    reason TEXT,
    idempotency_key VARCHAR(150),
    metadata JSONB DEFAULT '{}'::jsonb,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS web_push_subscriptions (
    id SERIAL PRIMARY KEY,
    user_id VARCHAR(100),
    role VARCHAR(50) DEFAULT 'customer',
    endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    platform VARCHAR(50) DEFAULT 'web',
    user_agent TEXT,
    is_active BOOLEAN DEFAULT true,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS email_dispatch_logs (
    id SERIAL PRIMARY KEY,
    order_id VARCHAR(100),
    event_type VARCHAR(80) NOT NULL,
    service_type VARCHAR(50) DEFAULT 'daily_essentials',
    recipient VARCHAR(200) NOT NULL,
    subject VARCHAR(255),
    status VARCHAR(40) DEFAULT 'sent',
    error_message TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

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

-- 8. RBAC Roles & Employees tables (fixes HTTP 500 relation "employees" does not exist)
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

-- Seed all 10+ default system roles idempotently
INSERT INTO roles (role_key, role_name, description, is_system, permissions) VALUES
('super_admin', 'Super Admin', 'Full unrestricted access to all modules, services, settings, and employee management.', true, '{"*":["*"]}'::jsonb),
('admin', 'Admin', 'Broad operational control across orders, catalog, inventory, customers, and reports.', true, '{"dashboard":["view"],"orders":["view","edit","assign","export"],"products":["view","create","edit","delete","export"],"categories":["view","create","edit","delete"],"inventory":["view","create","edit","export"],"customers":["view","edit"],"payments":["view","approve","reject","export"],"billing":["view","create","edit","export"],"subscriptions":["view","create","edit","approve","reject"],"coupons":["view","create","edit","delete"],"delivery":["view","create","edit","assign"],"reports":["view","export"],"support":["view","create","edit","assign"],"banners":["view","create","edit"]}'::jsonb),
('order_manager', 'Order Manager', 'Manage authorized orders, status transitions, and dispatch assignment.', true, '{"dashboard":["view"],"orders":["view","edit","assign","export"],"pickup":["view","edit"],"meat_preorders":["view","edit"]}'::jsonb),
('customer_support', 'Customer Support', 'Handle customer support tickets, replies, and view customer profiles.', true, '{"dashboard":["view"],"support":["view","create","edit","assign"],"customers":["view"],"orders":["view"]}'::jsonb),
('product_manager', 'Product Manager', 'Manage products, categories, images, variants, pricing, and CSV catalogs.', true, '{"dashboard":["view"],"products":["view","create","edit","delete","export"],"categories":["view","create","edit","delete"],"banners":["view","create","edit"]}'::jsonb),
('inventory_manager', 'Inventory Manager', 'Manage stock levels, adjustments, low-stock alerts, and stock movement history.', true, '{"dashboard":["view"],"inventory":["view","create","edit","export"],"products":["view","edit"]}'::jsonb),
('payment_staff', 'Payment Staff', 'Verify order and subscription payments, inspect UTR proofs, and manage payment history.', true, '{"dashboard":["view"],"payments":["view","approve","reject","export"],"orders":["view"],"subscriptions":["view","approve","reject"]}'::jsonb),
('finance_manager', 'Finance Manager', 'Reconcile payments, refunds, billing invoices, and revenue reports.', true, '{"dashboard":["view"],"payments":["view","approve","reject","export"],"billing":["view","create","edit","export"],"reports":["view","export"],"orders":["view"]}'::jsonb),
('marketing_manager', 'Marketing Manager', 'Manage coupons, banners, announcements, and seasonal website effects.', true, '{"dashboard":["view"],"coupons":["view","create","edit","delete"],"banners":["view","create","edit","delete"]}'::jsonb),
('subscription_manager', 'Subscription Manager', 'Manage subscription plans, schedules, renewals, pause/resume, and daily deliveries.', true, '{"dashboard":["view"],"subscriptions":["view","create","edit","approve","reject","export"],"customers":["view"]}'::jsonb),
('delivery_manager', 'Delivery Manager', 'Manage delivery partners, attendance, tracking, assignments, and service areas.', true, '{"dashboard":["view"],"delivery":["view","create","edit","assign","approve","reject","export"],"serviceability":["view","create","edit"],"orders":["view","assign"]}'::jsonb)
ON CONFLICT (role_key) DO NOTHING;

-- 9. Performance indexes (guarded)
CREATE INDEX IF NOT EXISTS idx_products_service_active ON products(service_type, is_active);
CREATE INDEX IF NOT EXISTS idx_orders_user_service ON orders(user_id, service_type, created_at DESC);
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'categories' AND column_name = 'service_type') THEN
        CREATE INDEX IF NOT EXISTS idx_categories_service_active ON categories(service_type, is_active);
    END IF;
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'notifications' AND column_name = 'service_type') THEN
        CREATE INDEX IF NOT EXISTS idx_notifications_user_service ON notifications(user_id, service_type, created_at DESC);
    END IF;
END $$;

