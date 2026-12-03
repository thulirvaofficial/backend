-- ============================================================================
-- THULIRVA: Market Fresh Category & Prepaid Pickup Order System
-- Migration 003
-- ============================================================================

ALTER TABLE orders ADD COLUMN IF NOT EXISTS pickup_id VARCHAR(60) UNIQUE;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS is_prepaid_pickup BOOLEAN DEFAULT false;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS pickup_generated_at TIMESTAMP;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS pickup_expires_at TIMESTAMP;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS pickup_collected_at TIMESTAMP;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS pickup_collected_by VARCHAR(150);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS pickup_collected_staff_id VARCHAR(100);

CREATE INDEX IF NOT EXISTS idx_orders_pickup_id ON orders (pickup_id);

