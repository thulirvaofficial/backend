-- ============================================================================
-- Migration 014: Ecosystem Master Fix (Safe, Idempotent, Production-Preserving)
-- - Reconciles genuine duplicate categories cleanly (re-links products, NEVER deletes products/orders)
-- - Enforces normalized service-scoped category uniqueness
-- - One-time reset of existing coupon codes ONLY (guarded by system_settings flag; preserves tables & API)
-- - Adds additive KC dynamic scheduling columns (category_type, location_code, is_closed_override)
-- - Seeds non-destructive system_settings defaults for cross-service benefit, KC branding & scheduling
-- ============================================================================

-- 1. Reconcile genuine duplicate categories inside the SAME service_type
DO $$
DECLARE
    grp RECORD;
    canon_id INTEGER;
    dup_id INTEGER;
BEGIN
    FOR grp IN
        SELECT
            COALESCE(NULLIF(LOWER(service_type), ''), 'daily_essentials') AS svc,
            LOWER(REGEXP_REPLACE(TRIM(COALESCE(NULLIF(category_key, ''), NULLIF(slug, ''), name)), '[^a-zA-Z0-9]+', '_', 'g')) AS norm_key,
            ARRAY_AGG(id ORDER BY (CASE WHEN is_active IS NOT FALSE THEN 0 ELSE 1 END) ASC, id ASC) AS ids
        FROM categories
        GROUP BY 1, 2
        HAVING COUNT(*) > 1
    LOOP
        canon_id := grp.ids[1];
        FOREACH dup_id IN ARRAY grp.ids[2:ARRAY_LENGTH(grp.ids, 1)]
        LOOP
            -- Re-link products safely to canonical category (NEVER deletes products or orders)
            UPDATE products
            SET category_id = canon_id,
                updated_at = CURRENT_TIMESTAMP
            WHERE category_id = dup_id;

            -- Remove redundant duplicate shell only after products are safely re-linked
            DELETE FROM categories WHERE id = dup_id;
        END LOOP;
    END LOOP;
END $$;

-- 2. Normalize slugs/keys safely & create service-scoped unique indexes
UPDATE categories
SET category_key = LOWER(REGEXP_REPLACE(TRIM(COALESCE(NULLIF(category_key, ''), NULLIF(slug, ''), name)), '[^a-zA-Z0-9]+', '_', 'g'))
WHERE category_key IS NULL OR TRIM(category_key) = '';

UPDATE categories
SET slug = LOWER(REGEXP_REPLACE(TRIM(COALESCE(NULLIF(slug, ''), category_key, name)), '[^a-zA-Z0-9]+', '-', 'g'))
WHERE slug IS NULL OR TRIM(slug) = '';

CREATE UNIQUE INDEX IF NOT EXISTS idx_categories_service_norm_key_unique
    ON categories (
        COALESCE(NULLIF(LOWER(service_type), ''), 'daily_essentials'),
        LOWER(REGEXP_REPLACE(TRIM(category_key), '[^a-zA-Z0-9]+', '_', 'g'))
    )
    WHERE category_key IS NOT NULL AND TRIM(category_key) <> '';

-- 3. Additive columns for Dynamic KC Pre-Order Scheduling
ALTER TABLE meat_preorder_config ADD COLUMN IF NOT EXISTS preorders_enabled BOOLEAN DEFAULT true;
ALTER TABLE meat_preorder_config ADD COLUMN IF NOT EXISTS weekend_rules JSONB DEFAULT '{}'::jsonb;
ALTER TABLE meat_preorder_config ADD COLUMN IF NOT EXISTS festival_schedules JSONB DEFAULT '[]'::jsonb;
ALTER TABLE meat_preorder_config ADD COLUMN IF NOT EXISTS category_schedules JSONB DEFAULT '{}'::jsonb;
ALTER TABLE meat_preorder_config ADD COLUMN IF NOT EXISTS location_rules JSONB DEFAULT '{}'::jsonb;

ALTER TABLE meat_preorder_slots ADD COLUMN IF NOT EXISTS category_type VARCHAR(40) DEFAULT 'all';
ALTER TABLE meat_preorder_slots ADD COLUMN IF NOT EXISTS location_code VARCHAR(80) DEFAULT 'all';
ALTER TABLE meat_preorder_slots ADD COLUMN IF NOT EXISTS closed_dates JSONB DEFAULT '[]'::jsonb;
ALTER TABLE meat_preorder_slots ADD COLUMN IF NOT EXISTS is_closed_now BOOLEAN DEFAULT false;

-- Ensure unique constraint on meat_slot_bookings for atomic reservation
CREATE UNIQUE INDEX IF NOT EXISTS idx_meat_slot_bookings_unique
    ON meat_slot_bookings (slot_id, delivery_date);

-- 4. Additive order metadata columns for Cross-Service Free KC Delivery audit
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_waiver_reason TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS scheduled_slot_label TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS scheduled_delivery_date DATE;

-- 5. Default system_settings for Cross-Service Benefit, KC Branding & Dynamic Subscription Schedule (idempotent)
INSERT INTO system_settings (setting_key, setting_value, description, updated_by)
VALUES (
    'cross_service_benefits',
    '{"enabled": true, "free_kc_delivery_for_subscribers": true, "min_kc_order": 0, "label": "Thulirva Subscriber Benefit – Free KC Delivery", "description": "Active Thulirva Milk Subscribers automatically receive free delivery on eligible Kari & Catch orders."}'::jsonb,
    'Cross-service Thulirva subscriber benefit for Kari & Catch orders',
    'migration_014'
)
ON CONFLICT (setting_key) DO NOTHING;

INSERT INTO system_settings (setting_key, setting_value, description, updated_by)
VALUES (
    'kc_branding_config',
    '{"brand_name": "Kari & Catch", "tagline": "QUALITY IN EVERY CUT", "desktop_logo_url": "/assets/images/kari_and_catch_logo.png", "mobile_logo_url": "/assets/images/kari_and_catch_logo.png", "app_logo_url": "/assets/images/kari_and_catch_logo.png", "desktop_enabled": true, "mobile_enabled": true, "app_enabled": true, "default_logo_url": "/assets/images/kari_and_catch_logo.png", "version": 1}'::jsonb,
    'Centralized dynamic Kari & Catch branding and logo configuration',
    'migration_014'
)
ON CONFLICT (setting_key) DO NOTHING;

INSERT INTO system_settings (setting_key, setting_value, description, updated_by)
VALUES (
    'thulirva_subscription_schedule',
    '{"timezone": "Asia/Kolkata", "allow_customer_slot_change": true, "min_start_notice_hours": 12, "max_advance_start_days": 30, "delivery_days": ["Mon","Tue","Wed","Thu","Fri","Sat","Sun"], "blocked_dates": [], "location_rules": {}, "slots": [{"id": "morning_early", "slot_name": "Early Morning", "slot_type": "morning", "start_time": "05:30", "end_time": "06:30", "display_text": "Morning (5:30 AM – 6:30 AM)", "capacity": 150, "cutoff_time": "22:00", "is_active": true, "location_code": "all"}, {"id": "morning_standard", "slot_name": "Morning Delivery", "slot_type": "morning", "start_time": "06:00", "end_time": "07:30", "display_text": "Morning (6:00 AM – 7:30 AM)", "capacity": 200, "cutoff_time": "22:00", "is_active": true, "location_code": "all"}, {"id": "evening_standard", "slot_name": "Evening Delivery", "slot_type": "evening", "start_time": "17:30", "end_time": "19:00", "display_text": "Evening (5:30 PM – 7:00 PM)", "capacity": 120, "cutoff_time": "14:00", "is_active": true, "location_code": "all"}]}'::jsonb,
    'Centralized dynamic Thulirva milk subscription scheduling configuration',
    'migration_014'
)
ON CONFLICT (setting_key) DO NOTHING;

-- 6. ONE-TIME reset of ALL existing coupon codes ONLY (guarded so new coupons created later survive restarts!)
DO $$
DECLARE
    seq_name TEXT;
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM system_settings WHERE setting_key = 'coupons_reset_v1'
    ) THEN
        DELETE FROM coupons;
        seq_name := pg_get_serial_sequence('coupons', 'id');
        IF seq_name IS NOT NULL THEN
            PERFORM setval(seq_name, 1, false);
        END IF;
        INSERT INTO system_settings (setting_key, setting_value, description, updated_by)
        VALUES ('coupons_reset_v1', to_jsonb(NOW()::text), 'One-time reset of legacy coupon codes (system & schema preserved)', 'migration_014');
    END IF;
END $$;
