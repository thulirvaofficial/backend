-- ============================================================================
-- Migration 013: Permanent Category Tombstones & Thulirva Eggs Removal
-- Idempotent & safe: preserves KC Eggs (meat_seafood), products, orders & history.
-- ============================================================================

CREATE TABLE IF NOT EXISTS deleted_category_tombstones (
    id SERIAL PRIMARY KEY,
    category_key VARCHAR(120) NOT NULL,
    name VARCHAR(150),
    service_type VARCHAR(40) NOT NULL DEFAULT 'daily_essentials',
    deleted_by VARCHAR(150) DEFAULT 'admin',
    reason TEXT,
    deleted_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (category_key, service_type)
);

CREATE INDEX IF NOT EXISTS idx_deleted_cat_tombstones_lookup
    ON deleted_category_tombstones (service_type, LOWER(category_key));

-- Permanently tombstone unwanted Thulirva (daily_essentials) Eggs category
INSERT INTO deleted_category_tombstones (category_key, name, service_type, deleted_by, reason)
VALUES ('eggs', 'Eggs', 'daily_essentials', 'migration_013', 'Permanent admin deletion requested; KC Eggs (meat_seafood) preserved.')
ON CONFLICT (category_key, service_type) DO NOTHING;

-- Safely unlink (DO NOT delete) any products linked to Thulirva daily_essentials Eggs category
UPDATE products
SET category_id = NULL,
    updated_at = CURRENT_TIMESTAMP
WHERE category_id IN (
    SELECT id FROM categories
    WHERE COALESCE(NULLIF(LOWER(service_type), ''), 'daily_essentials') = 'daily_essentials'
      AND (
          LOWER(COALESCE(slug, '')) IN ('eggs', 'egg')
          OR LOWER(COALESCE(category_key, '')) IN ('eggs', 'egg')
          OR LOWER(TRIM(COALESCE(name, ''))) IN ('eggs', 'fresh eggs')
      )
)
AND COALESCE(NULLIF(LOWER(service_type), ''), 'daily_essentials') = 'daily_essentials';

-- Soft-deactivate any starter auto-seeded Thulirva Eggs products (THU-EGG-*) WITHOUT deleting historical order references
UPDATE products
SET status = 'deleted',
    is_active = false,
    deleted_at = COALESCE(deleted_at, CURRENT_TIMESTAMP),
    updated_at = CURRENT_TIMESTAMP
WHERE COALESCE(NULLIF(LOWER(service_type), ''), 'daily_essentials') = 'daily_essentials'
  AND sku IN ('THU-EGG-CTY-6', 'THU-EGG-WHT-6');

-- Permanently delete the Thulirva (daily_essentials) Eggs category row(s) ONLY.
-- NEVER touch meat_seafood / kc_eggs!
DELETE FROM categories
WHERE COALESCE(NULLIF(LOWER(service_type), ''), 'daily_essentials') = 'daily_essentials'
  AND (
      LOWER(COALESCE(slug, '')) IN ('eggs', 'egg')
      OR LOWER(COALESCE(category_key, '')) IN ('eggs', 'egg')
      OR LOWER(TRIM(COALESCE(name, ''))) IN ('eggs', 'fresh eggs')
  );

-- Align sequence safely
SELECT setval('categories_id_seq', (SELECT GREATEST(MAX(id), 1) FROM categories));
