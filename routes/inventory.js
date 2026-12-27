const express = require("express");
const { pool } = require("../config/database");
const { authenticateToken } = require("../middleware/auth");
const { requirePermission, enforceServiceScope, logEmployeeAudit } = require("../middleware/rbac");
const { normalizeServiceType } = require("../utils/serviceIsolation");
const { bumpCatalogVersion, logInventoryMovement } = require("../services/catalogSyncService");

const router = express.Router();

router.use(authenticateToken, enforceServiceScope);

// GET centralized inventory snapshot (products + variants)
router.get("/", requirePermission("inventory", "view"), async (req, res) => {
    try {
        const svcRaw = req.query.service_type;
        const svc = svcRaw && svcRaw !== "all" ? normalizeServiceType(svcRaw, null, true) : "all";
        const statusFilter = String(req.query.stock_status || "all").toLowerCase();
        const search = String(req.query.search || "").trim().toLowerCase();

        const params = [];
        const conds = ["p.deleted_at IS NULL", "COALESCE(LOWER(p.status), 'active') <> 'deleted'"];
        if (svc && svc !== "all") {
            params.push(svc);
            conds.push(`COALESCE(p.service_type, 'daily_essentials') = $${params.length}`);
        }
        if (search) {
            params.push(`%${search}%`);
            conds.push(`(LOWER(p.name) LIKE $${params.length} OR LOWER(COALESCE(p.sku, '')) LIKE $${params.length})`);
        }
        if (statusFilter === "out") {
            conds.push("COALESCE(p.stock, 0) <= 0");
        } else if (statusFilter === "low") {
            conds.push("COALESCE(p.stock, 0) > 0 AND COALESCE(p.stock, 0) <= COALESCE(p.low_stock_threshold, 10)");
        } else if (statusFilter === "in") {
            conds.push("COALESCE(p.stock, 0) > COALESCE(p.low_stock_threshold, 10)");
        }

        const prodRes = await pool.query(
            `SELECT p.id, p.name, p.sku, p.service_type, p.stock, p.low_stock_threshold,
                    p.price, p.status, p.is_active, p.image, COALESCE(p.unit, p.weight) AS unit, p.version, p.updated_at,
                    c.name AS category_name
             FROM products p
             LEFT JOIN categories c ON c.id = p.category_id
             WHERE ${conds.join(" AND ")}
             ORDER BY COALESCE(p.stock, 0) ASC, p.name ASC`,
            params
        );

        const ids = prodRes.rows.map(r => r.id);
        let variantsByProd = {};
        if (ids.length) {
            const vRes = await pool.query(
                `SELECT id, product_id, name, sku, COALESCE(weight, weight_value::text) AS weight, price, stock, is_active
                 FROM product_variants WHERE product_id = ANY($1::int[]) ORDER BY id ASC`,
                [ids]
            );
            for (const v of vRes.rows || []) {
                if (!variantsByProd[v.product_id]) variantsByProd[v.product_id] = [];
                variantsByProd[v.product_id].push(v);
            }
        }

        const items = prodRes.rows.map(p => ({
            ...p,
            stock: Number(p.stock || 0),
            low_stock_threshold: Number(p.low_stock_threshold ?? 10),
            stock_state: Number(p.stock || 0) <= 0
                ? "out_of_stock"
                : (Number(p.stock || 0) <= Number(p.low_stock_threshold ?? 10) ? "low_stock" : "in_stock"),
            variants: variantsByProd[p.id] || []
        }));

        const summary = {
            total_products: items.length,
            out_of_stock: items.filter(i => i.stock_state === "out_of_stock").length,
            low_stock: items.filter(i => i.stock_state === "low_stock").length,
            in_stock: items.filter(i => i.stock_state === "in_stock").length
        };

        return res.json({ success: true, summary, items });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

// POST atomic stock adjustment (product or variant)
router.post("/adjust", requirePermission("inventory", "edit"), async (req, res) => {
    const client = await pool.connect();
    try {
        const { product_id, variant_id, mode = "delta", quantity, reason = "manual_adjustment", notes = "" } = req.body || {};
        const qtyNum = Number(quantity);
        if (!product_id || !Number.isFinite(qtyNum)) {
            return res.status(400).json({ success: false, message: "product_id and numeric quantity are required." });
        }

        await client.query("BEGIN");
        const prodRes = await client.query(
            "SELECT id, name, service_type, stock, version FROM products WHERE id = $1 FOR UPDATE",
            [Number(product_id)]
        );
        const prod = prodRes.rows[0];
        if (!prod) {
            await client.query("ROLLBACK");
            return res.status(404).json({ success: false, message: "Product not found." });
        }

        let before = Number(prod.stock || 0);
        let after = before;
        let delta = 0;

        if (variant_id) {
            const vRes = await client.query(
                "SELECT id, stock FROM product_variants WHERE id = $1 AND product_id = $2 FOR UPDATE",
                [Number(variant_id), Number(product_id)]
            );
            const v = vRes.rows[0];
            if (!v) {
                await client.query("ROLLBACK");
                return res.status(404).json({ success: false, message: "Variant not found." });
            }
            before = Number(v.stock || 0);
            after = mode === "set" ? Math.max(0, Math.round(qtyNum)) : Math.max(0, Math.round(before + qtyNum));
            delta = after - before;
            await client.query(
                "UPDATE product_variants SET stock = $1, version = COALESCE(version, 1) + 1, updated_at = CURRENT_TIMESTAMP WHERE id = $2",
                [after, Number(variant_id)]
            );
        } else {
            after = mode === "set" ? Math.max(0, Math.round(qtyNum)) : Math.max(0, Math.round(before + qtyNum));
            delta = after - before;
            await client.query(
                `UPDATE products SET stock = $1, version = COALESCE(version, 1) + 1, updated_at = CURRENT_TIMESTAMP WHERE id = $2`,
                [after, Number(product_id)]
            );
        }

        await logInventoryMovement({
            product_id: Number(product_id),
            variant_id: variant_id ? Number(variant_id) : null,
            service_type: prod.service_type || "daily_essentials",
            change_qty: delta,
            balance_before: before,
            balance_after: after,
            reason,
            notes,
            reference_type: "admin_adjustment",
            actor_id: req.user?.employee_code || req.user?.id,
            actor_name: req.user?.name || req.user?.email || "Admin"
        }, client);

        await client.query("COMMIT");

        const catalogVersion = await bumpCatalogVersion(prod.service_type || "daily_essentials", "inventory", "adjusted", product_id, {
            product_id: Number(product_id),
            variant_id: variant_id ? Number(variant_id) : null,
            balance_after: after
        });

        await logEmployeeAudit({
            req,
            module: "inventory",
            action: "stock_adjusted",
            serviceType: prod.service_type,
            targetId: String(product_id),
            reason,
            beforeState: { stock: before, variant_id: variant_id || null },
            afterState: { stock: after, delta, variant_id: variant_id || null }
        });

        return res.json({ success: true, product_id: Number(product_id), variant_id: variant_id || null, balance_before: before, balance_after: after, delta, catalog_version: catalogVersion });
    } catch (err) {
        try { await client.query("ROLLBACK"); } catch (_) {}
        return res.status(500).json({ success: false, message: err.message });
    } finally {
        client.release();
    }
});

// GET stock movement ledger
router.get("/movements", requirePermission("inventory", "view"), async (req, res) => {
    try {
        const svcRaw = req.query.service_type;
        const svc = svcRaw && svcRaw !== "all" ? normalizeServiceType(svcRaw, null, true) : "all";
        const productId = req.query.product_id ? Number(req.query.product_id) : null;
        const limit = Math.min(300, Math.max(1, Number(req.query.limit || 100)));

        const params = [];
        const conds = ["1=1"];
        if (svc && svc !== "all") { params.push(svc); conds.push(`m.service_type = $${params.length}`); }
        if (productId) { params.push(productId); conds.push(`m.product_id = $${params.length}`); }
        params.push(limit);

        const q = await pool.query(
            `SELECT m.*, p.name AS product_name, p.sku
             FROM inventory_movements m
             LEFT JOIN products p ON p.id = m.product_id
             WHERE ${conds.join(" AND ")}
             ORDER BY m.created_at DESC
             LIMIT $${params.length}`,
            params
        );
        return res.json({ success: true, movements: q.rows || [] });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

// GET CSV inventory export
router.get("/export", requirePermission("inventory", "export"), async (req, res) => {
    try {
        const svcRaw = req.query.service_type;
        const svc = svcRaw && svcRaw !== "all" ? normalizeServiceType(svcRaw, null, true) : "all";
        const params = [];
        let where = "p.deleted_at IS NULL";
        if (svc && svc !== "all") { params.push(svc); where += ` AND COALESCE(p.service_type, 'daily_essentials') = $1`; }
        const q = await pool.query(
            `SELECT p.id, p.sku, p.name, p.service_type, c.name AS category, p.price, p.stock, p.low_stock_threshold, p.status
             FROM products p LEFT JOIN categories c ON c.id = p.category_id
             WHERE ${where} ORDER BY p.service_type, p.name`,
            params
        );
        const esc = v => `"${String(v ?? "").replace(/"/g, '""')}"`;
        const lines = ["ID,SKU,Name,Service,Category,Price,Stock,Low Stock Threshold,Status"];
        for (const r of q.rows || []) {
            lines.push([r.id, r.sku, r.name, r.service_type, r.category, r.price, r.stock, r.low_stock_threshold, r.status].map(esc).join(","));
        }
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", `attachment; filename="inventory-${svc}.csv"`);
        return res.send(lines.join("\n"));
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

module.exports = router;

