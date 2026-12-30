-- ============================================================================
-- THULIRVA + KARI & CATCH: Subscription Benefits, Rewards & Offer Management
-- Migration 011 (Idempotent)
-- ============================================================================

-- 1. Service-awareness columns on existing ledgers
ALTER TABLE wallet_transactions ADD COLUMN IF NOT EXISTS service_type VARCHAR(40) DEFAULT 'daily_essentials';
ALTER TABLE loyalty_transactions ADD COLUMN IF NOT EXISTS service_type VARCHAR(40) DEFAULT 'daily_essentials';

-- 2. Master Benefit Offers / Campaigns
CREATE TABLE IF NOT EXISTS benefit_offers (
    id SERIAL PRIMARY KEY,
    title VARCHAR(200) NOT NULL,
    description TEXT,
    offer_type VARCHAR(40) NOT NULL CHECK (offer_type IN (
        'free_delivery', 'wallet_points', 'freebie', 'exclusive_discount', 'membership_gift'
    )),
    service_scope VARCHAR(40) NOT NULL DEFAULT 'daily_essentials' CHECK (service_scope IN (
        'daily_essentials', 'meat_seafood', 'both'
    )),
    target_type VARCHAR(40) NOT NULL DEFAULT 'all_active_subscribers' CHECK (target_type IN (
        'all_active_subscribers', 'individual', 'specific_plans', 'new_subscribers',
        'existing_subscribers', 'approaching_renewal', 'customer_group', 'all_customers'
    )),
    target_plan_ids JSONB DEFAULT '[]'::jsonb,
    target_user_ids JSONB DEFAULT '[]'::jsonb,
    target_group_key VARCHAR(80),
    requires_active_subscription BOOLEAN DEFAULT true,
    trigger_event VARCHAR(40) DEFAULT 'manual' CHECK (trigger_event IN (
        'manual', 'on_subscribe', 'on_renew', 'on_order_delivered', 'on_anniversary', 'festival'
    )),
    min_order_value NUMERIC(12, 2) DEFAULT 0,
    discount_type VARCHAR(20),
    discount_value NUMERIC(12, 2) DEFAULT 0,
    max_discount NUMERIC(12, 2) DEFAULT 0,
    coupon_code VARCHAR(60),
    free_delivery_limit INTEGER DEFAULT 0,
    bonus_points INTEGER DEFAULT 0,
    points_expiry_days INTEGER DEFAULT 90,
    min_redemption_points INTEGER DEFAULT 0,
    credit_points_to_wallet BOOLEAN DEFAULT false,
    freebie_product_id INTEGER,
    freebie_product_name VARCHAR(200),
    freebie_qty INTEGER DEFAULT 1,
    freebie_service_type VARCHAR(40),
    gift_label VARCHAR(200),
    per_customer_limit INTEGER DEFAULT 1,
    total_usage_limit INTEGER DEFAULT 0,
    total_used INTEGER NOT NULL DEFAULT 0,
    banner_image TEXT,
    terms TEXT,
    starts_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    expires_at TIMESTAMP,
    status VARCHAR(30) NOT NULL DEFAULT 'active' CHECK (status IN (
        'draft', 'scheduled', 'active', 'paused', 'expired', 'cancelled'
    )),
    targeted_count INTEGER NOT NULL DEFAULT 0,
    created_by VARCHAR(150),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_benefit_offers_status_svc ON benefit_offers (status, service_scope, expires_at);
CREATE INDEX IF NOT EXISTS idx_benefit_offers_type ON benefit_offers (offer_type, trigger_event);

-- 3. Customer Reward Entitlements (unique idempotency_key prevents duplicate grants)
CREATE TABLE IF NOT EXISTS benefit_entitlements (
    id SERIAL PRIMARY KEY,
    offer_id INTEGER REFERENCES benefit_offers(id) ON DELETE SET NULL,
    user_id INTEGER NOT NULL,
    subscription_id VARCHAR(120),
    service_type VARCHAR(40) NOT NULL DEFAULT 'daily_essentials',
    offer_type VARCHAR(40) NOT NULL,
    title VARCHAR(200) NOT NULL,
    description TEXT,
    status VARCHAR(30) NOT NULL DEFAULT 'available' CHECK (status IN (
        'available', 'partially_used', 'redeemed', 'expired', 'reversed', 'revoked'
    )),
    max_uses INTEGER NOT NULL DEFAULT 1,
    remaining_uses INTEGER NOT NULL DEFAULT 1,
    points_amount INTEGER DEFAULT 0,
    min_order_value NUMERIC(12, 2) DEFAULT 0,
    discount_type VARCHAR(20),
    discount_value NUMERIC(12, 2) DEFAULT 0,
    max_discount NUMERIC(12, 2) DEFAULT 0,
    coupon_code VARCHAR(60),
    freebie_product_id INTEGER,
    freebie_product_name VARCHAR(200),
    freebie_qty INTEGER DEFAULT 0,
    freebie_service_type VARCHAR(40),
    gift_label VARCHAR(200),
    requires_active_subscription BOOLEAN DEFAULT true,
    source_event VARCHAR(60) DEFAULT 'manual',
    idempotency_key VARCHAR(220) UNIQUE NOT NULL,
    terms TEXT,
    expires_at TIMESTAMP,
    metadata JSONB DEFAULT '{}'::jsonb,
    claimed_at TIMESTAMP,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_benefit_ent_user ON benefit_entitlements (user_id, status, service_type);
CREATE INDEX IF NOT EXISTS idx_benefit_ent_offer ON benefit_entitlements (offer_id, status);
CREATE INDEX IF NOT EXISTS idx_benefit_ent_expiry ON benefit_entitlements (expires_at);

-- 4. Immutable Redemption Ledger
CREATE TABLE IF NOT EXISTS benefit_redemptions (
    id SERIAL PRIMARY KEY,
    entitlement_id INTEGER REFERENCES benefit_entitlements(id) ON DELETE SET NULL,
    offer_id INTEGER REFERENCES benefit_offers(id) ON DELETE SET NULL,
    user_id INTEGER NOT NULL,
    order_id VARCHAR(120),
    service_type VARCHAR(40) NOT NULL DEFAULT 'daily_essentials',
    redemption_type VARCHAR(40) NOT NULL,
    value_amount NUMERIC(12, 2) DEFAULT 0,
    points_amount INTEGER DEFAULT 0,
    freebie_product_id INTEGER,
    freebie_product_name VARCHAR(200),
    freebie_qty INTEGER DEFAULT 0,
    status VARCHAR(30) NOT NULL DEFAULT 'applied' CHECK (status IN ('applied', 'reversed')),
    idempotency_key VARCHAR(220) UNIQUE NOT NULL,
    notes TEXT,
    reversed_at TIMESTAMP,
    reversal_reason TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_benefit_red_user ON benefit_redemptions (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_benefit_red_order ON benefit_redemptions (order_id);
CREATE INDEX IF NOT EXISTS idx_benefit_red_offer ON benefit_redemptions (offer_id, status);

-- 5. Offer Announcements & Delivery Logs
CREATE TABLE IF NOT EXISTS benefit_announcements (
    id SERIAL PRIMARY KEY,
    offer_id INTEGER REFERENCES benefit_offers(id) ON DELETE SET NULL,
    title VARCHAR(220) NOT NULL,
    description TEXT,
    banner_image TEXT,
    offer_type VARCHAR(40),
    service_scope VARCHAR(40) NOT NULL DEFAULT 'daily_essentials' CHECK (service_scope IN (
        'daily_essentials', 'meat_seafood', 'both'
    )),
    target_type VARCHAR(40) NOT NULL DEFAULT 'all_active_subscribers',
    target_plan_ids JSONB DEFAULT '[]'::jsonb,
    target_user_ids JSONB DEFAULT '[]'::jsonb,
    target_group_key VARCHAR(80),
    scheduled_at TIMESTAMP,
    published_at TIMESTAMP,
    expires_at TIMESTAMP,
    status VARCHAR(30) NOT NULL DEFAULT 'draft' CHECK (status IN (
        'draft', 'scheduled', 'published', 'paused', 'cancelled', 'expired'
    )),
    notification_sent_count INTEGER NOT NULL DEFAULT 0,
    notification_failed_count INTEGER NOT NULL DEFAULT 0,
    idempotency_key VARCHAR(220) UNIQUE,
    created_by VARCHAR(150),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_benefit_ann_status ON benefit_announcements (status, service_scope, expires_at);

CREATE TABLE IF NOT EXISTS benefit_notification_logs (
    id SERIAL PRIMARY KEY,
    announcement_id INTEGER REFERENCES benefit_announcements(id) ON DELETE SET NULL,
    offer_id INTEGER REFERENCES benefit_offers(id) ON DELETE SET NULL,
    user_id INTEGER NOT NULL,
    channel VARCHAR(20) NOT NULL CHECK (channel IN ('in_app', 'push')),
    delivery_status VARCHAR(20) NOT NULL CHECK (delivery_status IN ('sent', 'failed', 'skipped')),
    error_message TEXT,
    idempotency_key VARCHAR(220) UNIQUE NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_benefit_notif_user ON benefit_notification_logs (user_id, created_at DESC);

-- 6. Order tracking columns for applied membership benefits
ALTER TABLE orders ADD COLUMN IF NOT EXISTS free_delivery_applied BOOLEAN DEFAULT false;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS free_delivery_entitlement_id INTEGER;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS benefit_discount_amount NUMERIC(12, 2) DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS freebie_items JSONB DEFAULT '[]'::jsonb;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS benefit_redemption_ids JSONB DEFAULT '[]'::jsonb;
