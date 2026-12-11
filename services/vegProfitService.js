const fs = require("fs");
const path = require("path");
const { pool, isDbOnline } = require("../config/database");
const vegPosService = require("./vegPosService");

const STORE_FILE = path.resolve(__dirname, "..", "data", "veg_profit_store.json");

function readJsonStore() {
    try {
        if (fs.existsSync(STORE_FILE)) {
            return JSON.parse(fs.readFileSync(STORE_FILE, "utf8"));
        }
    } catch (_) {}
    return { suppliers: [], purchases: [], expenses: [], wastage: [], sales: [] };
}

function writeJsonStore(store) {
    const dir = path.dirname(STORE_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const tmp = STORE_FILE + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2), "utf8");
    fs.renameSync(tmp, STORE_FILE);
}

async function ensureProfitTables() {
    if (!isDbOnline()) return;
    const stmts = [
        `CREATE TABLE IF NOT EXISTS veg_suppliers (
            id SERIAL PRIMARY KEY,
            name VARCHAR(150) NOT NULL,
            phone VARCHAR(40),
            address TEXT,
            notes TEXT,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )`,
        `CREATE TABLE IF NOT EXISTS veg_purchases (
            id SERIAL PRIMARY KEY,
            product_id VARCHAR(100),
            product_name VARCHAR(200) NOT NULL,
            supplier_id INTEGER REFERENCES veg_suppliers(id) ON DELETE SET NULL,
            supplier_name VARCHAR(150),
            quantity_kg NUMERIC(12,3) NOT NULL,
            purchase_price_per_kg NUMERIC(12,2) NOT NULL,
            total_cost NUMERIC(14,2) NOT NULL,
            purchase_date DATE DEFAULT CURRENT_DATE,
            notes TEXT,
            created_by VARCHAR(100),
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )`,
        `CREATE TABLE IF NOT EXISTS veg_expenses (
            id SERIAL PRIMARY KEY,
            category VARCHAR(60) NOT NULL,
            description TEXT,
            amount NUMERIC(14,2) NOT NULL,
            expense_date DATE DEFAULT CURRENT_DATE,
            created_by VARCHAR(100),
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )`,
        `CREATE TABLE IF NOT EXISTS veg_wastage (
            id SERIAL PRIMARY KEY,
            product_id VARCHAR(100),
            product_name VARCHAR(200) NOT NULL,
            quantity_kg NUMERIC(12,3) NOT NULL,
            estimated_cost NUMERIC(14,2) NOT NULL DEFAULT 0,
            reason TEXT,
            wastage_date DATE DEFAULT CURRENT_DATE,
            created_by VARCHAR(100),
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )`,
        `CREATE TABLE IF NOT EXISTS veg_manual_sales (
            id SERIAL PRIMARY KEY,
            product_id VARCHAR(100),
            product_name VARCHAR(200) NOT NULL,
            quantity_kg NUMERIC(12,3) NOT NULL,
            selling_price_per_kg NUMERIC(12,2) NOT NULL,
            total_sales NUMERIC(14,2) NOT NULL,
            sale_date DATE DEFAULT CURRENT_DATE,
            notes TEXT,
            created_by VARCHAR(100),
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )`
    ];
    for (const s of stmts) {
        await pool.query(s).catch(e => console.warn("[VEG PROFIT MIGRATION WARN]:", e.message));
    }
    await pool.query(`
        ALTER TABLE veg_expenses ADD COLUMN IF NOT EXISTS title VARCHAR(150);
        ALTER TABLE veg_expenses ADD COLUMN IF NOT EXISTS payment_method VARCHAR(40) DEFAULT 'cash';
    `).catch(() => {});
}

async function listSuppliers() {
    await ensureProfitTables();
    if (isDbOnline()) {
        const res = await pool.query("SELECT * FROM veg_suppliers ORDER BY name ASC");
        return res.rows;
    }
    return readJsonStore().suppliers;
}

async function createSupplier({ name, phone, address, notes }) {
    if (!name || !String(name).trim()) throw new Error("Supplier name is required");
    await ensureProfitTables();
    if (isDbOnline()) {
        const res = await pool.query(
            "INSERT INTO veg_suppliers (name, phone, address, notes) VALUES ($1, $2, $3, $4) RETURNING *",
            [String(name).trim(), phone || null, address || null, notes || null]
        );
        return res.rows[0];
    }
    const store = readJsonStore();
    const row = { id: Date.now(), name: String(name).trim(), phone: phone || "", address: address || "", notes: notes || "", created_at: new Date().toISOString() };
    store.suppliers.push(row);
    writeJsonStore(store);
    return row;
}

async function recordPurchase({ product_id, product_name, supplier_id, supplier_name, quantity_kg, purchase_price_per_kg, purchase_date, notes, created_by }) {
    const qty = Number(quantity_kg);
    const unitCost = Number(purchase_price_per_kg);
    if (!product_name || isNaN(qty) || qty <= 0 || isNaN(unitCost) || unitCost < 0) {
        throw new Error("Valid vegetable name, positive quantity (kg), and purchase price per kg are required.");
    }
    const totalCost = Number((qty * unitCost).toFixed(2));
    const pDate = purchase_date || new Date().toISOString().slice(0, 10);
    await ensureProfitTables();

    if (isDbOnline()) {
        const client = await pool.connect();
        try {
            await client.query("BEGIN");
            const ins = await client.query(
                `INSERT INTO veg_purchases (product_id, product_name, supplier_id, supplier_name, quantity_kg, purchase_price_per_kg, total_cost, purchase_date, notes, created_by)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
                [product_id ? String(product_id) : null, String(product_name).trim(), supplier_id ? Number(supplier_id) : null, supplier_name || null, qty, unitCost, totalCost, pDate, notes || null, created_by || "admin"]
            );
            if (product_id) {
                await client.query(
                    "UPDATE veg_pos_products SET stock_qty = COALESCE(stock_qty, 0) + $1, updated_at = NOW() WHERE id = $2",
                    [qty, String(product_id)]
                ).catch(() => {});
            }
            await client.query("COMMIT");
            return ins.rows[0];
        } catch (err) {
            await client.query("ROLLBACK").catch(() => {});
            throw err;
        } finally {
            client.release();
        }
    }

    const store = readJsonStore();
    const row = { id: Date.now(), product_id: product_id || null, product_name: String(product_name).trim(), supplier_id: supplier_id || null, supplier_name: supplier_name || "", quantity_kg: qty, purchase_price_per_kg: unitCost, total_cost: totalCost, purchase_date: pDate, notes: notes || "", created_by: created_by || "admin", created_at: new Date().toISOString() };
    store.purchases.unshift(row);
    writeJsonStore(store);
    return row;
}

async function recordManualSale({ product_id, product_name, quantity_kg, selling_price_per_kg, sale_date, notes, created_by }) {
    const qty = Number(quantity_kg);
    const sellPrice = Number(selling_price_per_kg);
    if (!product_name || isNaN(qty) || qty <= 0 || isNaN(sellPrice) || sellPrice < 0) {
        throw new Error("Valid vegetable name, positive quantity (kg), and selling price per kg are required.");
    }
    const totalSales = Number((qty * sellPrice).toFixed(2));
    const sDate = sale_date || new Date().toISOString().slice(0, 10);
    await ensureProfitTables();

    if (isDbOnline()) {
        const client = await pool.connect();
        try {
            await client.query("BEGIN");
            if (product_id) {
                const stk = await client.query(
                    "UPDATE veg_pos_products SET stock_qty = stock_qty - $1, updated_at = NOW() WHERE id = $2 AND COALESCE(stock_qty, 0) >= $1 RETURNING id",
                    [qty, String(product_id)]
                ).catch(() => ({ rows: [{ id: product_id }] }));
                if (stk.rows && stk.rows.length === 0) {
                    throw new Error(`Insufficient stock for ${product_name} (negative inventory is blocked).`);
                }
            }
            const ins = await client.query(
                `INSERT INTO veg_manual_sales (product_id, product_name, quantity_kg, selling_price_per_kg, total_sales, sale_date, notes, created_by)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
                [product_id ? String(product_id) : null, String(product_name).trim(), qty, sellPrice, totalSales, sDate, notes || null, created_by || "admin"]
            );
            await client.query("COMMIT");
            return ins.rows[0];
        } catch (err) {
            await client.query("ROLLBACK").catch(() => {});
            throw err;
        } finally {
            client.release();
        }
    }

    const store = readJsonStore();
    const row = { id: Date.now(), product_id: product_id || null, product_name: String(product_name).trim(), quantity_kg: qty, selling_price_per_kg: sellPrice, total_sales: totalSales, sale_date: sDate, notes: notes || "", created_by: created_by || "admin", created_at: new Date().toISOString() };
    store.sales.unshift(row);
    writeJsonStore(store);
    return row;
}

async function recordExpense({ title, category, description, amount, expense_date, payment_method, created_by }) {
    const amt = Number(amount);
    if (!category || isNaN(amt) || amt <= 0) {
        throw new Error("Expense category and positive amount are required.");
    }
    const eDate = expense_date || new Date().toISOString().slice(0, 10);
    const cleanTitle = String(title || description || category).trim();
    const cleanMethod = String(payment_method || "cash").trim().toLowerCase();
    await ensureProfitTables();
    if (isDbOnline()) {
        const res = await pool.query(
            "INSERT INTO veg_expenses (title, category, description, amount, expense_date, payment_method, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *",
            [cleanTitle, String(category).trim().toLowerCase(), description || null, amt, eDate, cleanMethod, created_by || "admin"]
        );
        return res.rows[0];
    }
    const store = readJsonStore();
    const row = { id: Date.now(), title: cleanTitle, category: String(category).trim().toLowerCase(), description: description || "", amount: amt, expense_date: eDate, payment_method: cleanMethod, created_by: created_by || "admin", created_at: new Date().toISOString() };
    store.expenses.unshift(row);
    writeJsonStore(store);
    return row;
}

async function deleteExpense(id) {
    await ensureProfitTables();
    if (isDbOnline()) {
        await pool.query("DELETE FROM veg_expenses WHERE id = $1", [Number(id)]);
        return { success: true };
    }
    const store = readJsonStore();
    store.expenses = (store.expenses || []).filter(e => String(e.id) !== String(id));
    writeJsonStore(store);
    return { success: true };
}

async function recordWastage({ product_id, product_name, quantity_kg, estimated_cost, reason, wastage_date, created_by }) {
    const qty = Number(quantity_kg);
    if (!product_name || isNaN(qty) || qty <= 0) {
        throw new Error("Vegetable name and positive wasted quantity (kg) are required.");
    }
    const estCost = Number(estimated_cost || 0);
    const wDate = wastage_date || new Date().toISOString().slice(0, 10);
    await ensureProfitTables();

    if (isDbOnline()) {
        const client = await pool.connect();
        try {
            await client.query("BEGIN");
            if (product_id) {
                await client.query(
                    "UPDATE veg_pos_products SET stock_qty = GREATEST(0, COALESCE(stock_qty, 0) - $1), updated_at = NOW() WHERE id = $2",
                    [qty, String(product_id)]
                ).catch(() => {});
            }
            const res = await client.query(
                "INSERT INTO veg_wastage (product_id, product_name, quantity_kg, estimated_cost, reason, wastage_date, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *",
                [product_id ? String(product_id) : null, String(product_name).trim(), qty, estCost, reason || null, wDate, created_by || "admin"]
            );
            await client.query("COMMIT");
            return res.rows[0];
        } catch (err) {
            await client.query("ROLLBACK").catch(() => {});
            throw err;
        } finally {
            client.release();
        }
    }
    const store = readJsonStore();
    const row = { id: Date.now(), product_id: product_id || null, product_name: String(product_name).trim(), quantity_kg: qty, estimated_cost: estCost, reason: reason || "", wastage_date: wDate, created_by: created_by || "admin", created_at: new Date().toISOString() };
    store.wastage.unshift(row);
    writeJsonStore(store);
    return row;
}

async function getRawDatasets() {
    await ensureProfitTables();
    let purchases = [], expenses = [], wastage = [], manualSales = [], bills = [], vegProducts = [];

    if (isDbOnline()) {
        const [pRes, eRes, wRes, sRes] = await Promise.all([
            pool.query("SELECT * FROM veg_purchases ORDER BY purchase_date DESC, id DESC").catch(() => ({ rows: [] })),
            pool.query("SELECT * FROM veg_expenses ORDER BY expense_date DESC, id DESC").catch(() => ({ rows: [] })),
            pool.query("SELECT * FROM veg_wastage ORDER BY wastage_date DESC, id DESC").catch(() => ({ rows: [] })),
            pool.query("SELECT * FROM veg_manual_sales ORDER BY sale_date DESC, id DESC").catch(() => ({ rows: [] }))
        ]);
        purchases = pRes.rows;
        expenses = eRes.rows;
        wastage = wRes.rows;
        manualSales = sRes.rows;
    } else {
        const st = readJsonStore();
        purchases = st.purchases || [];
        expenses = st.expenses || [];
        wastage = st.wastage || [];
        manualSales = st.sales || [];
    }

    try {
        const bRes = await vegPosService.getBills({ limit: 1000 });
        bills = Array.isArray(bRes?.bills) ? bRes.bills : (Array.isArray(bRes) ? bRes : []);
    } catch (_) {}
    try {
        vegProducts = await vegPosService.getProducts({ active_only: false });
    } catch (_) {}

    return { purchases, expenses, wastage, manualSales, bills, vegProducts };
}

/**
 * Compute COGS accurately from weighted-average purchase cost per vegetable (or fallback 0 if unpurchased),
 * Gross Profit = Total Sales - COGS, and Net Profit = Gross Profit - Operating Expenses - Wastage Cost.
 */
async function getProfitDashboard({ from = null, to = null } = {}) {
    const { purchases, expenses, wastage, manualSales, bills, vegProducts } = await getRawDatasets();

    const inRange = (dStr) => {
        if (!dStr) return true;
        const d = String(dStr).slice(0, 10);
        if (from && d < from) return false;
        if (to && d > to) return false;
        return true;
    };

    // Build weighted-average purchase cost per kg across all recorded purchases
    const costAcc = {};
    for (const p of purchases) {
        const key = String(p.product_name || "").toLowerCase().trim();
        if (!key) continue;
        if (!costAcc[key]) costAcc[key] = { qty: 0, cost: 0 };
        costAcc[key].qty += Number(p.quantity_kg || 0);
        costAcc[key].cost += Number(p.total_cost || 0);
    }
    const avgCostByVeg = {};
    for (const [k, v] of Object.entries(costAcc)) {
        avgCostByVeg[k] = v.qty > 0 ? (v.cost / v.qty) : 0;
    }

    const productMetaByKey = {};
    for (const vp of vegProducts) {
        const k = String(vp.name_en || "").toLowerCase().trim();
        if (!k) continue;
        productMetaByKey[k] = vp;
        if (!avgCostByVeg[k] && Number(vp.purchase_price || 0) > 0) {
            avgCostByVeg[k] = Number(vp.purchase_price);
        }
    }

    // Collect normalized sales line items (from Veg POS bills + manual sales)
    const saleLines = [];
    let billCountInRange = 0;
    for (const b of bills) {
        if (b.is_cancelled || b.is_deleted || String(b.status || "").toLowerCase() === "cancelled") continue;
        const dStr = String(b.bill_date || b.created_at || new Date().toISOString()).slice(0, 10);
        if (!inRange(dStr)) continue;
        billCountInRange += 1;
        const items = Array.isArray(b.items) ? b.items : [];
        for (const it of items) {
            const qtyKg = Number(it.normalized_weight_kg ?? it.quantity_kg ?? it.weight_kg ?? it.qty ?? 0);
            const lineTotal = Number(it.item_total ?? it.total_amount ?? it.total ?? (qtyKg * Number(it.price_per_unit ?? it.price_per_kg ?? it.price ?? 0)));
            const preservedCogs = (it.purchase_cost_total !== undefined && it.purchase_cost_total !== null && Number(it.purchase_cost_total) > 0)
                ? Number(it.purchase_cost_total)
                : null;
            saleLines.push({
                name: it.name_en || it.product_name || it.name || "Vegetable",
                qtyKg,
                revenue: lineTotal,
                preservedCogs,
                date: dStr
            });
        }
    }
    for (const s of manualSales) {
        const dStr = String(s.sale_date || s.created_at || new Date().toISOString()).slice(0, 10);
        if (!inRange(dStr)) continue;
        billCountInRange += 1;
        saleLines.push({
            name: s.product_name,
            qtyKg: Number(s.quantity_kg || 0),
            revenue: Number(s.total_sales || 0),
            preservedCogs: null,
            date: dStr
        });
    }

    const filteredPurchases = purchases.filter(p => inRange(p.purchase_date || p.created_at));
    const filteredExpenses = expenses.filter(e => inRange(e.expense_date || e.created_at));
    const filteredWastage = wastage.filter(w => inRange(w.wastage_date || w.created_at));

    const totalPurchases = filteredPurchases.reduce((s, p) => s + Number(p.total_cost || 0), 0);
    const totalExpenses = filteredExpenses.reduce((s, e) => s + Number(e.amount || 0), 0);
    const totalWastage = filteredWastage.reduce((s, w) => s + Number(w.estimated_cost || 0), 0);

    let totalSales = 0;
    let totalCogs = 0;
    const byVegMap = {};
    const dailyMap = {};
    const monthlyMap = {};

    const ensureDay = (d) => {
        if (!dailyMap[d]) dailyMap[d] = { date: d, sales: 0, cogs: 0, expenses: 0, wastage: 0, gross_profit: 0, net_profit: 0 };
        return dailyMap[d];
    };
    const ensureMonth = (m) => {
        if (!monthlyMap[m]) monthlyMap[m] = { month: m, sales: 0, cogs: 0, expenses: 0, wastage: 0, gross_profit: 0, net_profit: 0 };
        return monthlyMap[m];
    };

    const wastageQtyByVeg = {};
    for (const w of filteredWastage) {
        const k = String(w.product_name || "").toLowerCase().trim();
        if (k) wastageQtyByVeg[k] = (wastageQtyByVeg[k] || 0) + Number(w.quantity_kg || 0);
    }

    for (const line of saleLines) {
        const key = String(line.name || "Vegetable").toLowerCase().trim();
        const avgCost = avgCostByVeg[key] || 0;
        const lineCogs = line.preservedCogs !== null ? line.preservedCogs : Number((line.qtyKg * avgCost).toFixed(2));
        totalSales += line.revenue;
        totalCogs += lineCogs;

        if (!byVegMap[key]) {
            const meta = productMetaByKey[key] || {};
            byVegMap[key] = {
                name: line.name,
                qty_sold_kg: 0,
                sales: 0,
                cogs: 0,
                gross_profit: 0,
                avg_cost_per_kg: Number(avgCost.toFixed(2)),
                margin_pct: 0,
                sale_count: 0,
                current_stock: Number(meta.stock_qty || 0),
                unit: meta.unit || "kg",
                wastage_qty: Number((wastageQtyByVeg[key] || 0).toFixed(3))
            };
        }
        byVegMap[key].qty_sold_kg += line.qtyKg;
        byVegMap[key].sales += line.revenue;
        byVegMap[key].cogs += lineCogs;
        byVegMap[key].sale_count += 1;
        byVegMap[key].gross_profit = Number((byVegMap[key].sales - byVegMap[key].cogs).toFixed(2));
        byVegMap[key].margin_pct = byVegMap[key].sales > 0 ? Number(((byVegMap[key].gross_profit / byVegMap[key].sales) * 100).toFixed(1)) : 0;

        const dObj = ensureDay(line.date);
        dObj.sales += line.revenue;
        dObj.cogs += lineCogs;
        const mObj = ensureMonth(line.date.slice(0, 7));
        mObj.sales += line.revenue;
        mObj.cogs += lineCogs;
    }

    for (const e of filteredExpenses) {
        const dStr = String(e.expense_date || e.created_at || new Date().toISOString()).slice(0, 10);
        const amt = Number(e.amount || 0);
        ensureDay(dStr).expenses += amt;
        ensureMonth(dStr.slice(0, 7)).expenses += amt;
    }
    for (const w of filteredWastage) {
        const dStr = String(w.wastage_date || w.created_at || new Date().toISOString()).slice(0, 10);
        const amt = Number(w.estimated_cost || 0);
        ensureDay(dStr).wastage += amt;
        ensureMonth(dStr.slice(0, 7)).wastage += amt;
    }

    for (const dObj of Object.values(dailyMap)) {
        dObj.gross_profit = Number((dObj.sales - dObj.cogs).toFixed(2));
        dObj.net_profit = Number((dObj.gross_profit - dObj.expenses - dObj.wastage).toFixed(2));
    }
    for (const mObj of Object.values(monthlyMap)) {
        mObj.gross_profit = Number((mObj.sales - mObj.cogs).toFixed(2));
        mObj.net_profit = Number((mObj.gross_profit - mObj.expenses - mObj.wastage).toFixed(2));
    }

    const grossProfit = Number((totalSales - totalCogs).toFixed(2));
    const netProfit = Number((grossProfit - totalExpenses - totalWastage).toFixed(2));
    const profitMarginPct = totalSales > 0 ? Number(((netProfit / totalSales) * 100).toFixed(2)) : 0;

    const todayKey = new Date().toISOString().slice(0, 10);
    const monthKey = todayKey.slice(0, 7);
    const todayProfit = dailyMap[todayKey]?.net_profit || 0;
    const monthlyProfit = monthlyMap[monthKey]?.net_profit || 0;

    // Expense breakdown by category
    const expBreak = {};
    for (const e of filteredExpenses) {
        const cat = String(e.category || "misc").toLowerCase();
        expBreak[cat] = (expBreak[cat] || 0) + Number(e.amount || 0);
    }
    if (totalWastage > 0) expBreak.wastage = (expBreak.wastage || 0) + totalWastage;

    // Inventory value & low-stock alerts
    let inventoryValue = 0;
    const lowStockItems = [];
    for (const vp of vegProducts) {
        const qty = Number(vp.stock_qty || 0);
        const minAlert = Number(vp.min_stock_alert || 5);
        const unitCost = avgCostByVeg[String(vp.name_en || "").toLowerCase().trim()] || Number(vp.price_per_kg || 0) * 0.7;
        inventoryValue += qty * unitCost;
        if (vp.is_active !== false && qty <= minAlert) {
            lowStockItems.push({ id: vp.id, name: vp.name_en, stock_qty: qty, min_stock_alert: minAlert, unit: vp.unit || "kg" });
        }
    }

    const byVegetable = Object.values(byVegMap).sort((a, b) => b.gross_profit - a.gross_profit);
    const bestSelling = [...byVegetable].sort((a, b) => b.qty_sold_kg - a.qty_sold_kg).slice(0, 10);

    return {
        summary: {
            totalSales: Number(totalSales.toFixed(2)),
            totalPurchases: Number(totalPurchases.toFixed(2)),
            cogs: Number(totalCogs.toFixed(2)),
            grossProfit,
            totalExpenses: Number(totalExpenses.toFixed(2)),
            totalWastage: Number(totalWastage.toFixed(2)),
            netProfit,
            profitMarginPct,
            inventoryValue: Number(inventoryValue.toFixed(2)),
            todayProfit,
            monthlyProfit,
            transactionCount: billCountInRange,
            avgBillValue: billCountInRange > 0 ? Number((totalSales / billCountInRange).toFixed(2)) : 0
        },
        dailySeries: Object.values(dailyMap).sort((a, b) => a.date.localeCompare(b.date)),
        monthlySeries: Object.values(monthlyMap).sort((a, b) => a.month.localeCompare(b.month)),
        byVegetable,
        bestSelling,
        expenseBreakdown: expBreak,
        lowStockItems,
        recentPurchases: filteredPurchases.slice(0, 50),
        recentExpenses: filteredExpenses.slice(0, 50),
        recentWastage: filteredWastage.slice(0, 50),
        recentSales: manualSales.filter(s => inRange(s.sale_date || s.created_at)).slice(0, 50)
    };
}

function buildCsvExport(dashboard, type = "summary") {
    const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    if (type === "purchases") {
        const rows = [["ID", "Date", "Vegetable", "Supplier", "Quantity (kg)", "Price/kg", "Total Cost", "Notes"]];
        for (const p of dashboard.recentPurchases) {
            rows.push([p.id, String(p.purchase_date || "").slice(0, 10), p.product_name, p.supplier_name, p.quantity_kg, p.purchase_price_per_kg, p.total_cost, p.notes]);
        }
        return "\uFEFF" + rows.map(r => r.map(esc).join(",")).join("\n");
    }
    if (type === "expenses") {
        const rows = [["ID", "Date", "Category", "Description", "Amount"]];
        for (const e of dashboard.recentExpenses) {
            rows.push([e.id, String(e.expense_date || "").slice(0, 10), e.category, e.description, e.amount]);
        }
        return "\uFEFF" + rows.map(r => r.map(esc).join(",")).join("\n");
    }
    if (type === "vegetables") {
        const rows = [["Vegetable", "Qty Sold (kg)", "Total Sales", "COGS", "Gross Profit", "Avg Cost/kg", "Margin %"]];
        for (const v of dashboard.byVegetable) {
            rows.push([v.name, v.qty_sold_kg, v.sales.toFixed(2), v.cogs.toFixed(2), v.gross_profit.toFixed(2), v.avg_cost_per_kg, v.margin_pct]);
        }
        return "\uFEFF" + rows.map(r => r.map(esc).join(",")).join("\n");
    }
    const s = dashboard.summary;
    const rows = [
        ["Metric", "Amount (INR)"],
        ["Total Sales", s.totalSales],
        ["Cost of Goods Sold (COGS)", s.cogs],
        ["Gross Profit", s.grossProfit],
        ["Operating Expenses", s.totalExpenses],
        ["Total Wastage", s.totalWastage],
        ["Net Profit", s.netProfit],
        ["Profit Margin (%)", s.profitMarginPct],
        ["Total Purchases", s.totalPurchases],
        ["Inventory Value", s.inventoryValue],
        ["Today's Profit", s.todayProfit],
        ["Monthly Profit", s.monthlyProfit]
    ];
    return "\uFEFF" + rows.map(r => r.map(esc).join(",")).join("\n");
}

module.exports = {
    ensureProfitTables,
    listSuppliers,
    createSupplier,
    recordPurchase,
    recordManualSale,
    recordExpense,
    deleteExpense,
    recordWastage,
    getProfitDashboard,
    buildCsvExport
};

