const express = require("express");
const fs = require("fs");
const path = require("path");
const { pool } = require("../config/database");
const { KC_STARTER_PRODUCTS } = require("../config/kcStarterCatalog");
const {
    DAILY_SERVICE,
    MEAT_SERVICE,
    normalizeServiceType,
    classifyProductService,
    SQL_PRODUCT_SERVICE_CASE
} = require("../utils/serviceIsolation");
const { authenticateToken, adminOnly } = require("../middleware/auth");
const { requirePermission } = require("../middleware/rbac");
const { uploadProductImage } = require("../middleware/uploadMiddleware");

const router = express.Router();

function saveBase64Image(image) {
    if (!image || typeof image !== "string") return image;
    if (image.startsWith("data:image/")) {
        try {
            const matches = image.match(/^data:image\/([a-zA-Z0-9\+\-\.]+);base64,(.+)$/);
            if (matches) {
                const ext = matches[1].includes("jpeg") ? "jpg" : (matches[1].includes("png") ? "png" : (matches[1].includes("webp") ? "webp" : "jpg"));
                const buffer = Buffer.from(matches[2], "base64");
                const uploadsDir = path.resolve(__dirname, "..", "public", "uploads", "products");
                if (!fs.existsSync(uploadsDir)) {
                    fs.mkdirSync(uploadsDir, { recursive: true });
                }
                const fileName = `prod_${Date.now()}_${Math.floor(Math.random() * 1000)}.${ext}`;
                const filePath = path.join(uploadsDir, fileName);
                fs.writeFileSync(filePath, buffer);
                return `/uploads/products/${fileName}`;
            }
        } catch (err) {
            console.error("Error saving uploaded image:", err);
        }
    }
    return image;
}

let IN_MEMORY_VARIANTS = {};

function generateDefaultVariants(product) {
    const nameLower = (product.name || "").toLowerCase();
    const basePrice = Number(product.price) || 44;

    if (nameLower.includes("milk")) {
        return [
            { id: 501, product_id: product.id, name: "500 ml", weight_value: "500", unit: "ml", price: 44, compare_price: 50, stock: 150, is_default: product.weight === "500 ml", is_active: true },
            { id: 502, product_id: product.id, name: "1 Litre", weight_value: "1", unit: "litre", price: 82, compare_price: 90, stock: 150, is_default: product.weight === "1 Litre", is_active: true }
        ];
    }
    if (nameLower.includes("ghee")) {
        return [
            { id: 601, product_id: product.id, name: "1 Litre", weight_value: "1", unit: "litre", price: 1200, compare_price: 1350, stock: 50, is_default: true, is_active: true }
        ];
    }

    const currentWeight = product.weight || "1 Unit";
    return [
        { id: product.id * 100 + 1, product_id: product.id, name: currentWeight, weight_value: currentWeight, unit: "unit", price: basePrice, compare_price: product.compare_price, stock: product.stock || 50, is_default: true, is_active: true }
    ];
}

async function attachVariantsToProducts(products) {
    for (const p of products) {
        try {
            const res = await pool.query(
                "SELECT * FROM product_variants WHERE product_id = $1 AND is_active = true ORDER BY price ASC",
                [p.id]
            );
            if (res.rows.length > 0) {
                p.variants = res.rows;
            } else if (IN_MEMORY_VARIANTS[p.id] && IN_MEMORY_VARIANTS[p.id].length > 0) {
                p.variants = IN_MEMORY_VARIANTS[p.id].filter(v => v.is_active);
            } else {
                p.variants = generateDefaultVariants(p);
            }
        } catch {
            p.variants = IN_MEMORY_VARIANTS[p.id] || generateDefaultVariants(p);
        }
    }
    return products;
}

const PRODUCTS_JSON_PATH = path.resolve(__dirname, "..", "data", "products.json");
const CATEGORIES_JSON_PATH = path.resolve(__dirname, "..", "data", "categories.json");
const PRODUCT_CONTENT_PATH = path.resolve(__dirname, "..", "data", "product_content.json");

async function getInactiveCategorySet() {
    const inactive = new Set();
    const addInactive = (c) => {
        if (c.name) inactive.add(String(c.name).toLowerCase().trim());
        if (c.display_name) inactive.add(String(c.display_name).toLowerCase().trim());
        if (c.slug) inactive.add(String(c.slug).toLowerCase().trim());
        if (c.category_key) inactive.add(String(c.category_key).toLowerCase().trim());
        if (c.id !== undefined && c.id !== null) inactive.add(String(c.id));
    };
    try {
        const res = await pool.query("SELECT id, name, display_name, slug, category_key, is_active FROM categories");
        if (res.rows && res.rows.length > 0) {
            for (const c of res.rows) {
                if (c.is_active === false) addInactive(c);
            }
            return inactive;
        }
    } catch (_) {}
    try {
        if (fs.existsSync(CATEGORIES_JSON_PATH)) {
            const cats = JSON.parse(fs.readFileSync(CATEGORIES_JSON_PATH, "utf-8"));
            if (Array.isArray(cats)) {
                for (const c of cats) {
                    if (c.is_active === false) addInactive(c);
                }
            }
        }
    } catch (_) {}
    return inactive;
}

function loadLocalProducts() {
    try {
        if (fs.existsSync(PRODUCTS_JSON_PATH)) {
            const raw = fs.readFileSync(PRODUCTS_JSON_PATH, "utf-8");
            return JSON.parse(raw);
        }
    } catch (e) {
        console.error("Error reading local products:", e.message);
    }
    return [];
}

function saveLocalProducts(products) {
    try {
        const dir = path.dirname(PRODUCTS_JSON_PATH);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(PRODUCTS_JSON_PATH, JSON.stringify(products, null, 2), "utf-8");
    } catch (e) {
        console.error("Error writing local products:", e.message);
    }
}

function loadProductContent() {
    try {
        if (fs.existsSync(PRODUCT_CONTENT_PATH)) {
            return JSON.parse(fs.readFileSync(PRODUCT_CONTENT_PATH, "utf-8"));
        }
    } catch (e) {
        console.error("Error reading product content:", e.message);
    }
    return {};
}

function saveProductContent(contentMap) {
    try {
        const dir = path.dirname(PRODUCT_CONTENT_PATH);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(PRODUCT_CONTENT_PATH, JSON.stringify(contentMap, null, 2), "utf-8");
    } catch (e) {
        console.error("Error writing product content:", e.message);
    }
}

function attachContentToProducts(products) {
    const allContent = loadProductContent();
    for (const p of products) {
        const c = allContent[p.id.toString()] || allContent[p.id] || null;

        // Parse JSON fields if they come from DB as strings
        const parseJsonField = (val, fallback = []) => {
            if (!val) return fallback;
            if (Array.isArray(val) || (typeof val === 'object' && val !== null)) return val;
            try { return JSON.parse(val); } catch { return fallback; }
        };

        p.short_description = p.short_description || (c && c.short_description) || "";
        p.feature_badges = parseJsonField(p.feature_badges, (c && c.feature_badges) || []);
        p.highlights = parseJsonField(p.highlights, (c && c.highlights) || []);
        p.ingredients = parseJsonField(p.ingredients, (c && c.ingredients) || []);
        p.nutritional_info = parseJsonField(p.nutritional_info, (c && c.nutritional_info) || null);
        p.storage_instructions = p.storage_instructions || (c && c.storage_instructions) || "";
        p.usage_instructions = p.usage_instructions || (c && c.usage_instructions) || "";
        p.refund_policy = parseJsonField(p.refund_policy, (c && c.refund_policy) || null);
        p.shelf_life = p.shelf_life || (c && c.shelf_life) || "";
        p.certification = p.certification || (c && c.certification) || "";
        p.seo_title = p.seo_title || (c && c.seo_title) || "";
        p.seo_description = p.seo_description || (c && c.seo_description) || "";

        p.content = {
            product_id: p.id,
            short_description: p.short_description,
            feature_badges: p.feature_badges,
            highlights: p.highlights,
            ingredients: p.ingredients,
            nutritional_info: p.nutritional_info,
            storage_instructions: p.storage_instructions,
            usage_instructions: p.usage_instructions,
            refund_policy: p.refund_policy,
            shelf_life: p.shelf_life,
            certification: p.certification,
            seo_title: p.seo_title,
            seo_description: p.seo_description
        };
    }
    return products;
}

/* GET ALL PRODUCTS WITH DYNAMIC VARIANTS & RICH CONTENT */
router.get("/", async (req, res) => {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
    res.setHeader("Surrogate-Control", "no-store");
    try {
        const isAdminEndpoint = String(req.originalUrl || "").includes("/admin/");
        const includeInactive = isAdminEndpoint || req.query.include_inactive === "true";
        let list = [];
        let dbSucceeded = false;
        try {
            const whereClause = includeInactive ? "WHERE COALESCE(p.status, 'active') <> 'deleted' AND p.deleted_at IS NULL" : "WHERE p.status='active' AND p.deleted_at IS NULL";
            const result = await pool.query(`
                SELECT p.*,
                       ${SQL_PRODUCT_SERVICE_CASE} AS service_type,
                       COALESCE(NULLIF(p.category, ''), c.name) AS category,
                       c.name AS category_name,
                       c.display_name AS category_display_name,
                       c.slug AS category_slug,
                       c.category_key AS category_key,
                       c.service_type AS category_service_type
                FROM products p
                LEFT JOIN categories c ON p.category_id = c.id
                ${whereClause}
                ORDER BY p.id DESC
            `);
            list = (result.rows || []).map(p => ({ ...p, service_type: classifyProductService(p) }));
            dbSucceeded = true;
        } catch (_) { }

        if (!dbSucceeded) {
            const rawLocal = [...loadLocalProducts()];
            const hasLocalMeat = rawLocal.some(p =>
                p.status === "active" && p.is_active !== false && classifyProductService(p) === MEAT_SERVICE
            );
            if (!hasLocalMeat) rawLocal.push(...KC_STARTER_PRODUCTS);
            const allLocal = rawLocal.map(p => ({ ...p, service_type: classifyProductService(p) }));
            list = includeInactive
                ? allLocal.filter(p => p.status !== "deleted")
                : allLocal.filter(p => p.status === "active" && p.is_active !== false);
        }

        if (!includeInactive) {
            const inactiveSet = await getInactiveCategorySet();
            if (inactiveSet.size > 0) {
                list = list.filter(p => {
                    const catName = String(p.category || p.category_name || "").toLowerCase().trim();
                    const catId = p.category_id !== undefined && p.category_id !== null ? String(p.category_id) : "";
                    return !inactiveSet.has(catName) && (!catId || !inactiveSet.has(catId));
                });
            }
        }

        // Strict backend service isolation: public requests default to daily_essentials (Thulirva)
        // Only admin endpoints or explicit service_type=all return both services.
        const rawSvcParam = req.query.service_type !== undefined ? req.query.service_type : req.query.serviceType;
        const targetSvc = isAdminEndpoint
            ? normalizeServiceType(rawSvcParam, "all", true)
            : normalizeServiceType(rawSvcParam, DAILY_SERVICE, true);
        if (targetSvc !== "all") {
            list = list.filter(p => classifyProductService(p) === targetSvc);
        }

        const searchQuery = String(req.query.q || req.query.search || "").toLowerCase().trim();
        if (searchQuery) {
            list = list.filter(p =>
                String(p.name || "").toLowerCase().includes(searchQuery) ||
                String(p.category || p.category_name || "").toLowerCase().includes(searchQuery) ||
                String(p.short_description || p.description || "").toLowerCase().includes(searchQuery) ||
                String(p.sku || "").toLowerCase().includes(searchQuery)
            );
        }

        if (req.query.category_id) {
            const targetCatId = String(req.query.category_id).trim();
            list = list.filter(p => String(p.category_id || "") === targetCatId);
        }

        if (req.query.category && String(req.query.category).toLowerCase() !== "all") {
            const targetCat = String(req.query.category).toLowerCase().trim();
            list = list.filter(p => {
                const candidates = [
                    p.category,
                    p.category_name,
                    p.category_display_name,
                    p.category_slug,
                    p.category_key,
                    p.category_id !== undefined && p.category_id !== null ? String(p.category_id) : ""
                ];
                return candidates.some(v => v && String(v).toLowerCase().trim() === targetCat);
            });
        }

        const productsWithVariants = await attachVariantsToProducts(list);
        const enriched = attachContentToProducts(productsWithVariants).map(withVersionedProductImages);
        return res.json({ success: true, products: enriched });
    } catch (err) {
        const rawFallback = [...loadLocalProducts(), ...KC_STARTER_PRODUCTS]
            .filter(p => p.status === "active" && p.is_active !== false)
            .map(p => ({ ...p, service_type: classifyProductService(p) }));
        const targetSvc = normalizeServiceType(req.query.service_type || req.query.serviceType, DAILY_SERVICE, true);
        const scoped = targetSvc === "all" ? rawFallback : rawFallback.filter(p => p.service_type === targetSvc);
        const enriched = attachContentToProducts(scoped).map(withVersionedProductImages);
        return res.json({ success: true, products: enriched });
    }
});

function stripImgVersion(url) {
    if (!url || typeof url !== "string") return "";
    if (url.startsWith("data:")) return url;
    return url.split("?")[0].trim();
}

function appendImgVersion(url, ver) {
    if (!url || typeof url !== "string") return url;
    const trimmed = url.trim();
    if (!trimmed || trimmed.startsWith("data:")) return trimmed;
    const clean = trimmed.split("?")[0];
    return `${clean}?v=${encodeURIComponent(String(ver))}`;
}

function withVersionedProductImages(p) {
    if (!p || typeof p !== "object") return p;
    const rawVer = p.version || (p.updated_at ? Date.parse(p.updated_at) : 1) || 1;
    const ver = Number.isFinite(Number(rawVer)) && Number(rawVer) > 0 ? String(rawVer) : String(Date.now());
    const versionedImg = p.image ? appendImgVersion(p.image, ver) : p.image;
    const versionedImgs = Array.isArray(p.images)
        ? p.images.map((item) => {
            if (item && typeof item === "object" && item.url) {
                return { ...item, url: appendImgVersion(item.url, ver), raw_url: stripImgVersion(item.url) };
            }
            if (typeof item === "string" && item.trim()) {
                return appendImgVersion(item, ver);
            }
            return item;
        })
        : p.images;
    const manualOos = Boolean(p.manual_out_of_stock);
    const numStock = p.stock !== undefined && p.stock !== null ? Number(p.stock) : 0;
    const isActive = (p.status === undefined || p.status === null || String(p.status).toLowerCase() === "active") && p.is_active !== false;
    const inStock = isActive && !manualOos && numStock > 0;
    return {
        ...p,
        image: versionedImg,
        images: versionedImgs,
        image_version: ver,
        manual_out_of_stock: manualOos,
        in_stock: inStock,
        out_of_stock: !inStock
    };
}

/* GET SINGLE PRODUCT WITH VARIANTS & RICH CONTENT */
router.get("/:id", async (req, res) => {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
    res.setHeader("Surrogate-Control", "no-store");
    const id = parseInt(req.params.id);
    if (isNaN(id)) {
        return res.status(400).json({ success: false, message: "Invalid product ID" });
    }
    try {
        let product = null;
        try {
            const result = await pool.query(`
                SELECT p.*,
                       ${SQL_PRODUCT_SERVICE_CASE} AS service_type,
                       COALESCE(NULLIF(p.category, ''), c.name) AS category,
                       c.name AS category_name,
                       c.service_type AS category_service_type
                FROM products p
                LEFT JOIN categories c ON p.category_id = c.id
                WHERE p.id = $1
            `, [id]);
            if (result.rows.length > 0) {
                product = { ...result.rows[0], service_type: classifyProductService(result.rows[0]) };
            }
        } catch (_) { }

        if (!product) {
            const all = [...loadLocalProducts(), ...KC_STARTER_PRODUCTS];
            const found = all.find(p => Number(p.id) === id);
            if (found) product = { ...found, service_type: classifyProductService(found) };
        }

        if (!product) {
            return res.status(404).json({ success: false, message: "Product not found" });
        }

        if (req.query.service_type && String(req.query.service_type).toLowerCase() !== "all") {
            const expectedSvc = normalizeServiceType(req.query.service_type, DAILY_SERVICE, false);
            if (classifyProductService(product) !== expectedSvc) {
                return res.status(404).json({ success: false, message: "Product not found in this service", actual_service_type: classifyProductService(product) });
            }
        }

        if (req.query.include_inactive !== "true") {
            const inactiveSet = await getInactiveCategorySet();
            const catName = String(product.category || product.category_name || "").toLowerCase().trim();
            const catId = product.category_id !== undefined && product.category_id !== null ? String(product.category_id) : "";
            if (product.status !== "active" || product.is_active === false || inactiveSet.has(catName) || (catId && inactiveSet.has(catId))) {
                return res.status(404).json({ success: false, message: "Product not available" });
            }
        }
        const withVariants = await attachVariantsToProducts([product]);
        const enriched = attachContentToProducts(withVariants).map(withVersionedProductImages);
        res.json({ success: true, product: enriched[0] });
    } catch (err) {
        const all = loadLocalProducts();
        const p = all.find(x => x.id === id);
        if (p) {
            const enriched = attachContentToProducts([p]).map(withVersionedProductImages);
            return res.json({ success: true, product: enriched[0] });
        }
        res.status(500).json({ success: false, message: "Failed to fetch product" });
    }
});

/* ADMIN GET ALL PRODUCTS */
router.get("/admin/all", authenticateToken, adminOnly, async (req, res) => {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
    res.setHeader("Surrogate-Control", "no-store");
    try {
        let list = [];
        try {
            const result = await pool.query(`
                SELECT p.*,
                       ${SQL_PRODUCT_SERVICE_CASE} AS service_type,
                       c.name AS category_name,
                       c.service_type AS category_service_type
                FROM products p
                LEFT JOIN categories c ON p.category_id = c.id
                ORDER BY p.id DESC
            `);
            list = (result.rows || []).map(p => ({ ...p, service_type: classifyProductService(p) }));
        } catch (_) { }

        if (!list.length) {
            list = [...loadLocalProducts(), ...KC_STARTER_PRODUCTS].map(p => ({ ...p, service_type: classifyProductService(p) }));
        }

        if (req.query.service_type && String(req.query.service_type).toLowerCase() !== "all") {
            const expectedSvc = normalizeServiceType(req.query.service_type, "all", true);
            if (expectedSvc !== "all") list = list.filter(p => p.service_type === expectedSvc);
        }

        const withVariants = await attachVariantsToProducts(list);
        const enriched = attachContentToProducts(withVariants);
        res.json({ success: true, products: enriched });
    } catch (err) {
        const fallback = loadLocalProducts();
        const enriched = attachContentToProducts(fallback);
        res.json({ success: true, products: enriched });
    }
});

/* ============================================================
   PRODUCT IMAGE UPLOAD (ADMIN)
============================================================ */
router.post(["/upload", "/upload-image"], authenticateToken, adminOnly, uploadProductImage, (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({
                success: false,
                message: "No image file provided. Please choose a JPG, PNG, or WEBP file (Max 5MB)."
            });
        }
        const relativeUrl = `/uploads/products/${req.file.filename}`;
        return res.json({
            success: true,
            message: "Product image uploaded successfully",
            image_url: relativeUrl,
            url: relativeUrl,
            filename: req.file.filename,
            size: req.file.size,
            mimetype: req.file.mimetype
        });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

/* ============================================================
   PRODUCT CONTENT & PRODUCT-SPECIFIC REFUND POLICIES (MODULE 5)
============================================================ */

/* GET PRODUCT CONTENT */
router.get("/:id/content", (req, res) => {
    const id = parseInt(req.params.id);
    const allContent = loadProductContent();
    const content = allContent[id.toString()] || allContent[id];
    if (!content) {
        return res.status(404).json({ success: false, message: "Product content not found" });
    }
    return res.json({ success: true, content });
});

/* UPDATE PRODUCT CONTENT (Admin) */
router.put("/:id/content", authenticateToken, adminOnly, (req, res) => {
    try {
        const id = parseInt(req.params.id);
        const allContent = loadProductContent();
        const existing = allContent[id.toString()] || { product_id: id };
        const updated = {
            ...existing,
            ...req.body,
            product_id: id
        };
        allContent[id.toString()] = updated;
        saveProductContent(allContent);
        return res.json({ success: true, content: updated, message: "Product content updated successfully" });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

/* ============================================================
   PRODUCT VARIANTS CRUD (ADMIN)
============================================================ */
router.get("/:id/variants", async (req, res) => {
    const productId = parseInt(req.params.id);
    try {
        const result = await pool.query(
            "SELECT * FROM product_variants WHERE product_id = $1 ORDER BY price ASC",
            [productId]
        );
        if (result.rows.length > 0) {
            return res.json({ success: true, variants: result.rows });
        }
    } catch { }

    const local = loadLocalProducts();
    const prod = local.find(p => p.id === productId);
    const variants = IN_MEMORY_VARIANTS[productId] || (prod ? generateDefaultVariants(prod) : []);
    res.json({ success: true, variants });
});

const {
    PROTECTED_PRODUCT_PRICE_FIELDS,
    isPriceAdmin,
    detectProtectedChanges,
    recordPriceAudit,
    getProductPriceHistory,
    validatePriceBounds
} = require("../utils/priceProtection");

router.post("/:id/variants", authenticateToken, requirePermission("products", "edit"), async (req, res) => {
    const productId = parseInt(req.params.id);
    const { name, weight_value, unit, price, compare_price, stock, is_default, is_active } = req.body;
    if (!isPriceAdmin(req.user) && (price !== undefined || compare_price !== undefined)) {
        await recordPriceAudit({
            productId, fieldChanged: "variant_price", newValue: price ?? compare_price,
            user: req.user, reason: "Blocked non-admin variant creation with price", status: "blocked_unauthorized", req
        });
        return res.status(403).json({ success: false, error: "PRICE_PROTECTED", message: "Only Admin and Super Admin can set or modify pricing." });
    }

    if (!name || price === undefined) {
        return res.status(400).json({ success: false, message: "Variant name and price are required" });
    }

    try {
        const result = await pool.query(`
            INSERT INTO product_variants (product_id, name, weight_value, unit, price, compare_price, stock, is_default, is_active)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
            RETURNING *
        `, [productId, name, weight_value || name, unit || 'g', Number(price), compare_price ? Number(compare_price) : null, stock ? Number(stock) : 50, Boolean(is_default), is_active !== false]);
        return res.json({ success: true, variant: result.rows[0] });
    } catch {
        const newId = Date.now();
        const newVariant = {
            id: newId,
            product_id: productId,
            name,
            weight_value: weight_value || name,
            unit: unit || 'g',
            price: Number(price),
            compare_price: compare_price ? Number(compare_price) : null,
            stock: stock ? Number(stock) : 50,
            is_default: Boolean(is_default),
            is_active: is_active !== false
        };
        if (!IN_MEMORY_VARIANTS[productId]) IN_MEMORY_VARIANTS[productId] = [];
        IN_MEMORY_VARIANTS[productId].push(newVariant);
        return res.json({ success: true, variant: newVariant });
    }
});

router.put("/variants/:variantId", authenticateToken, requirePermission("products", "edit"), async (req, res) => {
    const variantId = parseInt(req.params.variantId);
    const { name, weight_value, unit, price, compare_price, stock, is_default, is_active } = req.body;
    let existingVariant = null;
    try {
        const ev = await pool.query("SELECT * FROM product_variants WHERE id = $1 LIMIT 1", [variantId]);
        existingVariant = ev.rows[0] || null;
    } catch (_) {}
    const vChanges = detectProtectedChanges(existingVariant, req.body, ["price", "compare_price", "mrp", "tax_rate"]);
    if (!isPriceAdmin(req.user) && vChanges.length > 0) {
        for (const ch of vChanges) {
            await recordPriceAudit({
                productId: existingVariant?.product_id || null, variantId,
                fieldChanged: `variant.${ch.field}`, previousValue: ch.previousValue, newValue: ch.newValue,
                user: req.user, reason: req.body?.price_change_reason || "Blocked unauthorized variant price edit", status: "blocked_unauthorized", req
            });
        }
        return res.status(403).json({ success: false, error: "PRICE_PROTECTED", message: "Only Admin and Super Admin can modify variant prices or MRP." });
    }
    const vBoundErr = validatePriceBounds({ price, compare_price });
    if (vBoundErr) return res.status(400).json({ success: false, message: vBoundErr });

    try {
        const result = await pool.query(`
            UPDATE product_variants SET
                name = COALESCE($1, name),
                weight_value = COALESCE($2, weight_value),
                unit = COALESCE($3, unit),
                price = COALESCE($4, price),
                compare_price = COALESCE($5, compare_price),
                stock = COALESCE($6, stock),
                is_default = COALESCE($7, is_default),
                is_active = COALESCE($8, is_active),
                updated_at = CURRENT_TIMESTAMP
            WHERE id = $9
            RETURNING *
        `, [name, weight_value, unit, price !== undefined ? Number(price) : null, compare_price !== undefined ? Number(compare_price) : null, stock !== undefined ? Number(stock) : null, is_default, is_active, variantId]);
        if (result.rows.length) return res.json({ success: true, variant: result.rows[0] });
    } catch { }

    for (const pid in IN_MEMORY_VARIANTS) {
        const idx = IN_MEMORY_VARIANTS[pid].findIndex(v => v.id === variantId);
        if (idx !== -1) {
            IN_MEMORY_VARIANTS[pid][idx] = { ...IN_MEMORY_VARIANTS[pid][idx], ...req.body };
            return res.json({ success: true, variant: IN_MEMORY_VARIANTS[pid][idx] });
        }
    }

    res.json({ success: true, message: "Variant updated" });
});

router.delete("/variants/:variantId", authenticateToken, adminOnly, async (req, res) => {
    const variantId = parseInt(req.params.variantId);
    try {
        await pool.query("DELETE FROM product_variants WHERE id = $1", [variantId]);
    } catch { }

    for (const pid in IN_MEMORY_VARIANTS) {
        IN_MEMORY_VARIANTS[pid] = IN_MEMORY_VARIANTS[pid].filter(v => v.id !== variantId);
    }

    res.json({ success: true, message: "Variant deleted" });
});

/* VALIDATE CATEGORY HELPER */
async function resolveAndValidateCategory(category_id, category_name) {
    if (category_id !== undefined && category_id !== null && category_id !== "") {
        const cid = parseInt(category_id, 10);
        if (isNaN(cid) || cid <= 0) {
            return { valid: false, error: "Invalid category_id provided." };
        }
        try {
            const dbCat = await pool.query("SELECT id, name FROM categories WHERE id = $1", [cid]);
            if (dbCat.rows.length > 0) {
                return { valid: true, category_id: dbCat.rows[0].id, category_name: dbCat.rows[0].name };
            }
            return { valid: false, error: "Selected category no longer exists. Please choose a valid category." };
        } catch (_) {
            // DB offline fallback
            const catFile = path.resolve(__dirname, "..", "data", "categories.json");
            if (fs.existsSync(catFile)) {
                const cats = JSON.parse(fs.readFileSync(catFile, "utf-8"));
                const found = cats.find(c => Number(c.id) === cid);
                if (found) return { valid: true, category_id: found.id, category_name: found.name };
                return { valid: false, error: "Selected category no longer exists." };
            }
            return { valid: true, category_id: cid, category_name: category_name || null };
        }
    }
    if (category_name && typeof category_name === "string" && category_name.trim()) {
        const cname = category_name.trim();
        try {
            const dbCat = await pool.query("SELECT id, name FROM categories WHERE LOWER(name) = LOWER($1) LIMIT 1", [cname]);
            if (dbCat.rows.length > 0) {
                return { valid: true, category_id: dbCat.rows[0].id, category_name: dbCat.rows[0].name };
            }
        } catch (_) {}
    }
    return { valid: false, error: "A valid category is required." };
}

/* CREATE PRODUCT */
router.post("/", authenticateToken, requirePermission("products", "create"), async (req, res) => {
    try {
        const {
            name, description, short_description, category, category_id,
            price, compare_price, mrp, tax_rate, hsn_code, sku, stock, weight, image, badge, status,
            feature_badges, highlights, ingredients, storage_instructions, usage_instructions,
            seo_title, seo_description, service_type, price_change_reason
        } = req.body;

        const createPriceChanges = detectProtectedChanges(null, req.body, PROTECTED_PRODUCT_PRICE_FIELDS);
        if (!isPriceAdmin(req.user) && createPriceChanges.length > 0) {
            for (const ch of createPriceChanges) {
                await recordPriceAudit({
                    serviceType: service_type || "daily_essentials",
                    fieldChanged: ch.field, previousValue: null, newValue: ch.newValue,
                    user: req.user, reason: price_change_reason || "Blocked non-admin price field on create", status: "blocked_unauthorized", req
                });
            }
            return res.status(403).json({
                success: false,
                error: "PRICE_PROTECTED",
                message: "Product Managers cannot set or modify Selling Price, MRP, GST, Discounts, or Subscription Prices. Only Admin and Super Admin are authorized."
            });
        }
        const boundErr = validatePriceBounds({ price, mrp, compare_price, tax_rate });
        if (boundErr) {
            return res.status(400).json({ success: false, message: boundErr });
        }

        const trimmedName = (name || "").toString().trim();
        if (!trimmedName) {
            return res.status(400).json({ success: false, message: "Product name is required." });
        }

        const catCheck = await resolveAndValidateCategory(category_id, category);
        if (!catCheck.valid) {
            return res.status(400).json({ success: false, message: catCheck.error });
        }
        const resolvedCatId = catCheck.category_id;
        const resolvedCatName = catCheck.category_name || category;
        let resolvedServiceType = normalizeServiceType(service_type, null, false);
        if (!resolvedServiceType && resolvedCatId) {
            try {
                const cRes = await pool.query("SELECT service_type, name FROM categories WHERE id = $1 LIMIT 1", [resolvedCatId]);
                if (cRes.rows.length) {
                    resolvedServiceType = normalizeServiceType(cRes.rows[0].service_type, null, false);
                }
            } catch (_) {}
        }
        if (!resolvedServiceType) {
            resolvedServiceType = classifyProductService({ name: trimmedName, category: resolvedCatName, sku });
        }
        const savedImage = saveBase64Image(image);
        let newProd = null;

        const featureBadgesJson = JSON.stringify(Array.isArray(feature_badges) ? feature_badges : []);
        const highlightsJson = JSON.stringify(Array.isArray(highlights) ? highlights : []);
        const ingredientsJson = JSON.stringify(Array.isArray(ingredients) ? ingredients : []);

        try {
            const result = await pool.query(`
                INSERT INTO products (
                    name, description, short_description, category_id, price, compare_price, mrp, tax_rate, hsn_code,
                    sku, stock, weight, image, badge, status,
                    feature_badges, highlights, ingredients, storage_instructions, usage_instructions,
                    seo_title, seo_description, service_type
                )
                VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23)
                RETURNING *
            `, [
                trimmedName,
                description || "",
                short_description || "",
                resolvedCatId,
                Number(price) || 0,
                compare_price ? Number(compare_price) : (mrp ? Number(mrp) : null),
                mrp ? Number(mrp) : (compare_price ? Number(compare_price) : null),
                tax_rate !== undefined && tax_rate !== "" ? Number(tax_rate) : 0,
                hsn_code || null,
                sku || null,
                stock !== undefined ? Number(stock) : 0,
                weight || null,
                savedImage || null,
                badge || null,
                status || "active",
                featureBadgesJson,
                highlightsJson,
                ingredientsJson,
                storage_instructions || "",
                usage_instructions || "",
                seo_title || null,
                seo_description || null,
                resolvedServiceType
            ]);
            if (result.rows && result.rows[0]) {
                newProd = {
                    ...result.rows[0],
                    category: resolvedCatName,
                    category_name: resolvedCatName
                };
                if (isPriceAdmin(req.user) && createPriceChanges.length > 0) {
                    for (const ch of createPriceChanges) {
                        await recordPriceAudit({
                            productId: newProd.id, serviceType: resolvedServiceType,
                            fieldChanged: ch.field, previousValue: null, newValue: ch.newValue,
                            user: req.user, reason: price_change_reason || "Initial product pricing", status: "approved", req
                        });
                    }
                }
            }
        } catch (dbErr) {
            console.warn("[CREATE PRODUCT DB WARN]:", dbErr.message);
        }

        const localList = loadLocalProducts();
        const nextId = newProd?.id || (localList.reduce((max, p) => Math.max(max, p.id || 0), 0) + 1);
        if (!newProd) {
            newProd = {
                id: nextId,
                name: trimmedName,
                description: description || "",
                short_description: short_description || "",
                category: resolvedCatName || "General",
                category_name: resolvedCatName || "General",
                category_id: resolvedCatId,
                price: Number(price) || 0,
                compare_price: compare_price ? Number(compare_price) : null,
                weight: weight || "1 Unit",
                stock: stock !== undefined ? Number(stock) : 50,
                image: savedImage || (resolvedServiceType === "meat_seafood" ? "/assets/images/products/kc_fresh_chicken.jpg" : "/assets/images/products/fresh_cow_milk.jpg"),
                badge: badge || null,
                status: status || "active",
                service_type: resolvedServiceType,
                feature_badges: Array.isArray(feature_badges) ? feature_badges : [],
                highlights: Array.isArray(highlights) ? highlights : [],
                ingredients: Array.isArray(ingredients) ? ingredients : [],
                storage_instructions: storage_instructions || "",
                usage_instructions: usage_instructions || "",
                seo_title: seo_title || "",
                seo_description: seo_description || ""
            };
        }

        // Keep local products and content in sync
        localList.unshift(newProd);
        saveLocalProducts(localList);

        const allContent = loadProductContent();
        allContent[newProd.id.toString()] = {
            product_id: newProd.id,
            short_description: short_description || newProd.short_description || "",
            feature_badges: Array.isArray(feature_badges) ? feature_badges : (newProd.feature_badges || []),
            highlights: Array.isArray(highlights) ? highlights : (newProd.highlights || []),
            ingredients: Array.isArray(ingredients) ? ingredients : (newProd.ingredients || []),
            storage_instructions: storage_instructions || newProd.storage_instructions || "",
            usage_instructions: usage_instructions || newProd.usage_instructions || "",
            seo_title: seo_title || newProd.seo_title || "",
            seo_description: seo_description || newProd.seo_description || ""
        };
        saveProductContent(allContent);

        // Synchronize updated image with linked subscription plans
        const finalImage = savedImage || (req.body.image && typeof req.body.image === 'string' && req.body.image.trim() ? req.body.image.trim() : (newProd ? newProd.image : null));
        if (finalImage && newProd && newProd.id) {
            try {
                await pool.query(
                    "UPDATE subscription_plans SET product_image = $1, updated_at = CURRENT_TIMESTAMP WHERE product_id = $2",
                    [finalImage, newProd.id]
                );
            } catch (_) {}
        }

        const enriched = attachContentToProducts([newProd]);
        try { require("../services/catalogSyncService").bumpCatalogVersion(newProd?.service_type || "daily_essentials", "product", "created", newProd?.id || null, { product: enriched[0] }); } catch (_) {}
        try { req.app.get("io")?.emit("product:updated", { action: "create", product: enriched[0] }); } catch (_) {}
        return res.json({ success: true, product: enriched[0] });
    } catch (error) {
        console.error("Create product error:", error.message);
        res.status(500).json({ success: false, message: error.message });
    }
});

/* GET IMMUTABLE PRODUCT PRICE AUDIT HISTORY */
router.get("/:id/price-history", authenticateToken, requirePermission("products", "view"), async (req, res) => {
    try {
        const id = parseInt(req.params.id, 10);
        const history = await getProductPriceHistory(id, req.query.limit || 100);
        return res.json({ success: true, product_id: id, count: history.length, history });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

/* UPDATE PRODUCT */
router.put("/:id", authenticateToken, requirePermission("products", "edit"), async (req, res) => {
    try {
        const id = parseInt(req.params.id);
        const {
            name, description, short_description, category, category_id,
            price, compare_price, mrp, sku, stock, weight, image, status, badge,
            feature_badges, highlights, ingredients, storage_instructions, usage_instructions,
            seo_title, seo_description, service_type, price_change_reason
        } = req.body;

        let existingProd = null;
        try {
            const epRes = await pool.query("SELECT * FROM products WHERE id = $1 LIMIT 1", [id]);
            existingProd = epRes.rows[0] || null;
        } catch (_) {}
        if (!existingProd) {
            existingProd = loadLocalProducts().find(p => p.id === id) || null;
        }
        const protectedChanges = detectProtectedChanges(existingProd, req.body, PROTECTED_PRODUCT_PRICE_FIELDS);
        if (!isPriceAdmin(req.user) && protectedChanges.length > 0) {
            for (const ch of protectedChanges) {
                await recordPriceAudit({
                    productId: id,
                    serviceType: existingProd?.service_type || service_type || "daily_essentials",
                    fieldChanged: ch.field, previousValue: ch.previousValue, newValue: ch.newValue,
                    user: req.user, reason: price_change_reason || "Blocked unauthorized price modification attempt",
                    status: "blocked_unauthorized", req
                });
            }
            return res.status(403).json({
                success: false,
                error: "PRICE_PROTECTED",
                message: "Access Denied: Only Admin and Super Admin can modify Selling Price, MRP, GST, Discounts, or Promotional/Subscription Prices. This attempt has been logged.",
                blocked_fields: protectedChanges.map(c => c.field)
            });
        }
        const effectiveTax = req.body.tax_rate !== undefined ? req.body.tax_rate : req.body.gst;
        const updBoundErr = validatePriceBounds({
            price: price !== undefined ? price : existingProd?.price,
            mrp: mrp !== undefined ? mrp : undefined,
            compare_price: compare_price !== undefined ? compare_price : undefined,
            tax_rate: effectiveTax
        });
        if (updBoundErr) {
            return res.status(400).json({ success: false, message: updBoundErr });
        }
        const normalizedSvcUpdate = service_type !== undefined ? normalizeServiceType(service_type, null, false) : null;
        const savedImage = saveBase64Image(image);
        let updatedProd = null;

        let resolvedCatId = null;
        let resolvedCatName = category;
        if (category_id !== undefined || (category !== undefined && category !== "")) {
            const catCheck = await resolveAndValidateCategory(category_id, category);
            if (!catCheck.valid) {
                return res.status(400).json({ success: false, message: catCheck.error });
            }
            resolvedCatId = catCheck.category_id;
            resolvedCatName = catCheck.category_name || category;
        }

        const featureBadgesJson = feature_badges !== undefined ? JSON.stringify(feature_badges) : null;
        const highlightsJson = highlights !== undefined ? JSON.stringify(highlights) : null;
        const ingredientsJson = ingredients !== undefined ? JSON.stringify(ingredients) : null;

        try {
            const result = await pool.query(`
                UPDATE products
                SET name=COALESCE($1, name),
                    description=COALESCE($2, description),
                    short_description=COALESCE($3, short_description),
                    category_id=COALESCE($4, category_id),
                    category=COALESCE($22, category),
                    price=COALESCE($5, price),
                    compare_price=COALESCE($6, compare_price),
                    mrp=COALESCE($28, mrp),
                    sku=COALESCE($7, sku),
                    stock=COALESCE($8, stock),
                    weight=COALESCE($9, weight),
                    image=COALESCE($10, image),
                    status=COALESCE($11, status),
                    is_active=CASE WHEN $11 IS NOT NULL THEN (LOWER($11) NOT IN ('inactive','disabled','archived','deleted')) ELSE is_active END,
                    badge=COALESCE($12, badge),
                    feature_badges=COALESCE($13::jsonb, feature_badges),
                    highlights=COALESCE($14::jsonb, highlights),
                    ingredients=COALESCE($15::jsonb, ingredients),
                    storage_instructions=COALESCE($16, storage_instructions),
                    usage_instructions=COALESCE($17, usage_instructions),
                    seo_title=COALESCE($18, seo_title),
                    seo_description=COALESCE($19, seo_description),
                    service_type=COALESCE($20, service_type),
                    tax_rate=COALESCE($23, tax_rate),
                    hsn_code=COALESCE($24, hsn_code),
                    is_featured=COALESCE($25, is_featured),
                    is_subscription_eligible=COALESCE($26, is_subscription_eligible),
                    images=COALESCE($27::jsonb, images),
                    version=COALESCE(version, 1) + 1,
                    updated_at=CURRENT_TIMESTAMP
                WHERE id=$21
                RETURNING *
            `, [
                name, description, short_description, resolvedCatId,
                price !== undefined ? Number(price) : null,
                compare_price !== undefined ? Number(compare_price) : null,
                sku, stock !== undefined ? Number(stock) : null,
                weight, savedImage, status, badge,
                featureBadgesJson, highlightsJson, ingredientsJson,
                storage_instructions, usage_instructions,
                seo_title, seo_description,
                normalizedSvcUpdate,
                id,
                resolvedCatName || null,
                req.body.tax_rate !== undefined ? Number(req.body.tax_rate) : (req.body.gst !== undefined ? Number(req.body.gst) : null),
                req.body.hsn_code !== undefined ? req.body.hsn_code : null,
                req.body.is_featured !== undefined ? Boolean(req.body.is_featured) : null,
                req.body.is_subscription_eligible !== undefined ? Boolean(req.body.is_subscription_eligible) : null,
                Array.isArray(req.body.images) ? JSON.stringify(req.body.images) : null,
                mrp !== undefined ? Number(mrp) : (compare_price !== undefined ? Number(compare_price) : null)
            ]);
            if (result.rows.length > 0) {
                updatedProd = {
                    ...result.rows[0],
                    category: resolvedCatName || result.rows[0].category,
                    category_name: resolvedCatName || result.rows[0].category_name
                };
                if (isPriceAdmin(req.user) && protectedChanges.length > 0) {
                    for (const ch of protectedChanges) {
                        await recordPriceAudit({
                            productId: id,
                            serviceType: updatedProd.service_type || existingProd?.service_type || "daily_essentials",
                            fieldChanged: ch.field, previousValue: ch.previousValue, newValue: ch.newValue,
                            user: req.user, reason: price_change_reason || "Admin price update",
                            status: "approved", req
                        });
                    }
                }
            }
        } catch (dbErr) {
            console.warn("[UPDATE PRODUCT DB WARN]:", dbErr.message);
        }

        const localList = loadLocalProducts();
        const idx = localList.findIndex(p => p.id === id);
        if (idx !== -1) {
            localList[idx] = Object.assign({}, localList[idx], {
                name: name !== undefined ? name : localList[idx].name,
                description: description !== undefined ? description : localList[idx].description,
                short_description: short_description !== undefined ? short_description : localList[idx].short_description,
                category_id: resolvedCatId !== null ? resolvedCatId : localList[idx].category_id,
                category: resolvedCatName !== undefined ? resolvedCatName : localList[idx].category,
                category_name: resolvedCatName !== undefined ? resolvedCatName : localList[idx].category_name,
                price: price !== undefined ? Number(price) : localList[idx].price,
                compare_price: compare_price !== undefined ? Number(compare_price) : localList[idx].compare_price,
                weight: weight !== undefined ? weight : localList[idx].weight,
                stock: stock !== undefined ? Number(stock) : localList[idx].stock,
                image: savedImage || localList[idx].image,
                badge: badge !== undefined ? badge : localList[idx].badge,
                status: status !== undefined ? status : localList[idx].status,
                feature_badges: feature_badges !== undefined ? feature_badges : localList[idx].feature_badges,
                highlights: highlights !== undefined ? highlights : localList[idx].highlights,
                ingredients: ingredients !== undefined ? ingredients : localList[idx].ingredients,
                storage_instructions: storage_instructions !== undefined ? storage_instructions : localList[idx].storage_instructions,
                usage_instructions: usage_instructions !== undefined ? usage_instructions : localList[idx].usage_instructions,
                seo_title: seo_title !== undefined ? seo_title : localList[idx].seo_title,
                seo_description: seo_description !== undefined ? seo_description : localList[idx].seo_description,
                service_type: normalizedSvcUpdate || localList[idx].service_type || classifyProductService(localList[idx])
            });
            if (!updatedProd) updatedProd = localList[idx];
            saveLocalProducts(localList);
        } else if (updatedProd) {
            localList.unshift(updatedProd);
            saveLocalProducts(localList);
        }

        // Update product_content.json
        const allContent = loadProductContent();
        const existingContent = allContent[id.toString()] || {};
        allContent[id.toString()] = {
            ...existingContent,
            product_id: id,
            short_description: short_description !== undefined ? short_description : existingContent.short_description,
            feature_badges: feature_badges !== undefined ? feature_badges : existingContent.feature_badges,
            highlights: highlights !== undefined ? highlights : existingContent.highlights,
            ingredients: ingredients !== undefined ? ingredients : existingContent.ingredients,
            storage_instructions: storage_instructions !== undefined ? storage_instructions : existingContent.storage_instructions,
            usage_instructions: usage_instructions !== undefined ? usage_instructions : existingContent.usage_instructions,
            seo_title: seo_title !== undefined ? seo_title : existingContent.seo_title,
            seo_description: seo_description !== undefined ? seo_description : existingContent.seo_description
        };
        saveProductContent(allContent);

        // Synchronize updated image with linked subscription plans
        const finalImage = savedImage || (req.body.image && typeof req.body.image === 'string' && req.body.image.trim() ? req.body.image.trim() : (updatedProd ? updatedProd.image : null));
        if (finalImage) {
            try {
                await pool.query(
                    "UPDATE subscription_plans SET product_image = $1, updated_at = CURRENT_TIMESTAMP WHERE product_id = $2",
                    [finalImage, id]
                );
            } catch (_) {}
        }

        const enriched = attachContentToProducts([updatedProd || req.body]);
        try { require("../services/catalogSyncService").bumpCatalogVersion(updatedProd?.service_type || normalizedSvcUpdate || "daily_essentials", "product", "updated", id, { product: enriched[0] }); } catch (_) {}
        try { req.app.get("io")?.emit("product:updated", { action: "update", product: enriched[0] }); } catch (_) {}
        return res.json({ success: true, product: enriched[0] });
    } catch (error) {
        console.error("Update product error:", error.message);
        res.status(500).json({ success: false, message: error.message });
    }
});

/* MULTI-IMAGE GALLERY UPLOAD (Allowed for Product Managers with products.edit) */
const { uploadProductImages } = require("../middleware/uploadMiddleware");
router.post("/:id/images", authenticateToken, requirePermission("products", "edit"), uploadProductImages, async (req, res) => {
    try {
        const id = parseInt(req.params.id, 10);
        const curRes = await pool.query("SELECT id, image, images, service_type FROM products WHERE id = $1", [id]);
        if (!curRes.rows[0]) return res.status(404).json({ success: false, message: "Product not found." });
        const cur = curRes.rows[0];
        let gallery = Array.isArray(cur.images) ? [...cur.images] : (cur.image ? [{ url: cur.image, is_primary: true, sort_order: 0 }] : []);
        const uploaded = Array.isArray(req.files) ? req.files : [];
        if (!uploaded.length && req.body?.url) {
            gallery.push({ url: String(req.body.url).trim(), is_primary: gallery.length === 0, sort_order: gallery.length });
        }
        for (const f of uploaded) {
            gallery.push({ url: `/uploads/products/${f.filename}`, is_primary: gallery.length === 0, sort_order: gallery.length });
        }
        if (!gallery.some(g => g.is_primary) && gallery.length) gallery[0].is_primary = true;
        const primaryUrl = stripImgVersion((gallery.find(g => g.is_primary) || gallery[0] || {}).url || cur.image);
        const cleanGallery = gallery.map((g, i) => ({
            url: stripImgVersion(g.url),
            is_primary: Boolean(g.is_primary),
            sort_order: i
        }));
        const upd = await pool.query(
            "UPDATE products SET images = $1::jsonb, image = $2, version = COALESCE(version,1)+1, updated_at = CURRENT_TIMESTAMP WHERE id = $3 RETURNING version",
            [JSON.stringify(cleanGallery), primaryUrl || null, id]
        );
        const newVer = upd.rows[0]?.version || 1;
        await pool.query("UPDATE subscription_plans SET product_image = $1, updated_at = CURRENT_TIMESTAMP WHERE product_id = $2", [primaryUrl || null, id]).catch(() => {});
        try { require("../services/catalogSyncService").bumpCatalogVersion(cur.service_type || "daily_essentials", "product", "image_updated", id, { image: primaryUrl ? appendImgVersion(primaryUrl, newVer) : null }); } catch (_) {}
        return res.json({
            success: true,
            images: cleanGallery.map(g => ({ ...g, url: appendImgVersion(g.url, newVer), raw_url: g.url })),
            primary_image: primaryUrl ? appendImgVersion(primaryUrl, newVer) : null,
            version: newVer
        });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

/* REORDER / SET PRIMARY / DELETE GALLERY IMAGES */
router.put("/:id/images", authenticateToken, requirePermission("products", "edit"), async (req, res) => {
    try {
        const id = parseInt(req.params.id, 10);
        const images = Array.isArray(req.body?.images) ? req.body.images : null;
        if (!images) return res.status(400).json({ success: false, message: "images array is required." });
        const cleaned = images
            .filter(g => g && (g.raw_url || g.url))
            .map((g, i) => ({
                url: stripImgVersion(String(g.raw_url || g.url).trim()),
                is_primary: Boolean(g.is_primary),
                sort_order: i
            }))
            .filter(g => g.url.length > 0);
        if (cleaned.length && !cleaned.some(g => g.is_primary)) cleaned[0].is_primary = true;
        const primaryUrl = cleaned.length ? ((cleaned.find(g => g.is_primary) || cleaned[0]).url || null) : null;
        const upd = await pool.query(
            "UPDATE products SET images = $1::jsonb, image = $2, version = COALESCE(version,1)+1, updated_at = CURRENT_TIMESTAMP WHERE id = $3 RETURNING service_type, version",
            [JSON.stringify(cleaned), primaryUrl, id]
        );
        if (!upd.rows[0]) return res.status(404).json({ success: false, message: "Product not found." });
        const newVer = upd.rows[0].version || 1;
        await pool.query("UPDATE subscription_plans SET product_image = $1, updated_at = CURRENT_TIMESTAMP WHERE product_id = $2", [primaryUrl, id]).catch(() => {});
        try { require("../services/catalogSyncService").bumpCatalogVersion(upd.rows[0]?.service_type || "daily_essentials", "product", "image_updated", id, { image: primaryUrl ? appendImgVersion(primaryUrl, newVer) : null }); } catch (_) {}
        return res.json({
            success: true,
            images: cleaned.map(g => ({ ...g, url: appendImgVersion(g.url, newVer), raw_url: g.url })),
            primary_image: primaryUrl ? appendImgVersion(primaryUrl, newVer) : null,
            version: newVer
        });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

/* DUPLICATE PRODUCT WITHIN SAME SERVICE */
router.post("/:id/duplicate", authenticateToken, requirePermission("products", "create"), async (req, res) => {
    try {
        const id = parseInt(req.params.id, 10);
        const q = await pool.query("SELECT * FROM products WHERE id = $1 AND deleted_at IS NULL", [id]);
        if (!q.rows[0]) return res.status(404).json({ success: false, message: "Product not found." });
        const src = q.rows[0];
        const newName = `${src.name} (Copy)`;
        const newSku = src.sku ? `${src.sku}-COPY-${Date.now().toString().slice(-4)}` : null;
        const ins = await pool.query(
            `INSERT INTO products (name, description, short_description, category_id, category, price, compare_price, sku, stock, weight, image, images, tax_rate, hsn_code, status, is_active, is_featured, is_subscription_eligible, service_type, badge, version)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,'inactive',false,false,$15,$16,$17,1)
             RETURNING *`,
            [newName, src.description, src.short_description, src.category_id, src.category, src.price, src.compare_price, newSku, 0, src.weight, src.image, JSON.stringify(src.images || []), src.tax_rate || 0, src.hsn_code || null, Boolean(src.is_subscription_eligible), src.service_type || "daily_essentials", src.badge]
        );
        try { require("../services/catalogSyncService").bumpCatalogVersion(src.service_type || "daily_essentials", "product", "created", ins.rows[0].id); } catch (_) {}
        return res.status(201).json({ success: true, product: ins.rows[0] });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

/* EXPORT PRODUCTS CSV */
router.get("/admin/export-csv", authenticateToken, requirePermission("products", "export"), async (req, res) => {
    try {
        const svc = req.query.service_type && req.query.service_type !== "all" ? normalizeServiceType(req.query.service_type, null, true) : "all";
        const params = [];
        let where = "p.deleted_at IS NULL";
        if (svc && svc !== "all") { params.push(svc); where += " AND COALESCE(p.service_type, 'daily_essentials') = $1"; }
        const q = await pool.query(
            `SELECT p.id, p.sku, p.name, p.service_type, COALESCE(c.name, p.category) AS category, p.price, p.compare_price, p.tax_rate, p.hsn_code, p.stock, p.weight, p.status, p.is_subscription_eligible
             FROM products p LEFT JOIN categories c ON c.id = p.category_id WHERE ${where} ORDER BY p.service_type, p.id`,
            params
        );
        const esc = v => `"${String(v ?? "").replace(/"/g, '""')}"`;
        const lines = ["ID,SKU,Name,Service,Category,Price,Compare Price,Tax %,HSN,Stock,Weight,Status,Subscription Eligible"];
        for (const r of q.rows || []) {
            lines.push([r.id, r.sku, r.name, r.service_type, r.category, r.price, r.compare_price, r.tax_rate, r.hsn_code, r.stock, r.weight, r.status, r.is_subscription_eligible].map(esc).join(","));
        }
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", `attachment; filename="products-${svc}.csv"`);
        return res.send(lines.join("\n"));
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

/* BULK STATUS / PRICE UPDATE */
router.post("/admin/bulk-update", authenticateToken, requirePermission("products", "edit"), async (req, res) => {
    try {
        const { ids, status, price_multiplier, stock } = req.body || {};
        if (!Array.isArray(ids) || !ids.length) return res.status(400).json({ success: false, message: "ids array is required." });
        const intIds = ids.map(Number).filter(n => Number.isFinite(n) && n > 0);
        if (status) {
            const active = !["inactive", "disabled", "archived", "deleted"].includes(String(status).toLowerCase());
            await pool.query("UPDATE products SET status = $1, is_active = $2, version = COALESCE(version,1)+1, updated_at = CURRENT_TIMESTAMP WHERE id = ANY($3::int[])", [status, active, intIds]);
        }
        if (Number.isFinite(Number(price_multiplier)) && Number(price_multiplier) > 0) {
            if (!isPriceAdmin(req.user)) {
                await recordPriceAudit({
                    fieldChanged: "bulk_price_multiplier", previousValue: "1", newValue: String(price_multiplier),
                    user: req.user, reason: `Blocked bulk price update on IDs: ${intIds.join(",")}`,
                    status: "blocked_unauthorized", req
                });
                return res.status(403).json({
                    success: false,
                    error: "PRICE_PROTECTED",
                    message: "Only Admin and Super Admin can perform bulk price updates."
                });
            }
            const mult = Number(price_multiplier);
            if (mult < 0.1 || mult > 5.0) {
                return res.status(400).json({ success: false, message: "price_multiplier must be between 0.1 and 5.0." });
            }
            const prevRows = await pool.query("SELECT id, price, service_type FROM products WHERE id = ANY($1::int[])", [intIds]).catch(() => ({ rows: [] }));
            await pool.query("UPDATE products SET price = ROUND((price * $1)::numeric, 2), version = COALESCE(version,1)+1, updated_at = CURRENT_TIMESTAMP WHERE id = ANY($2::int[])", [mult, intIds]);
            for (const r of prevRows.rows || []) {
                const newP = Math.round(Number(r.price || 0) * mult * 100) / 100;
                await recordPriceAudit({
                    productId: r.id, serviceType: r.service_type || "daily_essentials",
                    fieldChanged: "price", previousValue: r.price, newValue: newP,
                    user: req.user, reason: req.body?.reason || `Bulk multiplier x${mult}`, status: "approved", req
                });
            }
        }
        if (stock !== undefined && Number.isFinite(Number(stock))) {
            await pool.query("UPDATE products SET stock = GREATEST(0, $1), version = COALESCE(version,1)+1, updated_at = CURRENT_TIMESTAMP WHERE id = ANY($2::int[])", [Math.round(Number(stock)), intIds]);
        }
        try {
            const sync = require("../services/catalogSyncService");
            await sync.bumpCatalogVersion("daily_essentials", "product", "bulk_updated", null);
            await sync.bumpCatalogVersion("meat_seafood", "product", "bulk_updated", null);
        } catch (_) {}
        return res.json({ success: true, updated_count: intIds.length });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

/* ARCHIVE / UNARCHIVE PRODUCT (preserves product & history) */
/* AUTHORITATIVE STOCK & OUT-OF-STOCK CONTROL (Admin / Product Manager) */
router.patch("/:id/availability", authenticateToken, requirePermission("products", "edit"), async (req, res) => {
    try {
        const id = parseInt(req.params.id, 10);
        if (isNaN(id)) return res.status(400).json({ success: false, message: "Invalid product ID." });
        const { manual_out_of_stock, stock, service_type } = req.body || {};
        const curRes = await pool.query(
            "SELECT id, name, stock, manual_out_of_stock, status, is_active, service_type FROM products WHERE id = $1 AND deleted_at IS NULL LIMIT 1",
            [id]
        );
        if (!curRes.rows[0]) return res.status(404).json({ success: false, message: "Product not found." });
        const cur = curRes.rows[0];
        if (service_type && String(service_type).toLowerCase() !== "all") {
            const expSvc = normalizeServiceType(service_type, DAILY_SERVICE, false);
            if (classifyProductService(cur) !== expSvc) {
                return res.status(403).json({ success: false, message: "Service mismatch: cannot modify stock across services." });
            }
        }
        const nextManual = manual_out_of_stock !== undefined ? Boolean(manual_out_of_stock) : Boolean(cur.manual_out_of_stock);
        const nextStock = (stock !== undefined && stock !== null && stock !== "")
            ? Math.max(0, parseInt(stock, 10) || 0)
            : Number(cur.stock || 0);
        const upd = await pool.query(
            `UPDATE products
             SET manual_out_of_stock = $1,
                 stock = $2,
                 version = COALESCE(version, 1) + 1,
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = $3
             RETURNING *`,
            [nextManual, nextStock, id]
        );
        const row = withVersionedProductImages({ ...upd.rows[0], service_type: classifyProductService(upd.rows[0]) });
        try { require("../services/catalogSyncService").bumpCatalogVersion(row.service_type, "product", "stock_updated", id, { stock: row.stock, manual_out_of_stock: row.manual_out_of_stock, in_stock: row.in_stock }); } catch (_) {}
        return res.json({ success: true, product: row });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/:id/archive", authenticateToken, requirePermission("products", "edit"), async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const restore = req.body?.restore === true || req.body?.status === "active";
    try {
        const nextStatus = restore ? "active" : "archived";
        const nextActive = restore;
        const upd = await pool.query(
            `UPDATE products
             SET status = $1, is_active = $2, version = COALESCE(version,1)+1, updated_at = CURRENT_TIMESTAMP
             WHERE id = $3 AND deleted_at IS NULL
             RETURNING *`,
            [nextStatus, nextActive, id]
        );
        if (!upd.rows[0]) {
            return res.status(404).json({ success: false, message: "Product not found." });
        }
        const svc = upd.rows[0].service_type || "daily_essentials";
        try { require("../services/catalogSyncService").bumpCatalogVersion(svc, "product", restore ? "restored" : "archived", id); } catch (_) {}
        try { req.app.get("io")?.emit("product:updated", { action: restore ? "restore" : "archive", id, product: upd.rows[0] }); } catch (_) {}
        return res.json({
            success: true,
            message: restore ? "Product restored to active catalog." : "Product archived safely.",
            product: upd.rows[0]
        });
    } catch (error) {
        console.error("Archive product error:", error.message);
        return res.status(500).json({ success: false, message: "Unable to update product archive status." });
    }
});

/* DELETE PRODUCT — Dependency-aware soft delete (permanent hard delete ONLY when unreferenced & ?permanent=true) */
router.delete("/:id", authenticateToken, requirePermission("products", "delete"), async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const requestPermanent = String(req.query.permanent || req.body?.permanent || "false").toLowerCase() === "true";
    try {
        const existingRes = await pool.query("SELECT id, name, sku, service_type FROM products WHERE id = $1 LIMIT 1", [id]);
        const existing = existingRes.rows[0] || null;
        let deletedSvc = existing?.service_type || "daily_essentials";

        // Inspect historical dependencies so orders/invoices/subscriptions are never broken
        const refs = { order_items: 0, subscription_plans: 0, subscriptions: 0 };
        try {
            const oi = await pool.query("SELECT COUNT(*)::int AS cnt FROM order_items WHERE product_id = $1", [id]);
            refs.order_items = Number(oi.rows[0]?.cnt || 0);
        } catch (_) {}
        try {
            const sp = await pool.query("SELECT COUNT(*)::int AS cnt FROM subscription_plans WHERE product_id = $1", [id]);
            refs.subscription_plans = Number(sp.rows[0]?.cnt || 0);
        } catch (_) {}
        try {
            if (existing?.name) {
                const sub = await pool.query(
                    "SELECT COUNT(*)::int AS cnt FROM subscriptions WHERE LOWER(COALESCE(product_name, '')) = LOWER($1)",
                    [existing.name]
                );
                refs.subscriptions = Number(sub.rows[0]?.cnt || 0);
            }
        } catch (_) {}

        const hasDeps = refs.order_items > 0 || refs.subscription_plans > 0 || refs.subscriptions > 0;
        let deletionMode = "soft";
        let message = "Product archived safely. Historical orders and invoices remain intact.";

        if (requestPermanent && !hasDeps) {
            await pool.query("DELETE FROM product_variants WHERE product_id = $1", [id]).catch(() => {});
            await pool.query("DELETE FROM products WHERE id = $1", [id]);
            deletionMode = "hard";
            message = "Product permanently deleted.";
        } else {
            await pool.query(
                "UPDATE products SET deleted_at = CURRENT_TIMESTAMP, is_active = false, status = 'deleted', version = COALESCE(version,1)+1, updated_at = CURRENT_TIMESTAMP WHERE id = $1",
                [id]
            );
            if (requestPermanent && hasDeps) {
                message = "Product is linked to existing orders/subscriptions, so it was soft-deleted to preserve historical records.";
            }
        }

        const localList = loadLocalProducts().filter(p => p.id !== id);
        saveLocalProducts(localList);
        const allContent = loadProductContent();
        delete allContent[id.toString()];
        saveProductContent(allContent);
        try { require("../services/catalogSyncService").bumpCatalogVersion(deletedSvc, "product", "deleted", id); } catch (_) {}
        try { req.app.get("io")?.emit("product:updated", { action: "delete", id, deletion_mode: deletionMode }); } catch (_) {}
        return res.json({ success: true, message, deletion_mode: deletionMode, references: refs });
    } catch (error) {
        console.error("Delete product error:", error.message);
        return res.status(500).json({ success: false, message: "Unable to delete product right now." });
    }
});

module.exports = router;
