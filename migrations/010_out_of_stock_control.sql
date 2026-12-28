-- Migration 010: Authoritative Out-of-Stock & Manual Availability Control
-- Preserves all existing product IDs, names, prices, and service_type isolation.

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'products') THEN
        ALTER TABLE products ADD COLUMN IF NOT EXISTS manual_out_of_stock BOOLEAN DEFAULT false;
        UPDATE products SET manual_out_of_stock = false WHERE manual_out_of_stock IS NULL;
    END IF;
END $$;

