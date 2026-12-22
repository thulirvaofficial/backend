-- ============================================================================
-- THULIRVA: Dual-Service Commerce Ecosystem (Daily Essentials + Meat & Seafood)
-- Migration 004
-- ============================================================================

-- 1. Service-type partitioning across core commerce tables
ALTER TABLE categories ADD COLUMN IF NOT EXISTS service_type VARCHAR(50) DEFAULT 'daily_essentials';
ALTER TABLE products ADD COLUMN IF NOT EXISTS service_type VARCHAR(50) DEFAULT 'daily_essentials';
ALTER TABLE products ADD COLUMN IF NOT EXISTS cut_options JSONB DEFAULT '[]'::jsonb;
ALTER TABLE products ADD COLUMN IF NOT EXISTS cleaning_options JSONB DEFAULT '[]'::jsonb;
ALTER TABLE products ADD COLUMN IF NOT EXISTS preorder_only BOOLEAN DEFAULT false;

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

ALTER TABLE order_items ADD COLUMN IF NOT EXISTS cut_type VARCHAR(100);
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS cleaning_option VARCHAR(100);
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS special_instructions TEXT;

ALTER TABLE banners ADD COLUMN IF NOT EXISTS service_type VARCHAR(50) DEFAULT 'daily_essentials';
ALTER TABLE offers ADD COLUMN IF NOT EXISTS service_type VARCHAR(50) DEFAULT 'daily_essentials';
ALTER TABLE coupons ADD COLUMN IF NOT EXISTS service_type VARCHAR(50) DEFAULT 'all';
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS service_type VARCHAR(50) DEFAULT 'daily_essentials';
ALTER TABLE delivery_assignments ADD COLUMN IF NOT EXISTS service_type VARCHAR(50) DEFAULT 'daily_essentials';

-- 2. Meat & Seafood Pre-Order Slots & Cutoff Config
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

-- 3. Payment Verification Audit Logs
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

-- 4. iOS 16.4+ & Browser Web Push Subscriptions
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

-- 5. Transactional Email Dispatch Logs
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

-- 6. Indexes
CREATE INDEX IF NOT EXISTS idx_categories_service_type ON categories(service_type, is_active);
CREATE INDEX IF NOT EXISTS idx_products_service_type ON products(service_type, status);
CREATE INDEX IF NOT EXISTS idx_orders_service_type ON orders(service_type, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_meat_schedule ON orders(service_type, scheduled_delivery_date, scheduled_slot_id);
CREATE INDEX IF NOT EXISTS idx_banners_service_type ON banners(service_type, is_active);
CREATE INDEX IF NOT EXISTS idx_offers_service_type ON offers(service_type, is_active);
CREATE INDEX IF NOT EXISTS idx_payment_audit_order ON payment_audit_logs(order_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_web_push_user ON web_push_subscriptions(user_id, is_active);

