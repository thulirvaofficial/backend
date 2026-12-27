const express = require("express");
const { pool } = require("../config/database");
const { normalizeServiceType } = require("../utils/serviceIsolation");
const { getCatalogVersions } = require("../services/catalogSyncService");

const router = express.Router();

// Public monotonic catalog version endpoint (all apps poll or verify against Socket.IO)
router.get("/version", async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
        const svc = req.query.service_type || "all";
        const versions = await getCatalogVersions(svc);
        return res.json({ success: true, versions, timestamp: new Date().toISOString() });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

// Public catalog delta/snapshot endpoint scoped cleanly by service_type
router.get("/sync", async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
        const svc = normalizeServiceType(req.query.service_type || "daily_essentials", "daily_essentials", false);
        const sinceVersion = Number(req.query.since_version || 0);
        const meta = await getCatalogVersions(svc);
        if (sinceVersion > 0 && meta.catalog_version <= sinceVersion) {
            return res.json({ success: true, up_to_date: true, service_type: svc, version: meta });
        }
        const [cats, prods] = await Promise.all([
            pool.query(
                `SELECT id, name, slug, description, image, banner_image, thumbnail_image, icon, parent_id, display_order, is_active, service_type, version, updated_at
                 FROM categories WHERE COALESCE(service_type, 'daily_essentials') = $1 AND COALESCE(is_active, true) = true
                 ORDER BY COALESCE(display_order, 0) ASC, name ASC`,
                [svc]
            ),
            pool.query(
                `SELECT id, name, sku, category_id, category, description, price, COALESCE(mrp, compare_price) AS mrp, tax_rate, hsn_code, COALESCE(unit, weight) AS unit, stock, low_stock_threshold,
                        image, images, is_featured, is_subscription_eligible, is_active, status, service_type, version, updated_at
                 FROM products WHERE deleted_at IS NULL AND COALESCE(is_active, true) = true AND COALESCE(service_type, 'daily_essentials') = $1
                 ORDER BY id ASC`,
                [svc]
            )
        ]);
        return res.json({
            success: true,
            up_to_date: false,
            service_type: svc,
            version: meta,
            categories: cats.rows || [],
            products: prods.rows || []
        });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

module.exports = router;

