-- ============================================================================
-- THULIRVA: AI Support, Loyalty Points, Cashback, Deposit Rewards & Wallet
-- Migration 002
-- ============================================================================

CREATE TABLE IF NOT EXISTS loyalty_configs (
    id INTEGER PRIMARY KEY DEFAULT 1,
    is_enabled BOOLEAN DEFAULT false,
    earn_rate_points NUMERIC(10, 2) DEFAULT 0,
    earn_per_amount NUMERIC(10, 2) DEFAULT 100,
    min_order_amount NUMERIC(10, 2) DEFAULT 0,
    max_points_per_order INTEGER DEFAULT 0,
    points_expiry_days INTEGER DEFAULT 365,
    min_redemption_points INTEGER DEFAULT 0,
    redemption_value_per_point NUMERIC(10, 4) DEFAULT 1,
    max_redemption_per_order INTEGER DEFAULT 0,
    eligible_on_paid_only BOOLEAN DEFAULT true,
    updated_by VARCHAR(150),
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO loyalty_configs (id, is_enabled, earn_rate_points)
VALUES (1, false, 0)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS loyalty_accounts (
    user_id INTEGER PRIMARY KEY,
    available_points INTEGER NOT NULL DEFAULT 0 CHECK (available_points >= 0),
    total_earned INTEGER NOT NULL DEFAULT 0,
    total_redeemed INTEGER NOT NULL DEFAULT 0,
    total_expired INTEGER NOT NULL DEFAULT 0,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS loyalty_transactions (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL,
    type VARCHAR(30) NOT NULL,
    points INTEGER NOT NULL,
    balance_after INTEGER NOT NULL,
    order_id VARCHAR(100),
    idempotency_key VARCHAR(200) UNIQUE,
    description TEXT,
    expires_at TIMESTAMP,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_loyalty_txn_user ON loyalty_transactions (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS cashback_configs (
    id INTEGER PRIMARY KEY DEFAULT 1,
    is_enabled BOOLEAN DEFAULT false,
    mode VARCHAR(20) DEFAULT 'percentage',
    cashback_percentage NUMERIC(6, 2) DEFAULT 0,
    fixed_cashback_amount NUMERIC(10, 2) DEFAULT 0,
    eligible_product_ids JSONB DEFAULT '[]'::jsonb,
    min_purchase_amount NUMERIC(10, 2) DEFAULT 0,
    max_cashback_amount NUMERIC(10, 2) DEFAULT 0,
    expiry_days INTEGER DEFAULT 90,
    activation_rule VARCHAR(30) DEFAULT 'on_payment',
    updated_by VARCHAR(150),
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO cashback_configs (id, is_enabled, cashback_percentage, fixed_cashback_amount)
VALUES (1, false, 0, 0)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS cashback_accounts (
    user_id INTEGER PRIMARY KEY,
    earned_total NUMERIC(12, 2) NOT NULL DEFAULT 0,
    available_cashback NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (available_cashback >= 0),
    claimed_total NUMERIC(12, 2) NOT NULL DEFAULT 0,
    redeemed_total NUMERIC(12, 2) NOT NULL DEFAULT 0,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS cashback_transactions (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL,
    type VARCHAR(30) NOT NULL,
    amount NUMERIC(12, 2) NOT NULL,
    status VARCHAR(30) DEFAULT 'completed',
    order_id VARCHAR(100),
    idempotency_key VARCHAR(200) UNIQUE,
    description TEXT,
    expires_at TIMESTAMP,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_cashback_txn_user ON cashback_transactions (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS wallet_accounts (
    user_id INTEGER PRIMARY KEY,
    available_balance NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (available_balance >= 0),
    total_credits NUMERIC(12, 2) NOT NULL DEFAULT 0,
    total_debits NUMERIC(12, 2) NOT NULL DEFAULT 0,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS wallet_transactions (
    id SERIAL PRIMARY KEY,
    txn_ref VARCHAR(100) UNIQUE NOT NULL,
    user_id INTEGER NOT NULL,
    type VARCHAR(20) NOT NULL,
    source_type VARCHAR(50) NOT NULL,
    amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
    balance_after NUMERIC(12, 2) NOT NULL CHECK (balance_after >= 0),
    reference_id VARCHAR(150),
    idempotency_key VARCHAR(200) UNIQUE,
    status VARCHAR(30) DEFAULT 'completed',
    description TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_wallet_txn_user ON wallet_transactions (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS deposit_configs (
    id INTEGER PRIMARY KEY DEFAULT 1,
    is_enabled BOOLEAN DEFAULT false,
    default_reward_amount NUMERIC(10, 2) DEFAULT 0,
    container_rules JSONB DEFAULT '{"glass_bottle_1l":100,"glass_bottle_500ml":50,"milk_can":200}'::jsonb,
    eligible_product_ids JSONB DEFAULT '[]'::jsonb,
    claim_condition VARCHAR(30) DEFAULT 'on_payment',
    return_refund_rule VARCHAR(50) DEFAULT 'keep_wallet_reward',
    updated_by VARCHAR(150),
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO deposit_configs (id, is_enabled, default_reward_amount)
VALUES (1, false, 0)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS deposit_records (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL,
    order_id VARCHAR(100),
    product_id VARCHAR(100),
    container_type VARCHAR(80) DEFAULT 'glass_bottle_1l',
    deposit_amount_paid NUMERIC(12, 2) NOT NULL DEFAULT 0,
    eligible_reward_amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
    reference_code VARCHAR(150) UNIQUE NOT NULL,
    status VARCHAR(30) NOT NULL DEFAULT 'pending',
    claimed_at TIMESTAMP,
    wallet_txn_id VARCHAR(100),
    notes TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_deposit_user ON deposit_records (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS ai_support_configs (
    id INTEGER PRIMARY KEY DEFAULT 1,
    is_enabled BOOLEAN DEFAULT true,
    supported_languages JSONB DEFAULT '["en","ta"]'::jsonb,
    human_escalation_phone VARCHAR(40) DEFAULT '+91 93606 71533',
    human_escalation_email VARCHAR(150) DEFAULT 'support@thulirva.com',
    welcome_message_en TEXT DEFAULT 'Vanakkam! I am THULIRVA AI Assistant. Ask me about fresh milk, ghee, prices, delivery areas, orders, wallet, loyalty points, or refunds.',
    welcome_message_ta TEXT DEFAULT 'வணக்கம்! நான் துளிர்வா AI உதவியாளர். பால், நெய், விலைகள், டெலிவரி பகுதிகள், ஆர்டர்கள், வாலட் மற்றும் புள்ளிகள் பற்றி கேளுங்கள்.',
    custom_knowledge TEXT DEFAULT '',
    updated_by VARCHAR(150),
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO ai_support_configs (id, is_enabled)
VALUES (1, true)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS ai_conversations (
    id SERIAL PRIMARY KEY,
    session_id VARCHAR(120) UNIQUE NOT NULL,
    user_id INTEGER,
    language VARCHAR(10) DEFAULT 'en',
    messages JSONB DEFAULT '[]'::jsonb,
    escalated_to_human BOOLEAN DEFAULT false,
    ticket_id VARCHAR(100),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_ai_conv_user ON ai_conversations (user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS admin_audit_logs (
    id SERIAL PRIMARY KEY,
    admin_id VARCHAR(100),
    admin_email VARCHAR(200),
    module VARCHAR(60) NOT NULL,
    action VARCHAR(80) NOT NULL,
    target_user_id VARCHAR(100),
    reason TEXT,
    before_state JSONB,
    after_state JSONB,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_audit_module ON admin_audit_logs (module, created_at DESC);

ALTER TABLE orders ADD COLUMN IF NOT EXISTS wallet_used NUMERIC(12, 2) DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS loyalty_points_redeemed INTEGER DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS loyalty_discount NUMERIC(12, 2) DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS cashback_earned NUMERIC(12, 2) DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS deposit_amount_paid NUMERIC(12, 2) DEFAULT 0;

