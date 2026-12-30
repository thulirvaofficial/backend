-- ============================================================================
-- THULIRVA & KARI & CATCH: Multi-App Self-Hosted Distribution
-- Migration 012 (Idempotent)
-- ============================================================================

ALTER TABLE app_releases ADD COLUMN IF NOT EXISTS app_key VARCHAR(40) NOT NULL DEFAULT 'thulirva';
ALTER TABLE app_releases ADD COLUMN IF NOT EXISTS package_name VARCHAR(120) DEFAULT 'com.thulirva.thulirva_app';
ALTER TABLE app_releases ADD COLUMN IF NOT EXISTS signature_verified BOOLEAN DEFAULT false;
ALTER TABLE app_releases ADD COLUMN IF NOT EXISTS platform VARCHAR(20) DEFAULT 'android';
ALTER TABLE app_releases ADD COLUMN IF NOT EXISTS external_download_url TEXT;

CREATE INDEX IF NOT EXISTS idx_app_releases_app_status ON app_releases (app_key, status, version_code DESC);
