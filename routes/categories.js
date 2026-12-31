const express = require("express");
const fs = require("fs");
const path = require("path");
const { pool } = require("../config/database");
const { KC_STARTER_CATEGORIES, KC_STARTER_PRODUCTS } = require("../config/kcStarterCatalog");
const {
    DAILY_SERVICE,
    MEAT_SERVICE,
    normalizeServiceType,
    classifyCategoryService,
    classifyProductService
} = require("../utils/serviceIsolation");
const { authenticateToken, adminOnly } = require("../middleware/auth");
const { uploadCategoryImage, CATEGORY_UPLOADS_DIR } = require("../middleware/uploadMiddleware");

const router = express.Router();

const CATEGORIES_FILE = path.resolve(__dirname, "..", "data", "categories.json");
const PRODUCTS_FILE = path.resolve(__dirname, "..", "data", "products.json");

function loadLocalProducts() {
    try {
        if (fs.existsSync(PRODUCTS_FILE)) {
            const raw = fs.readFileSync(PRODUCTS_FILE, "utf-8");
            const data = JSON.parse(raw);
            if (Array.isArray(data)) return data;
        }
    } catch (_) {}
    return [];
}

function ensureDirectoryExists() {
    const dir = path.dirname(CATEGORIES_FILE);
    if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
    }
}

function loadLocalCategories() {
    ensureDirectoryExists();
    try {
        if (fs.existsSync(CATEGORIES_FILE)) {
            const raw = fs.readFileSync(CATEGORIES_FILE, "utf-8");
            const data = JSON.parse(raw);
            if (Array.isArray(data)) return data;
        }
    } catch (_) {}
    return [];
}

function saveLocalCategories(cats) {
    ensureDirectoryExists();
    try {
        fs.writeFileSync(CATEGORIES_FILE, JSON.stringify(cats, null, 2), "utf-8");
    } catch (err) {
        console.error("[CATEGORIES] Error writing to disk:", err);
    }
}

function sanitizeCategoryKey(raw) {
    return String(raw || "")
        .toLowerCase()
        .trim()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "");
}

function sanitizeCategorySlug(raw) {
    return String(raw || "")
        .toLowerCase()
        .trim()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
}

function serviceLabel(svc) {
    return svc === MEAT_SERVICE ? "Kari & Catch" : "THULIRVA";
}

function saveBase64Image(image, prefix = "cat") {
    if (!image || typeof image !== "string") return image;
    if (image.startsWith("data:image/")) {
        try {
            const matches = image.match(/^data:image\/([a-zA-Z0-9\+\-\.]+);base64,(.+)$/);
            if (matches) {
                const ext = matches[1].includes("jpeg") ? "jpg" : (matches[1].includes("png") ? "png" : (matches[1].includes("webp") ? "webp" : "jpg"));
                const buffer = Buffer.from(matches[2], "base64");
                const uploadsDir = path.resolve(__dirname, "..", "public", "uploads", "categories");
                if (!fs.existsSync(uploadsDir)) {
                    fs.mkdirSync(uploadsDir, { recursive: true });
                }
                const fileName = `${prefix}_${Date.now()}_${Math.floor(Math.random() * 1000)}.${ext}`;
                const filePath = path.join(uploadsDir, fileName);
                fs.writeFileSync(filePath, buffer);
                return `/uploads/categories/${fileName}`;
            }
        } catch (err) {
            console.error("Error saving uploaded image:", err);
        }
    }
    return image;
}

function broadcastCategoryUpdate(req, eventData) {
    try {
        const io = req.app.get("io");
        if (io) {
            io.emit("category:updated", eventData);
        }
    } catch (_) {}
}

function cleanupOldCategoryImage(oldPath, newPath = null, excludeCatId = null) {
    if (!oldPath || typeof oldPath !== "string") return;
    if (newPath && oldPath === newPath) return;
    if (!oldPath.includes("/uploads/categories/")) return;

    try {
        const rawFile = oldPath.split("?")[0];
        const filename = path.basename(rawFile);
        if (!filename || filename.includes("..") || filename.includes("/") || filename.includes("\\")) return;

        const local = loadLocalCategories();
        const isInUseByOther = local.some(c => {
            if (excludeCatId && (Number(c.id) === Number(excludeCatId) || Number(c.category_id) === Number(excludeCatId))) {
                return false;
            }
            const imgs = [c.image, c.category_image, c.website_image, c.mobile_image, c.appImage];
            return imgs.some(img => img && typeof img === "string" && img.includes(filename) && (newPath ? !newPath.includes(filename) : true));
        });

        if (!isInUseByOther) {
            const fullPath = path.join(CATEGORY_UPLOADS_DIR, filename);
            if (fs.existsSync(fullPath)) {
                fs.unlinkSync(fullPath);
                console.log(`[CATEGORIES] Cleaned up orphaned category image: ${filename}`);
            }
        }
    } catch (err) {
        console.warn("[CATEGORIES] Could not delete orphaned image:", err.message);
    }
}

function normalizeCategory(r) {
    const catId = Number(r.category_id || r.id);
    const catName = (r.category_name || r.name || r.displayName || r.display_name || "").trim();
    const dispName = (r.display_name || r.displayName || catName).trim();
    const catKey = sanitizeCategoryKey(r.category_key || r.slug || catName) || `cat_${catId}`;
    const catSlug = sanitizeCategorySlug(r.slug || r.category_key || catName) || catKey.replace(/_/g, "-");

    let desc = r.category_description !== undefined ? r.category_description : r.description;
    if (desc !== null && desc !== undefined) {
        desc = desc.toString().trim();
        if (desc.length === 0) desc = null;
    } else {
        desc = null;
    }

    const rawImg = r.category_image !== undefined
        ? r.category_image
        : (r.image !== undefined ? r.image : (r.website_image !== undefined ? r.website_image : r.mobile_image));
    let imgPath = null;
    if (rawImg !== null && rawImg !== undefined) {
        imgPath = rawImg.toString().trim();
        if (imgPath.length === 0) imgPath = null;
    }

    const svc = classifyCategoryService(r);
    const catIcon = r.category_icon || r.emoji || (svc === MEAT_SERVICE ? "🥩" : "🥛");
    const isActive = r.is_active !== undefined ? Boolean(r.is_active) : (r.status !== "inactive");
    const displayOrder = Number(r.display_order ?? r.id ?? 1);
    const updatedAt = r.updated_at || new Date().toISOString();
    const imgVer = Date.parse(updatedAt) || Number(r.version || 1) || 1;
    const versionedImg = imgPath && !imgPath.startsWith("data:")
        ? `${imgPath.split("?")[0]}?v=${encodeURIComponent(String(imgVer))}`
        : imgPath;
    const itemCount = Number(r.itemCount ?? r.item_count ?? r.product_count ?? r.products_count ?? 0);

    return {
        id: catId,
        category_id: catId,
        category_key: catKey,
        name: catName,
        category_name: catName,
        displayName: dispName,
        display_name: dispName,
        slug: catSlug,
        description: desc,
        category_description: desc,
        image: versionedImg,
        category_image: versionedImg,
        website_image: versionedImg,
        mobile_image: versionedImg,
        appImage: versionedImg,
        raw_image: imgPath ? imgPath.split("?")[0] : null,
        image_version: String(imgVer),
        emoji: catIcon,
        category_icon: catIcon,
        service_type: svc,
        service_label: serviceLabel(svc),
        is_active: isActive,
        display_order: displayOrder,
        parent_id: r.parent_id ? Number(r.parent_id) : null,
        updated_at: updatedAt,
        itemCount,
        item_count: itemCount,
        product_count: itemCount
    };
}

function buildStats(allCategories) {
    const thulirva = allCategories.filter(c => c.service_type === DAILY_SERVICE);
    const kc = allCategories.filter(c => c.service_type === MEAT_SERVICE);
    return {
        total: allCategories.length,
        total_thulirva: thulirva.length,
        total_kc: kc.length,
        active: allCategories.filter(c => c.is_active !== false).length,
        inactive: allCategories.filter(c => c.is_active === false).length,
        thulirva_active: thulirva.filter(c => c.is_active !== false).length,
        thulirva_inactive: thulirva.filter(c => c.is_active === false).length,
        kc_active: kc.filter(c => c.is_active !== false).length,
        kc_inactive: kc.filter(c => c.is_active === false).length
    };
}

async function fetchAllCategoriesWithCounts() {
    let categories = [];
    let usedDb = false;
    try {
        const dbResult = await pool.query(`
            SELECT c.*,
                   COALESCE((
                       SELECT COUNT(*)::int
                       FROM products p
                       WHERE COALESCE(p.status, 'active') <> 'deleted'
                         AND p.deleted_at IS NULL
                         AND (
                             p.category_id = c.id
                             OR LOWER(REPLACE(TRIM(COALESCE(p.category, '')), '_', ' ')) = LOWER(REPLACE(TRIM(COALESCE(c.name, '')), '_', ' '))
                             OR LOWER(REPLACE(TRIM(COALESCE(p.category, '')), '_', ' ')) = LOWER(REPLACE(TRIM(COALESCE(c.display_name, '')), '_', ' '))
                         )
                         AND COALESCE(NULLIF(LOWER(p.service_type), ''), 'daily_essentials') = COALESCE(NULLIF(LOWER(c.service_type), ''), 'daily_essentials')
                   ), 0) AS item_count
            FROM categories c
            ORDER BY COALESCE(c.display_order, c.id) ASC, c.id ASC
        `);
        if (dbResult.rows) {
            usedDb = true;
            categories = dbResult.rows.map(normalizeCategory);
        }
    } catch (_) {}

    if (!usedDb || !categories.length) {
        const localProds = [...loadLocalProducts()];
        const localCats = [...loadLocalCategories()];
        if (!localCats.some(c => String(c.service_type || "").toLowerCase() === MEAT_SERVICE)) {
            localCats.push(...KC_STARTER_CATEGORIES);
            if (!localProds.some(p => String(p.service_type || "").toLowerCase() === MEAT_SERVICE)) {
                localProds.push(...KC_STARTER_PRODUCTS);
            }
        }
        categories = localCats.map(c => {
            const norm = normalizeCategory(c);
            const count = localProds.filter(p =>
                p.status !== "deleted" && !p.deleted_at &&
                classifyProductService(p) === norm.service_type && (
                    (p.category_id !== undefined && Number(p.category_id) === Number(norm.id)) ||
                    String(p.category || "").toLowerCase().replace(/_/g, " ").trim() === norm.name.toLowerCase().replace(/_/g, " ").trim() ||
                    String(p.category || "").toLowerCase().replace(/_/g, " ").trim() === norm.displayName.toLowerCase().replace(/_/g, " ").trim()
                )
            ).length;
            norm.itemCount = count;
            norm.item_count = count;
            norm.product_count = count;
            return norm;
        });
    }
    return { categories, usedDb };
}

async function findDuplicateCategory({ serviceType, key, slug, name, excludeId = null }) {
    const k = sanitizeCategoryKey(key);
    const s = sanitizeCategorySlug(slug);
    const normSlugKey = sanitizeCategoryKey(slug);
    const n = String(name || "").trim().toLowerCase();
    const exc = excludeId !== null && excludeId !== undefined && Number.isFinite(Number(excludeId))
        ? parseInt(String(excludeId), 10)
        : null;

    try {
        const res = await pool.query(
            `SELECT id, name, display_name, category_key, slug, is_active, service_type
             FROM categories
             WHERE COALESCE(NULLIF(LOWER(service_type), ''), 'daily_essentials') = $1
               AND ($5::int IS NULL OR id <> $5)
               AND (
                   ($2 <> '' AND LOWER(REGEXP_REPLACE(TRIM(COALESCE(category_key, '')), '[^a-zA-Z0-9]+', '_', 'g')) = $2)
                   OR ($3 <> '' AND LOWER(COALESCE(slug, '')) = $3)
                   OR ($6 <> '' AND LOWER(REGEXP_REPLACE(TRIM(COALESCE(slug, '')), '[^a-zA-Z0-9]+', '_', 'g')) = $6)
                   OR ($4 <> '' AND LOWER(TRIM(COALESCE(name, ''))) = $4)
               )
             ORDER BY id ASC
             LIMIT 1`,
            [serviceType, k, s, n, exc, normSlugKey]
        );
        if (res.rows && res.rows.length > 0) return res.rows[0];
        // DB authoritative when query succeeds: do not shadow with stale local JSON
        return null;
    } catch (_) {}

    const local = loadLocalCategories();
    return local.find(c => {
        if (exc !== null && (Number(c.id) === exc || Number(c.category_id) === exc)) return false;
        if (classifyCategoryService(c) !== serviceType) return false;
        const ck = sanitizeCategoryKey(c.category_key || c.slug || c.name);
        const cs = sanitizeCategorySlug(c.slug || c.category_key || c.name);
        const cn = String(c.name || "").trim().toLowerCase();
        return (k && ck === k) || (s && cs === s) || (normSlugKey && ck === normSlugKey) || (n && cn === n);
    }) || null;
}

function buildDuplicateConflictResponse(dup, serviceType) {
    const statusText = dup.is_active === false ? "inactive/hidden" : "active";
    return {
        success: false,
        error: "DUPLICATE_CATEGORY_KEY",
        conflict: {
            id: Number(dup.id),
            name: dup.name,
            display_name: dup.display_name || dup.name,
            category_key: dup.category_key || sanitizeCategoryKey(dup.slug || dup.name),
            slug: dup.slug || sanitizeCategorySlug(dup.category_key || dup.name),
            is_active: dup.is_active !== false,
            service_type: dup.service_type || serviceType
        },
        message: `A ${serviceLabel(serviceType)} category already uses '${dup.category_key || dup.slug || dup.name}' (ID #${dup.id}, "${dup.display_name || dup.name}", ${statusText}).`
    };
}

async function countLinkedProducts(catId, catName, svc) {
    const cleanName = String(catName || "").trim();
    try {
        const r = await pool.query(
            `SELECT COUNT(*)::int AS cnt
             FROM products p
             WHERE COALESCE(p.status, 'active') <> 'deleted'
               AND p.deleted_at IS NULL
               AND COALESCE(NULLIF(LOWER(p.service_type), ''), 'daily_essentials') = $3
               AND (
                   p.category_id = $1
                   OR ($2 <> '' AND LOWER(REPLACE(TRIM(COALESCE(p.category, '')), '_', ' ')) = LOWER(REPLACE(TRIM($2), '_', ' ')))
               )`,
            [catId, cleanName, svc]
        );
        return Number(r.rows[0]?.cnt || 0);
    } catch (_) {
        const prods = loadLocalProducts();
        return prods.filter(p =>
            p.status !== "deleted" && !p.deleted_at &&
            classifyProductService(p) === svc && (
                Number(p.category_id) === Number(catId) ||
                (cleanName && String(p.category || "").toLowerCase().replace(/_/g, " ").trim() === cleanName.toLowerCase().replace(/_/g, " ").trim())
            )
        ).length;
    }
}

function setNoCache(res) {
    res.set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0");
    res.set("Pragma", "no-cache");
    res.set("Expires", "0");
    res.set("Surrogate-Control", "no-store");
}

function sortCategories(list, sortKey) {
    const copy = [...list];
    switch (String(sortKey || "order").toLowerCase()) {
        case "name":
        case "name_asc":
            copy.sort((a, b) => a.displayName.localeCompare(b.displayName) || a.id - b.id);
            break;
        case "name_desc":
            copy.sort((a, b) => b.displayName.localeCompare(a.displayName) || a.id - b.id);
            break;
        case "products":
        case "products_desc":
            copy.sort((a, b) => b.product_count - a.product_count || a.display_order - b.display_order);
            break;
        case "newest":
            copy.sort((a, b) => (Date.parse(b.updated_at) || 0) - (Date.parse(a.updated_at) || 0) || b.id - a.id);
            break;
        case "order":
        default:
            copy.sort((a, b) => a.display_order - b.display_order || a.id - b.id);
            break;
    }
    return copy;
}

/* =========================================================================
   PUBLIC & ADMIN CATEGORY LIST / STATS APIs
========================================================================= */

async function handleListCategories(req, res, isAdminEndpoint) {
    setNoCache(res);
    try {
        const { categories } = await fetchAllCategoriesWithCounts();
        const stats = buildStats(categories);

        const includeInactive = isAdminEndpoint && req.query.include_inactive !== "false";
        let filtered = includeInactive
            ? categories
            : categories.filter(c => c.is_active !== false);

        const rawSvc = req.query.service_type !== undefined ? req.query.service_type : req.query.serviceType;
        const targetSvc = isAdminEndpoint
            ? normalizeServiceType(rawSvc, "all", true)
            : normalizeServiceType(rawSvc, DAILY_SERVICE, true);
        if (targetSvc !== "all") {
            filtered = filtered.filter(c => c.service_type === targetSvc);
        }

        const statusFilter = String(req.query.status || "all").toLowerCase();
        if (statusFilter === "active") filtered = filtered.filter(c => c.is_active !== false);
        else if (statusFilter === "inactive" || statusFilter === "hidden") filtered = filtered.filter(c => c.is_active === false);

        const search = String(req.query.search || req.query.q || "").trim().toLowerCase();
        if (search) {
            filtered = filtered.filter(c =>
                c.name.toLowerCase().includes(search) ||
                c.displayName.toLowerCase().includes(search) ||
                c.category_key.toLowerCase().includes(search) ||
                c.slug.toLowerCase().includes(search) ||
                String(c.description || "").toLowerCase().includes(search)
            );
        }

        filtered = sortCategories(filtered, req.query.sort);

        const response = {
            success: true,
            total: filtered.length,
            service_type: targetSvc,
            categories: filtered
        };
        if (isAdminEndpoint) {
            response.stats = stats;
        }
        return res.json(response);
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
}

router.get("/admin/stats", authenticateToken, adminOnly, async (req, res) => {
    setNoCache(res);
    try {
        const { categories } = await fetchAllCategoriesWithCounts();
        return res.json({ success: true, stats: buildStats(categories) });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

router.get(["/", "/all", "/list"], async (req, res) => {
    const isAdminEndpoint = String(req.originalUrl || "").includes("/admin/");
    if (isAdminEndpoint) {
        return authenticateToken(req, res, () => adminOnly(req, res, () => handleListCategories(req, res, true)));
    }
    // Public endpoint: strictly active categories only (ignore ?all=true unless valid admin endpoint)
    return handleListCategories(req, res, false);
});

// GET SINGLE CATEGORY
router.get("/:id", async (req, res) => {
    setNoCache(res);
    const id = parseInt(req.params.id, 10);
    const key = req.params.id.toString().trim();
    const rawSvc = req.query.service_type !== undefined ? req.query.service_type : req.query.serviceType;
    const targetSvc = rawSvc !== undefined ? normalizeServiceType(rawSvc, null, false) : null;

    try {
        let category = null;
        try {
            const params = [isNaN(id) ? -1 : id, key];
            let sql = "SELECT * FROM categories WHERE (id=$1 OR slug=$2 OR category_key=$2 OR name ILIKE $2)";
            if (targetSvc) {
                params.push(targetSvc);
                sql += ` AND COALESCE(NULLIF(LOWER(service_type), ''), 'daily_essentials') = $3`;
            }
            sql += " LIMIT 1";
            const result = await pool.query(sql, params);
            if (result.rows.length > 0) {
                category = normalizeCategory(result.rows[0]);
            }
        } catch (_) {}

        if (!category) {
            const local = loadLocalCategories();
            const found = local.find(c => {
                const match = c.id === id || c.category_id === id || c.category_key === key || c.slug === key || String(c.name || "").toLowerCase() === key.toLowerCase();
                if (!match) return false;
                return !targetSvc || classifyCategoryService(c) === targetSvc;
            });
            if (found) category = normalizeCategory(found);
        }

        if (category) {
            return res.json({ success: true, category });
        }
        return res.status(404).json({ success: false, message: `Category not found for '${req.params.id}'` });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

/* =========================================================================
   ADMIN CATEGORY MANAGEMENT APIs (Create, Update, Delete, Upload)
========================================================================= */

// UPLOAD CATEGORY IMAGE (Admin Only)
router.post(["/upload", "/upload-image"], authenticateToken, adminOnly, uploadCategoryImage, (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({
                success: false,
                message: "No image file provided. Please choose a JPG, PNG, or WEBP file (Max 5MB)."
            });
        }

        const relativeUrl = `/uploads/categories/${req.file.filename}`;
        return res.json({
            success: true,
            message: "Category image uploaded successfully",
            image_url: relativeUrl,
            url: relativeUrl,
            filename: req.file.filename,
            original_name: req.file.originalname,
            size: req.file.size,
            mimetype: req.file.mimetype
        });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

// CREATE CATEGORY (Admin Only)
router.post(["/", "/create"], authenticateToken, adminOnly, async (req, res) => {
    try {
        const body = req.body || {};
        const name = (body.name || body.category_name || body.displayName || body.display_name || "").trim();
        if (!name) {
            return res.status(400).json({ success: false, error: "NAME_REQUIRED", message: "Category name is required." });
        }

        const rawSvc = body.service_type !== undefined ? body.service_type : body.serviceType;
        if (rawSvc === undefined || rawSvc === null || String(rawSvc).trim() === "") {
            return res.status(400).json({
                success: false,
                error: "SERVICE_TYPE_REQUIRED",
                message: "service_type is required (thulirva / daily_essentials or meat_seafood)."
            });
        }
        const catServiceType = normalizeServiceType(rawSvc, null, false);
        if (!catServiceType) {
            return res.status(400).json({
                success: false,
                error: "INVALID_SERVICE_TYPE",
                message: `Invalid service_type '${rawSvc}'. Use 'daily_essentials' (thulirva) or 'meat_seafood' (kc).`
            });
        }

        const displayName = (body.displayName || body.display_name || name).trim();
        const categoryKey = sanitizeCategoryKey(body.category_key || body.slug || name);
        const catSlug = sanitizeCategorySlug(body.slug || body.category_key || name);
        if (!categoryKey) {
            return res.status(400).json({ success: false, error: "INVALID_KEY", message: "A valid alphanumeric category key is required." });
        }

        // Duplicate prevention within the same service
        const dup = await findDuplicateCategory({
            serviceType: catServiceType,
            key: categoryKey,
            slug: catSlug,
            name
        });
        if (dup) {
            return res.status(409).json(buildDuplicateConflictResponse(dup, catServiceType));
        }

        const description = (body.category_description !== undefined ? body.category_description : body.description)?.toString().trim() || null;
        const icon = body.category_icon || body.emoji || (catServiceType === MEAT_SERVICE ? "🥩" : "🏷️");
        const orderNum = Math.max(0, parseInt(body.display_order, 10) || 1);
        const active = body.is_active !== undefined ? Boolean(body.is_active) : true;
        const now = new Date().toISOString();

        let incomingImg;
        if (body.category_image !== undefined) incomingImg = body.category_image;
        else if (body.image_web !== undefined) incomingImg = body.image_web;
        else if (body.image_url !== undefined) incomingImg = body.image_url;
        else if (body.image !== undefined) incomingImg = body.image;
        else if (body.website_image !== undefined) incomingImg = body.website_image;
        else if (body.mobile_image !== undefined) incomingImg = body.mobile_image;

        let savedImg = null;
        if (incomingImg !== undefined && incomingImg !== null && incomingImg.toString().trim().length > 0) {
            savedImg = saveBase64Image(incomingImg.toString().trim(), "cat");
        }

        let createdCategory = null;
        const catBanner = body.banner_image || null;
        const catThumb = body.thumbnail_image || savedImg || null;
        const catParentId = body.parent_id ? Number(body.parent_id) : null;

        try {
            const dbRes = await pool.query(
                `INSERT INTO categories (name, display_name, description, slug, category_key, image, website_image, mobile_image, category_image, emoji, category_icon, display_order, is_active, service_type, banner_image, thumbnail_image, icon, parent_id, version, updated_at)
                 VALUES ($1, $2, $3, $4, $5, $6, $6, $6, $6, $7, $7, $8, $9, $10, $11, $12, $7, $13, 1, NOW())
                 RETURNING *`,
                [name, displayName, description, catSlug, categoryKey, savedImg, icon, orderNum, active, catServiceType, catBanner, catThumb, catParentId]
            );
            if (dbRes.rows && dbRes.rows.length > 0) {
                createdCategory = normalizeCategory({ ...dbRes.rows[0], item_count: 0 });
            }
        } catch (_) {
            try {
                const dbRes = await pool.query(
                    `INSERT INTO categories (name, display_name, description, image, website_image, mobile_image, emoji, display_order, is_active, service_type)
                     VALUES ($1, $2, $3, $4, $4, $4, $5, $6, $7, $8)
                     RETURNING *`,
                    [name, displayName, description, savedImg, icon, orderNum, active, catServiceType]
                );
                if (dbRes.rows && dbRes.rows.length > 0) {
                    createdCategory = normalizeCategory({ ...dbRes.rows[0], category_key: categoryKey, slug: catSlug, item_count: 0 });
                }
            } catch (err2) {
                console.warn("[CREATE CATEGORY DB FALLBACK]", err2.message);
            }
        }

        const local = loadLocalCategories();
        const nextId = createdCategory ? createdCategory.id : (local.length ? Math.max(...local.map(c => Number(c.id || 0))) + 1 : 1);

        if (!createdCategory) {
            createdCategory = normalizeCategory({
                id: nextId,
                category_id: nextId,
                category_key: categoryKey,
                name,
                category_name: name,
                displayName,
                display_name: displayName,
                slug: catSlug,
                description,
                category_description: description,
                image: savedImg,
                category_image: savedImg,
                website_image: savedImg,
                mobile_image: savedImg,
                appImage: savedImg,
                emoji: icon,
                category_icon: icon,
                service_type: catServiceType,
                display_order: orderNum,
                is_active: active,
                updated_at: now,
                item_count: 0
            });
        }

        const existingLocalIdx = local.findIndex(c => Number(c.id) === Number(createdCategory.id));
        if (existingLocalIdx !== -1) local[existingLocalIdx] = createdCategory;
        else local.push(createdCategory);
        local.sort((a, b) => a.display_order - b.display_order || a.id - b.id);
        saveLocalCategories(local);

        // Explicitly clear any prior tombstone ONLY when an admin intentionally recreates this category
        try {
            await pool.query(
                `DELETE FROM deleted_category_tombstones
                 WHERE service_type = $1 AND LOWER(category_key) IN (LOWER($2), LOWER($3))`,
                [catServiceType, categoryKey, catSlug]
            );
        } catch (_) {}

        try { require("../services/catalogSyncService").bumpCatalogVersion(catServiceType, "category", "created", createdCategory.id); } catch (_) {}
        broadcastCategoryUpdate(req, { action: "create", service_type: catServiceType, category: createdCategory });

        return res.status(201).json({
            success: true,
            message: `${serviceLabel(catServiceType)} category created successfully.`,
            category: createdCategory
        });
    } catch (err) {
        if (err && err.code === "23505") {
            return res.status(409).json({
                success: false,
                error: "DUPLICATE_CATEGORY_KEY",
                message: "A category with this normalized key or slug already exists in this service."
            });
        }
        return res.status(500).json({ success: false, message: err.message });
    }
});

// UPDATE CATEGORY (Admin Only — service_type is immutable!)
router.put(["/:id", "/update/:id"], authenticateToken, adminOnly, async (req, res) => {
    try {
        const id = parseInt(req.params.id, 10);
        if (isNaN(id)) return res.status(400).json({ success: false, message: "Invalid category ID." });
        const body = req.body || {};
        const now = new Date().toISOString();

        // Lookup DB FIRST (single source of truth)
        let existing = null;
        try {
            const dbLookup = await pool.query("SELECT * FROM categories WHERE id = $1 LIMIT 1", [id]);
            if (dbLookup.rows && dbLookup.rows.length > 0) {
                existing = normalizeCategory(dbLookup.rows[0]);
            }
        } catch (_) {}

        const local = loadLocalCategories();
        const idx = local.findIndex(c => Number(c.id) === id || Number(c.category_id) === id);
        if (!existing && idx !== -1) {
            existing = normalizeCategory(local[idx]);
        }

        if (!existing) {
            return res.status(404).json({ success: false, message: `Category #${id} not found.` });
        }

        // Prevent changing service_type on edit
        const rawIncomingSvc = body.service_type !== undefined ? body.service_type : body.serviceType;
        if (rawIncomingSvc !== undefined && rawIncomingSvc !== null && String(rawIncomingSvc).trim() !== "") {
            const requestedSvc = normalizeServiceType(rawIncomingSvc, null, false);
            if (!requestedSvc) {
                return res.status(400).json({
                    success: false,
                    error: "INVALID_SERVICE_TYPE",
                    message: `Invalid service_type '${rawIncomingSvc}'.`
                });
            }
            if (requestedSvc !== existing.service_type) {
                return res.status(403).json({
                    success: false,
                    error: "SERVICE_CHANGE_FORBIDDEN",
                    message: `Cannot move a ${serviceLabel(existing.service_type)} category to ${serviceLabel(requestedSvc)}.`
                });
            }
        }
        const lockedSvc = existing.service_type;

        let updatedDescription = existing.description;
        if (body.category_description !== undefined) {
            const raw = body.category_description;
            updatedDescription = (raw !== null && raw !== undefined && raw.toString().trim().length > 0) ? raw.toString().trim() : null;
        } else if (body.description !== undefined) {
            const raw = body.description;
            updatedDescription = (raw !== null && raw !== undefined && raw.toString().trim().length > 0) ? raw.toString().trim() : null;
        }

        const updatedName = (body.name || body.category_name || existing.name).trim();
        const updatedDisplayName = (body.displayName || body.display_name || body.name || existing.displayName || existing.name).trim();
        const updatedKey = sanitizeCategoryKey(body.category_key || body.slug || existing.category_key || existing.slug || updatedName);
        const updatedSlug = sanitizeCategorySlug(body.slug || body.category_key || existing.slug || updatedKey || updatedName);
        const updatedOrder = body.display_order !== undefined ? Math.max(0, parseInt(body.display_order, 10) || 0) : existing.display_order;
        const updatedActive = body.is_active !== undefined ? Boolean(body.is_active) : existing.is_active;
        const updatedIcon = body.category_icon || body.emoji || existing.category_icon || existing.emoji || (lockedSvc === MEAT_SERVICE ? "🥩" : "🥛");

        // Skip duplicate lookup when editing a category without changing its own name/key/slug
        const unchangedName = updatedName.toLowerCase() === String(existing.name || "").trim().toLowerCase();
        const unchangedKey = updatedKey === sanitizeCategoryKey(existing.category_key || existing.slug || existing.name);
        const unchangedSlug = updatedSlug === sanitizeCategorySlug(existing.slug || existing.category_key || existing.name);
        if (!(unchangedName && unchangedKey && unchangedSlug)) {
            const dup = await findDuplicateCategory({
                serviceType: lockedSvc,
                key: updatedKey,
                slug: updatedSlug,
                name: updatedName,
                excludeId: id
            });
            if (dup) {
                return res.status(409).json(buildDuplicateConflictResponse(dup, lockedSvc));
            }
        }

        const prevWebImg = existing.raw_image || existing.website_image || existing.image;
        const prevMobImg = existing.raw_image || existing.mobile_image || existing.category_image;

        let incomingImg;
        if (body.category_image !== undefined) incomingImg = body.category_image;
        else if (body.image_web !== undefined) incomingImg = body.image_web;
        else if (body.image_url !== undefined) incomingImg = body.image_url;
        else if (body.image !== undefined) incomingImg = body.image;
        else if (body.mobile_image !== undefined) incomingImg = body.mobile_image;
        else if (body.website_image !== undefined) incomingImg = body.website_image;

        let finalImage = existing.raw_image || null;
        if (incomingImg !== undefined) {
            if (incomingImg === null || (typeof incomingImg === "string" && incomingImg.trim().length === 0)) {
                finalImage = null;
            } else {
                const cleaned = saveBase64Image(incomingImg.toString().trim(), "cat");
                finalImage = cleaned ? cleaned.split("?")[0] : null;
            }
        }

        const updatedBanner = body.banner_image !== undefined ? (body.banner_image || null) : (existing.banner_image || null);
        const updatedThumb = body.thumbnail_image !== undefined ? (body.thumbnail_image || null) : (finalImage || null);
        const updatedParentId = body.parent_id !== undefined ? (body.parent_id ? Number(body.parent_id) : null) : (existing.parent_id || null);

        try {
            await pool.query(
                `UPDATE categories
                 SET name = $1,
                     display_name = $2,
                     description = $3,
                     slug = $4,
                     category_key = $5,
                     image = $6,
                     website_image = $6,
                     mobile_image = $6,
                     category_image = $6,
                     emoji = $7,
                     category_icon = $7,
                     display_order = $8,
                     is_active = $9,
                     banner_image = $10,
                     thumbnail_image = $11,
                     icon = $7,
                     parent_id = $12,
                     version = COALESCE(version, 1) + 1,
                     updated_at = NOW()
                 WHERE id = $13`,
                [updatedName, updatedDisplayName, updatedDescription, updatedSlug, updatedKey, finalImage, updatedIcon, updatedOrder, updatedActive, updatedBanner, updatedThumb, updatedParentId, id]
            );
        } catch (_) {
            try {
                await pool.query(
                    `UPDATE categories
                     SET name = $1,
                         display_name = $2,
                         description = $3,
                         image = $4,
                         website_image = $4,
                         mobile_image = $4,
                         emoji = $5,
                         display_order = $6,
                         is_active = $7
                     WHERE id = $8`,
                    [updatedName, updatedDisplayName, updatedDescription, finalImage, updatedIcon, updatedOrder, updatedActive, id]
                );
            } catch (err2) {
                console.warn("[UPDATE CATEGORY DB WARN]", err2.message);
            }
        }

        const itemCount = await countLinkedProducts(id, updatedName, lockedSvc);
        const updatedNormalized = normalizeCategory({
            ...existing,
            id,
            category_id: id,
            name: updatedName,
            category_name: updatedName,
            displayName: updatedDisplayName,
            display_name: updatedDisplayName,
            category_key: updatedKey,
            slug: updatedSlug,
            description: updatedDescription,
            category_description: updatedDescription,
            image: finalImage,
            category_image: finalImage,
            website_image: finalImage,
            mobile_image: finalImage,
            appImage: finalImage,
            emoji: updatedIcon,
            category_icon: updatedIcon,
            service_type: lockedSvc,
            display_order: updatedOrder,
            is_active: updatedActive,
            parent_id: updatedParentId,
            updated_at: now,
            item_count: itemCount
        });

        if (idx !== -1) local[idx] = updatedNormalized;
        else local.push(updatedNormalized);
        local.sort((a, b) => a.display_order - b.display_order || a.id - b.id);
        saveLocalCategories(local);

        if (prevWebImg && prevWebImg !== finalImage) cleanupOldCategoryImage(prevWebImg, finalImage, id);
        if (prevMobImg && prevMobImg !== finalImage && prevMobImg !== prevWebImg) cleanupOldCategoryImage(prevMobImg, finalImage, id);

        try { require("../services/catalogSyncService").bumpCatalogVersion(lockedSvc, "category", "updated", id); } catch (_) {}
        broadcastCategoryUpdate(req, { action: "update", service_type: lockedSvc, category: updatedNormalized });

        return res.json({
            success: true,
            message: "Category updated successfully.",
            category: updatedNormalized
        });
    } catch (err) {
        if (err && err.code === "23505") {
            return res.status(409).json({
                success: false,
                error: "DUPLICATE_CATEGORY_KEY",
                message: "Another category in this service already uses this normalized key or slug."
            });
        }
        return res.status(500).json({ success: false, message: err.message });
    }
});

// DELETE CATEGORY IMAGE ONLY (Keeps category record intact)
router.delete("/:id/image", authenticateToken, adminOnly, async (req, res) => {
    try {
        const id = parseInt(req.params.id, 10);
        if (isNaN(id)) return res.status(400).json({ success: false, message: "Invalid category ID." });
        const cur = await pool.query(
            "SELECT id, image, category_image, service_type FROM categories WHERE id = $1 LIMIT 1",
            [id]
        );
        if (!cur.rows[0]) return res.status(404).json({ success: false, message: "Category not found." });
        const row = cur.rows[0];
        const oldImg = row.category_image || row.image || null;
        await pool.query(
            `UPDATE categories
             SET image = NULL, category_image = NULL, website_image = NULL, mobile_image = NULL, version = COALESCE(version, 1) + 1, updated_at = CURRENT_TIMESTAMP
             WHERE id = $1`,
            [id]
        );
        const local = loadLocalCategories();
        const lIdx = local.findIndex(c => Number(c.id) === id || Number(c.category_id) === id);
        if (lIdx !== -1) {
            local[lIdx] = { ...local[lIdx], image: null, category_image: null, website_image: null, mobile_image: null, appImage: null, raw_image: null, updated_at: new Date().toISOString() };
            saveLocalCategories(local);
        }
        if (oldImg && oldImg.includes("/uploads/categories/")) {
            cleanupOldCategoryImage(oldImg, null, id);
        }
        const svc = classifyCategoryService(row);
        try { require("../services/catalogSyncService").bumpCatalogVersion(svc, "category", "image_removed", id, { image: null }); } catch (_) {}
        broadcastCategoryUpdate(req, { action: "update", service_type: svc, id, image: null });
        return res.json({ success: true, message: "Category image removed.", id });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

// DELETE CATEGORY (Admin Only — NEVER silently deletes associated products!)
router.delete("/:id", authenticateToken, adminOnly, async (req, res) => {
    try {
        const id = parseInt(req.params.id, 10);
        if (isNaN(id)) return res.status(400).json({ success: false, message: "Invalid category ID." });

        const detachRequested = req.query.detach === "true" || req.body?.detach === true;
        let existing = null;
        try {
            const cRes = await pool.query("SELECT * FROM categories WHERE id = $1 LIMIT 1", [id]);
            if (cRes.rows[0]) existing = normalizeCategory(cRes.rows[0]);
        } catch (_) {}

        const local = loadLocalCategories();
        const localMatch = local.find(c => Number(c.id) === id || Number(c.category_id) === id) || null;
        if (!existing && localMatch) existing = normalizeCategory(localMatch);

        if (!existing) {
            return res.status(404).json({ success: false, message: `Category #${id} not found.` });
        }

        const rawSvc = req.query.service_type !== undefined ? req.query.service_type : req.body?.service_type;
        if (rawSvc !== undefined && String(rawSvc).trim() !== "") {
            const reqSvc = normalizeServiceType(rawSvc, null, false);
            if (reqSvc && reqSvc !== existing.service_type) {
                return res.status(403).json({
                    success: false,
                    error: "SERVICE_MISMATCH",
                    message: `Category #${id} belongs to ${serviceLabel(existing.service_type)}, not ${serviceLabel(reqSvc)}.`
                });
            }
        }

        const linkedCount = await countLinkedProducts(id, existing.name, existing.service_type);
        if (linkedCount > 0 && !detachRequested) {
            return res.status(409).json({
                success: false,
                error: "CATEGORY_HAS_PRODUCTS",
                product_count: linkedCount,
                message: `Cannot delete "${existing.displayName}" because ${linkedCount} product(s) belong to it. Deactivate the category to hide it safely, or explicitly unlink products first.`
            });
        }

        if (linkedCount > 0 && detachRequested) {
            // Safely unlink products WITHOUT deleting them
            try {
                await pool.query(
                    `UPDATE products
                     SET category_id = NULL, updated_at = CURRENT_TIMESTAMP
                     WHERE category_id = $1
                       AND COALESCE(NULLIF(LOWER(service_type), ''), 'daily_essentials') = $2`,
                    [id, existing.service_type]
                );
            } catch (_) {}
            try {
                if (fs.existsSync(PRODUCTS_FILE)) {
                    const prods = JSON.parse(fs.readFileSync(PRODUCTS_FILE, "utf-8"));
                    let changed = false;
                    const nextProds = prods.map(p => {
                        if (Number(p.category_id) === id && classifyProductService(p) === existing.service_type) {
                            changed = true;
                            return { ...p, category_id: null };
                        }
                        return p;
                    });
                    if (changed) fs.writeFileSync(PRODUCTS_FILE, JSON.stringify(nextProds, null, 2), "utf-8");
                }
            } catch (_) {}
        }

        try {
            await pool.query("DELETE FROM categories WHERE id = $1", [id]);
        } catch (dbErr) {
            return res.status(500).json({ success: false, message: "Database error while deleting category: " + dbErr.message });
        }

        // Persist tombstone so startup seeders / deployments never resurrect this deleted category
        try {
            const adminActor = req.user ? (req.user.email || req.user.name || "admin") : "admin";
            const tKey = sanitizeCategoryKey(existing.category_key || existing.slug || existing.name);
            if (tKey) {
                await pool.query(
                    `INSERT INTO deleted_category_tombstones (category_key, name, service_type, deleted_by, reason)
                     VALUES ($1, $2, $3, $4, 'Deleted via Admin Category Management')
                     ON CONFLICT (category_key, service_type)
                     DO UPDATE SET name = EXCLUDED.name, deleted_by = EXCLUDED.deleted_by, deleted_at = CURRENT_TIMESTAMP`,
                    [tKey, existing.name, existing.service_type, adminActor]
                );
            }
        } catch (_) {}

        const updatedLocal = local.filter(c => Number(c.id) !== id && Number(c.category_id) !== id);
        saveLocalCategories(updatedLocal);

        const img1 = existing.raw_image || existing.website_image || existing.image;
        if (img1) cleanupOldCategoryImage(img1, null, id);

        try { require("../services/catalogSyncService").bumpCatalogVersion(existing.service_type, "category", "deleted", id); } catch (_) {}
        broadcastCategoryUpdate(req, { action: "delete", service_type: existing.service_type, id, unlinked_products: linkedCount });

        return res.json({
            success: true,
            message: linkedCount > 0
                ? `Category deleted. ${linkedCount} product(s) were preserved and unlinked safely.`
                : "Category deleted successfully.",
            unlinked_products: linkedCount
        });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

module.exports = router;
