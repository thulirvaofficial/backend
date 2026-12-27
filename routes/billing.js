const express = require("express");
const { pool } = require("../config/database");
const { authenticateToken } = require("../middleware/auth");
const { requirePermission, enforceServiceScope, logEmployeeAudit } = require("../middleware/rbac");
const { normalizeServiceType } = require("../utils/serviceIsolation");
const { bumpCatalogVersion, logInventoryMovement } = require("../services/catalogSyncService");

const router = express.Router();
router.use(authenticateToken, enforceServiceScope);

// GET catalog items for centralized POS Billing (Thulirva OR Kari & Catch)
router.get("/catalog", requirePermission("orders", "view"), async (req, res) => {
    try {
        const svc = normalizeServiceType(req.query.service_type || "daily_essentials", "daily_essentials", false);
        const q = String(req.query.search || "").trim().toLowerCase();
        const params = [svc];
        let where = "p.deleted_at IS NULL AND COALESCE(p.is_active, true) = true AND COALESCE(p.service_type, 'daily_essentials') = $1";
        if (q) {
            params.push(`%${q}%`);
            where += ` AND (LOWER(p.name) LIKE $2 OR LOWER(COALESCE(p.sku, '')) LIKE $2)`;
        }
        const prodRes = await pool.query(
            `SELECT p.id, p.name, p.sku, p.price, COALESCE(p.mrp, p.compare_price) AS mrp, p.tax_rate, p.hsn_code, p.stock, COALESCE(p.unit, p.weight) AS unit, p.image, p.images, p.service_type, c.name AS category_name
             FROM products p
             LEFT JOIN categories c ON c.id = p.category_id
             WHERE ${where}
             ORDER BY p.name ASC`,
            params
        );
        const ids = prodRes.rows.map(r => r.id);
        let variantsByProd = {};
        if (ids.length) {
            const vRes = await pool.query(
                "SELECT id, product_id, name, sku, COALESCE(weight, weight_value::text) AS weight, price, stock, tax_rate FROM product_variants WHERE product_id = ANY($1::int[]) AND COALESCE(is_active, true) = true ORDER BY id ASC",
                [ids]
            );
            for (const v of vRes.rows || []) {
                if (!variantsByProd[v.product_id]) variantsByProd[v.product_id] = [];
                variantsByProd[v.product_id].push(v);
            }
        }
        return res.json({
            success: true,
            service_type: svc,
            products: prodRes.rows.map(p => ({ ...p, variants: variantsByProd[p.id] || [] }))
        });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

// POST create server-authoritative invoice/order with immutable snapshot
router.post("/invoices", requirePermission("orders", "edit"), async (req, res) => {
    const client = await pool.connect();
    try {
        const body = req.body || {};
        const svc = normalizeServiceType(body.service_type || "daily_essentials", "daily_essentials", false);
        const rawItems = Array.isArray(body.items) ? body.items : [];
        if (!rawItems.length) {
            return res.status(400).json({ success: false, message: "At least one item is required." });
        }

        await client.query("BEGIN");

        let subtotal = 0;
        let taxTotal = 0;
        const snapshotItems = [];

        for (const raw of rawItems) {
            const qty = Math.max(1, Number(raw.quantity || 1));
            if (!raw.product_id) {
                throw Object.assign(new Error("Missing product_id in billing item."), { statusCode: 400 });
            }
            const pRes = await client.query(
                "SELECT id, name, sku, price, COALESCE(mrp, compare_price) AS mrp, tax_rate, hsn_code, stock, service_type, COALESCE(unit, weight) AS unit FROM products WHERE id = $1 AND deleted_at IS NULL FOR UPDATE",
                [Number(raw.product_id)]
            );
            const prod = pRes.rows[0];
            if (!prod) {
                throw Object.assign(new Error(`Product #${raw.product_id} not found.`), { statusCode: 404 });
            }
            if (normalizeServiceType(prod.service_type, "daily_essentials", false) !== svc) {
                throw Object.assign(new Error(`Cross-service billing blocked: "${prod.name}" belongs to a different service.`), { statusCode: 400 });
            }

            let unitPrice = Number(prod.price || 0); // NEVER trust frontend-submitted prices
            let taxRate = Number(prod.tax_rate || 0);
            let variantName = null;
            let variantId = null;

            if (raw.variant_id) {
                const vRes = await client.query(
                    "SELECT id, name, price, stock, tax_rate, sku FROM product_variants WHERE id = $1 AND product_id = $2 FOR UPDATE",
                    [Number(raw.variant_id), prod.id]
                );
                const v = vRes.rows[0];
                if (!v) throw Object.assign(new Error(`Variant #${raw.variant_id} not found for ${prod.name}.`), { statusCode: 404 });
                if (Number(v.stock || 0) < qty) {
                    throw Object.assign(new Error(`Insufficient stock for ${prod.name} (${v.name}). Available: ${v.stock}`), { statusCode: 400 });
                }
                unitPrice = Number(v.price || prod.price || 0);
                taxRate = Number(v.tax_rate ?? prod.tax_rate ?? 0);
                variantName = v.name;
                variantId = v.id;
                const vAfter = Number(v.stock || 0) - qty;
                await client.query("UPDATE product_variants SET stock = $1, version = COALESCE(version,1)+1 WHERE id = $2", [vAfter, v.id]);
                await logInventoryMovement({
                    product_id: prod.id, variant_id: v.id, service_type: svc,
                    change_qty: -qty, balance_before: Number(v.stock || 0), balance_after: vAfter,
                    reason: "pos_billing", reference_type: "invoice",
                    actor_id: req.user?.employee_code || req.user?.id, actor_name: req.user?.name || "Billing Staff"
                }, client);
            } else {
                const curStock = Number(prod.stock || 0);
                if (curStock < qty) {
                    throw Object.assign(new Error(`Insufficient stock for ${prod.name}. Available: ${curStock}`), { statusCode: 400 });
                }
                const after = curStock - qty;
                await client.query("UPDATE products SET stock = $1, version = COALESCE(version,1)+1, updated_at = CURRENT_TIMESTAMP WHERE id = $2", [after, prod.id]);
                await logInventoryMovement({
                    product_id: prod.id, service_type: svc,
                    change_qty: -qty, balance_before: curStock, balance_after: after,
                    reason: "pos_billing", reference_type: "invoice",
                    actor_id: req.user?.employee_code || req.user?.id, actor_name: req.user?.name || "Billing Staff"
                }, client);
            }

            const lineSub = Number((unitPrice * qty).toFixed(2));
            const lineTax = Number(((lineSub * taxRate) / 100).toFixed(2));
            subtotal += lineSub;
            taxTotal += lineTax;
            snapshotItems.push({
                product_id: prod.id,
                product_name: prod.name,
                sku: prod.sku || null,
                hsn_code: prod.hsn_code || null,
                variant_id: variantId,
                variant_name: variantName,
                unit: prod.unit || null,
                quantity: qty,
                unit_price: unitPrice,
                tax_rate: taxRate,
                tax_amount: lineTax,
                line_total: Number((lineSub + lineTax).toFixed(2))
            });
        }

        // Server-validated discount (percentage capped at 25% unless super_admin)
        let discountAmount = 0;
        const rawDisc = Number(body.discount_amount || 0);
        if (Number.isFinite(rawDisc) && rawDisc > 0) {
            const maxDisc = String(req.user?.role).toLowerCase() === "super_admin" ? subtotal : subtotal * 0.25;
            discountAmount = Number(Math.min(rawDisc, maxDisc).toFixed(2));
        }
        const finalTotal = Number(Math.max(0, subtotal + taxTotal - discountAmount).toFixed(2));
        const prefix = svc === "meat_seafood" ? "KC-INV" : "TH-INV";
        const invNumber = `${prefix}-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${Math.floor(1000 + Math.random() * 9000)}`;

        const snapshot = {
            invoice_number: invNumber,
            service_type: svc,
            billed_at: new Date().toISOString(),
            billed_by: req.user?.name || req.user?.email || "POS Staff",
            customer_name: String(body.customer_name || "Walk-in Customer").trim().slice(0, 140),
            customer_phone: String(body.customer_phone || "").trim().slice(0, 30),
            payment_method: String(body.payment_method || "cash").toLowerCase().slice(0, 40),
            subtotal: Number(subtotal.toFixed(2)),
            discount_amount: discountAmount,
            tax_total: Number(taxTotal.toFixed(2)),
            final_total: finalTotal,
            items: snapshotItems
        };

        const ordRes = await client.query(
            `INSERT INTO orders
             (customer_name, customer_phone, service_type, subtotal, discount_amount, tax_total, delivery_charge, total,
              payment_method, payment_status, order_status, delivery_type, billing_source, invoice_number, invoice_snapshot)
             VALUES ($1,$2,$3,$4,$5,$6,0,$7,$8,'paid','delivered','pickup','central_pos',$9,$10::jsonb)
             RETURNING id, invoice_number, service_type, total, tax_total, discount_amount, created_at`,
            [
                snapshot.customer_name,
                snapshot.customer_phone,
                svc,
                snapshot.subtotal,
                snapshot.discount_amount,
                snapshot.tax_total,
                snapshot.final_total,
                snapshot.payment_method,
                invNumber,
                JSON.stringify(snapshot)
            ]
        );
        const orderId = ordRes.rows[0].id;
        for (const it of snapshotItems) {
            await client.query(
                `INSERT INTO order_items (order_id, product_id, product_name, price, quantity, total, variant_id, variant_name)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
                [orderId, it.product_id, it.product_name, it.unit_price, it.quantity, it.line_total, it.variant_id, it.variant_name]
            );
        }
        await client.query("COMMIT");

        await bumpCatalogVersion(svc, "inventory", "billed", orderId);
        await logEmployeeAudit({
            req, module: "billing", action: "invoice_created", serviceType: svc,
            targetId: invNumber, afterState: { order_id: orderId, final_total: finalTotal, item_count: snapshotItems.length }
        });

        return res.status(201).json({ success: true, order_id: orderId, invoice: snapshot });
    } catch (err) {
        try { await client.query("ROLLBACK"); } catch (_) {}
        return res.status(err.statusCode || 500).json({ success: false, message: err.message });
    } finally {
        client.release();
    }
});

// GET historical immutable invoices
router.get("/invoices", requirePermission("orders", "view"), async (req, res) => {
    try {
        const svcRaw = req.query.service_type;
        const svc = svcRaw && svcRaw !== "all" ? normalizeServiceType(svcRaw, null, true) : "all";
        const params = [];
        let where = "billing_source = 'central_pos'";
        if (svc && svc !== "all") { params.push(svc); where += ` AND service_type = $1`; }
        const q = await pool.query(
            `SELECT id, invoice_number, service_type, customer_name, customer_phone, subtotal, discount_amount, tax_total, total, payment_method, invoice_snapshot, created_at
             FROM orders WHERE ${where} ORDER BY created_at DESC LIMIT 150`,
            params
        );
        return res.json({ success: true, invoices: q.rows || [] });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

module.exports = router;

