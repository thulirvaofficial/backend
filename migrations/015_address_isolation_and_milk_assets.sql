-- ============================================================================
-- Migration 015: Address Ownership Hardening + Official Branded Milk/Ghee Assets
-- Safe, idempotent, preserves all legitimate production customer data.
-- ============================================================================

-- 1. Normalize duplicate default addresses per user (keep newest default only)
WITH ranked_defaults AS (
    SELECT id, user_id,
           ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY id DESC) AS rn
    FROM addresses
    WHERE is_default = true AND user_id IS NOT NULL
)
UPDATE addresses
SET is_default = false
WHERE id IN (SELECT id FROM ranked_defaults WHERE rn > 1);

-- 2. Indexes for strict per-customer address isolation and uniqueness of default address
CREATE INDEX IF NOT EXISTS idx_addresses_user_id ON addresses (user_id);

CREATE UNIQUE INDEX IF NOT EXISTS idx_addresses_one_default_per_user
    ON addresses (user_id)
    WHERE is_default = true AND user_id IS NOT NULL;

-- 3. Replace distorted/mislabeled milk bottle & ghee product images with exact original-logo assets
UPDATE products
SET image = '/assets/images/products/fresh_cow_milk_500ml.png?v=20261231c',
    updated_at = CURRENT_TIMESTAMP
WHERE id = 1
  AND LOWER(name) LIKE '%milk%'
  AND (image LIKE '%prod_1795864873254_590%' OR image LIKE '%fresh_cow_milk%');

UPDATE products
SET image = '/assets/images/products/fresh_cow_milk_1l.png?v=20261231c',
    updated_at = CURRENT_TIMESTAMP
WHERE id = 2
  AND LOWER(name) LIKE '%milk%'
  AND (image LIKE '%prod_1795864830067_654%' OR image LIKE '%fresh_cow_milk%');

UPDATE products
SET image = '/assets/images/products/pure_cow_ghee_branded.png?v=20261231c',
    updated_at = CURRENT_TIMESTAMP
WHERE id = 3
  AND LOWER(name) LIKE '%ghee%'
  AND (image LIKE '%prod_1795864796418_11%' OR image LIKE '%pure_cow_ghee%');

UPDATE subscription_plans
SET product_image = '/assets/images/products/fresh_cow_milk_500ml.png?v=20261231c',
    updated_at = CURRENT_TIMESTAMP
WHERE LOWER(COALESCE(product_name, '')) LIKE '%milk%'
  AND (LOWER(COALESCE(product_name, '')) LIKE '%500%' OR LOWER(COALESCE(time_period, '')) LIKE '%500%');

UPDATE subscription_plans
SET product_image = '/assets/images/products/fresh_cow_milk_1l.png?v=20261231c',
    updated_at = CURRENT_TIMESTAMP
WHERE LOWER(COALESCE(product_name, '')) LIKE '%milk%'
  AND (LOWER(COALESCE(product_name, '')) LIKE '%1 litre%' OR LOWER(COALESCE(product_name, '')) LIKE '%1l%' OR LOWER(COALESCE(time_period, '')) LIKE '%1 litre%');
