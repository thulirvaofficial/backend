-- ============================================================
-- Migration 008: Master System Audit, Price Protection,
-- Pending Actions, Dynamic Banners & Bank Verification Upgrade
-- Strictly additive & idempotent — preserves all existing data
-- ============================================================

-- 1. Immutable Product Price Audit History (approved changes + blocked attempts)
CREATE TABLE IF NOT EXISTS product_price_audit_logs (
    id BIGSERIAL PRIMARY KEY,
    product_id INTEGER,
    variant_id INTEGER,
    plan_id INTEGER,
    service_type VARCHAR(40) DEFAULT 'daily_essentials',
    field_changed VARCHAR(80) NOT NULL,
    previous_value TEXT,
    new_value TEXT,
    actor_id VARCHAR(80),
    actor_name VARCHAR(150),
    actor_role VARCHAR(60),
    reason TEXT,
    status VARCHAR(30) DEFAULT 'approved',
    ip_address VARCHAR(80),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_price_audit_product_created
    ON product_price_audit_logs (product_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_price_audit_status_created
    ON product_price_audit_logs (status, created_at DESC);

-- 2. Centralized Admin Approval Requests (employee access, role/permission changes, product/area/service access)
CREATE TABLE IF NOT EXISTS admin_approval_requests (
    id BIGSERIAL PRIMARY KEY,
    request_type VARCHAR(60) NOT NULL,
    service_type VARCHAR(40) DEFAULT 'daily_essentials',
    target_id VARCHAR(120),
    title VARCHAR(200) NOT NULL,
    description TEXT,
    requested_by VARCHAR(120),
    requested_by_role VARCHAR(60),
    payload JSONB DEFAULT '{}'::jsonb,
    status VARCHAR(30) DEFAULT 'pending',
    reviewed_by VARCHAR(120),
    reviewed_at TIMESTAMP,
    review_note TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_admin_approval_status_type
    ON admin_approval_requests (status, request_type, created_at DESC);

-- 3. Dynamic Banner Scheduling & Isolation Columns
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'banners') THEN
        ALTER TABLE banners ADD COLUMN IF NOT EXISTS service_type VARCHAR(40) DEFAULT 'daily_essentials';
        ALTER TABLE banners ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT true;
        ALTER TABLE banners ADD COLUMN IF NOT EXISTS sort_order INTEGER DEFAULT 1;
        ALTER TABLE banners ADD COLUMN IF NOT EXISTS starts_at TIMESTAMP;
        ALTER TABLE banners ADD COLUMN IF NOT EXISTS expires_at TIMESTAMP;
        ALTER TABLE banners ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP;
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_banners_service_active_sort
    ON banners (service_type, is_active, sort_order ASC, id DESC);

-- 4. Partner Bank Accounts Verification & Passbook Columns
CREATE TABLE IF NOT EXISTS partner_bank_accounts (
    id VARCHAR(100) PRIMARY KEY,
    partner_id VARCHAR(50) NOT NULL,
    account_holder_name VARCHAR(100) NOT NULL,
    account_number VARCHAR(50) NOT NULL,
    ifsc_code VARCHAR(20) NOT NULL,
    bank_name VARCHAR(100),
    branch_name VARCHAR(100),
    account_type VARCHAR(30) DEFAULT 'Savings',
    passbook_url TEXT,
    verification_status VARCHAR(30) DEFAULT 'PENDING',
    rejection_reason TEXT,
    is_verified BOOLEAN DEFAULT false,
    is_primary BOOLEAN DEFAULT true,
    verified_at TIMESTAMP,
    verified_by VARCHAR(100),
    upi_id VARCHAR(120),
    payout_preference VARCHAR(20) DEFAULT 'bank',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'partner_bank_accounts') THEN
        ALTER TABLE partner_bank_accounts ADD COLUMN IF NOT EXISTS passbook_url TEXT;
        ALTER TABLE partner_bank_accounts ADD COLUMN IF NOT EXISTS verification_status VARCHAR(30) DEFAULT 'PENDING';
        ALTER TABLE partner_bank_accounts ADD COLUMN IF NOT EXISTS rejection_reason TEXT;
        ALTER TABLE partner_bank_accounts ADD COLUMN IF NOT EXISTS verified_at TIMESTAMP;
        ALTER TABLE partner_bank_accounts ADD COLUMN IF NOT EXISTS verified_by VARCHAR(100);
        ALTER TABLE partner_bank_accounts ADD COLUMN IF NOT EXISTS upi_id VARCHAR(120);
        ALTER TABLE partner_bank_accounts ADD COLUMN IF NOT EXISTS payout_preference VARCHAR(20) DEFAULT 'bank';
        ALTER TABLE partner_bank_accounts ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP;
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_partner_bank_partner_status
    ON partner_bank_accounts (partner_id, verification_status, created_at DESC);

-- 5. Support Ticket Escalation & Resolution Columns
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'support_tickets') THEN
        ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS service_type VARCHAR(40) DEFAULT 'daily_essentials';
        ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS escalated_at TIMESTAMP;
        ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS escalated_by VARCHAR(120);
        ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS escalation_reason TEXT;
        ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS resolution_summary TEXT;
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_support_tickets_status_priority
    ON support_tickets (status, priority, service_type);

-- 6. Ensure Products Pricing/Tax Columns Exist (for MRP, GST, HSN enforcement)
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'products') THEN
        ALTER TABLE products ADD COLUMN IF NOT EXISTS mrp NUMERIC(12,2);
        ALTER TABLE products ADD COLUMN IF NOT EXISTS tax_rate NUMERIC(5,2) DEFAULT 0;
        ALTER TABLE products ADD COLUMN IF NOT EXISTS hsn_code VARCHAR(30);
    END IF;
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'veg_pos_bills') THEN
        ALTER TABLE veg_pos_bills ADD COLUMN IF NOT EXISTS service_type VARCHAR(40) DEFAULT 'thulirva';
    END IF;
END $$;

