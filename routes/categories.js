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

function saveBase64Image(image, prefix = "cat") {
    if (!image || typeof image !== "string") return image;
    if (image.startsWith("data:image/")) {
        try {
            const matches = image.match(/^data:image\/([a-zA-Z0-9\+\-\.]+);base64,(.+)$/);
            if (matches) {
                const ext = matches[1].includes("jpeg") ? "jpg" : (matches[1].includes("png") ? "png" : "jpg");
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
    if (newPath && oldPath === newPath) return; // Same image, do not delete
    // Only cleanup files within /uploads/categories/
    if (!oldPath.includes("/uploads/categories/")) return;

    try {
        const rawFile = oldPath.split("?")[0];
        const filename = path.basename(rawFile);
        // Prevent directory traversal or deleting non-category files
        if (!filename || filename.includes("..") || filename.includes("/") || filename.includes("\\")) return;

        // Check if any other category in local database still references this filename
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
    const catKey = (r.category_key || r.slug || catName.toLowerCase().replace(/[^a-z0-9]/g, "_")).trim();
    
    // Description must be exactly what is stored, or null if empty/deleted
    let desc = r.category_description !== undefined ? r.category_description : r.description;
    if (desc !== null && desc !== undefined) {
        desc = desc.toString().trim();
        if (desc.length === 0) desc = null;
    } else {
        desc = null;
    }

    // Determine normalized image path:
    // If an image was set, return its exact path.
    // If explicitly null or empty string, return null.
    let rawImg = r.category_image !== undefined ? r.category_image : (r.image !== undefined ? r.image : (r.website_image !== undefined ? r.website_image : r.mobile_image));
    let imgPath = null;
    if (rawImg !== null && rawImg !== undefined) {
        imgPath = rawImg.toString().trim();
        if (imgPath.length === 0) imgPath = null;
    }

    const catIcon = r.category_icon || r.emoji || "🥛";
    const isActive = r.is_active !== undefined ? Boolean(r.is_active) : (r.status !== 'inactive');
    const displayOrder = Number(r.display_order ?? r.id ?? 1);
    const updatedAt = r.updated_at || new Date().toISOString();
    const imgVer = Date.parse(updatedAt) || Number(r.version || 1) || 1;
    const versionedImg = imgPath && !imgPath.startsWith("data:")
        ? `${imgPath.split("?")[0]}?v=${encodeURIComponent(String(imgVer))}`
        : imgPath;
    const itemCount = Number(r.itemCount || r.item_count || 0);

    return {
        id: catId,
        category_id: catId,
        category_key: catKey,
        name: catName,
        category_name: catName,
        displayName: dispName,
        display_name: dispName,
        slug: catKey,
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
        service_type: classifyCategoryService(r),
        is_active: isActive,
        display_order: displayOrder,
        updated_at: updatedAt,
        itemCount: itemCount
    };
}

/* =========================================================================
   PUBLIC / CUSTOMER CATEGORIES APIs
========================================================================= */

// GET ALL CATEGORIES
router.get(["/", "/all", "/list"], async (req, res) => {
    res.set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0");
    res.set("Pragma", "no-cache");
    res.set("Expires", "0");
    res.set("Surrogate-Control", "no-store");

    try {
        let categories = [];
        try {
            const dbResult = await pool.query(`
                SELECT c.*,
                       COALESCE((
                           SELECT COUNT(*)::int
                           FROM products p
                           WHERE COALESCE(p.status, 'active') = 'active'
                             AND p.deleted_at IS NULL
                             AND p.is_active IS NOT FALSE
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
            if (dbResult.rows && dbResult.rows.length > 0) {
                categories = dbResult.rows.map(normalizeCategory);
            }
        } catch (_) {}

        if (!categories.length) {
            const localProds = [...loadLocalProducts()];
            const localCats = [...loadLocalCategories()];
            if (!localCats.some(c => String(c.service_type || "").toLowerCase() === "meat_seafood")) {
                localCats.push(...KC_STARTER_CATEGORIES);
                if (!localProds.some(p => String(p.service_type || "").toLowerCase() === "meat_seafood")) {
                    localProds.push(...KC_STARTER_PRODUCTS);
                }
            }
            categories = localCats.map(c => {
                const norm = normalizeCategory(c);
                const count = localProds.filter(p =>
                    (p.status === "active" || !p.status) && p.is_active !== false &&
                    classifyProductService(p) === norm.service_type && (
                        (p.category_id !== undefined && Number(p.category_id) === Number(norm.id)) ||
                        String(p.category || "").toLowerCase().replace(/_/g, " ").trim() === norm.name.toLowerCase().replace(/_/g, " ").trim() ||
                        String(p.category || "").toLowerCase().replace(/_/g, " ").trim() === norm.displayName.toLowerCase().replace(/_/g, " ").trim()
                    )
                ).length;
                norm.itemCount = count;
                return norm;
            });
        }

        // Public filter: only return active categories unless explicitly requested with ?all=true
        const isAdminEndpoint = String(req.originalUrl || "").includes("/admin/");
        const includeInactive = isAdminEndpoint || req.query.all === "true" || req.query.include_inactive === "true";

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

        // Ensure sorted by display_order ASC
        filtered.sort((a, b) => a.display_order - b.display_order || a.id - b.id);

        return res.json({
            success: true,
            total: filtered.length,
            categories: filtered
        });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

// GET SINGLE CATEGORY
router.get("/:id", async (req, res) => {
    res.set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0");
    res.set("Pragma", "no-cache");
    res.set("Expires", "0");
    res.set("Surrogate-Control", "no-store");
    const id = parseInt(req.params.id, 10);
    const key = req.params.id.toString().trim();

    try {
        let category = null;
        try {
            const result = await pool.query(
                "SELECT * FROM categories WHERE id=$1 OR slug=$2 OR name ILIKE $2 LIMIT 1",
                [isNaN(id) ? -1 : id, key]
            );
            if (result.rows.length > 0) {
                category = normalizeCategory(result.rows[0]);
            }
        } catch (_) {}

        if (!category) {
            const local = loadLocalCategories();
            const found = local.find(c => c.id === id || c.category_id === id || c.category_key === key || c.name === key);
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
            return res.status(400).json({ success: false, message: "Category name is required" });
        }

        const displayName = (body.displayName || body.display_name || name).trim();
        const categoryKey = (body.category_key || body.slug || name.toLowerCase().replace(/[^a-z0-9]/g, "_")).trim();
        const description = (body.category_description !== undefined ? body.category_description : body.description)?.toString().trim() || null;
        const icon = body.category_icon || body.emoji || "🏷️";
        const orderNum = parseInt(body.display_order, 10) || 1;
        const active = body.is_active !== undefined ? Boolean(body.is_active) : true;
        const now = new Date().toISOString();

        let incomingImg = undefined;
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
        const savedWebImg = savedImg;
        const savedMobImg = savedImg;

        let createdCategory = null;

        // 1. Try DB insertion (persisting service_type + extended metadata!)
        const catServiceType = normalizeServiceType(req.body.service_type || req.body.serviceType || "daily_essentials", "daily_essentials", false);
        const catSlug = String(req.body.slug || categoryKey || name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
        const catBanner = req.body.banner_image || null;
        const catThumb = req.body.thumbnail_image || savedMobImg || null;
        const catParentId = req.body.parent_id ? Number(req.body.parent_id) : null;
        try {
            const dbRes = await pool.query(
                `INSERT INTO categories (name, display_name, description, slug, category_key, image, website_image, mobile_image, category_image, emoji, category_icon, display_order, is_active, service_type, banner_image, thumbnail_image, icon, parent_id, version, updated_at)
                 VALUES ($1, $2, $3, $4, $5, $6, $6, $7, $7, $8, $8, $9, $10, $11, $12, $13, $8, $14, 1, NOW())
                 RETURNING *`,
                [name, displayName, description, catSlug, categoryKey, savedWebImg, savedMobImg, icon, orderNum, active, catServiceType, catBanner, catThumb, catParentId]
            );
            if (dbRes.rows && dbRes.rows.length > 0) {
                createdCategory = normalizeCategory(dbRes.rows[0]);
            }
        } catch (dbErr) {
            try {
                const dbRes = await pool.query(
                    `INSERT INTO categories (name, display_name, description, image, website_image, mobile_image, emoji, display_order, is_active, service_type)
                     VALUES ($1, $2, $3, $4, $4, $5, $6, $7, $8, $9)
                     RETURNING *`,
                    [name, displayName, description, savedWebImg, savedMobImg, icon, orderNum, active, catServiceType]
                );
                if (dbRes.rows && dbRes.rows.length > 0) {
                    createdCategory = normalizeCategory(dbRes.rows[0]);
                }
            } catch (_) {}
        }
        try { require("../services/catalogSyncService").bumpCatalogVersion(catServiceType, "category", "created", createdCategory?.id || null); } catch (_) {}

        // 2. Persist to disk categories.json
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
                slug: categoryKey,
                description,
                category_description: description,
                image: savedWebImg,
                category_image: savedMobImg,
                website_image: savedWebImg,
                mobile_image: savedMobImg,
                appImage: savedMobImg,
                emoji: icon,
                category_icon: icon,
                display_order: orderNum,
                is_active: active,
                updated_at: now,
                itemCount: 0
            });
        }

        local.push(createdCategory);
        local.sort((a, b) => a.display_order - b.display_order || a.id - b.id);
        saveLocalCategories(local);

        broadcastCategoryUpdate(req, { action: "create", category: createdCategory });

        return res.json({
            success: true,
            message: "Category created successfully",
            category: createdCategory
        });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

// UPDATE CATEGORY (Admin Only)
router.put(["/:id", "/update/:id"], authenticateToken, adminOnly, async (req, res) => {
    try {
        const id = parseInt(req.params.id, 10);
        const body = req.body || {};
        const now = new Date().toISOString();

        const local = loadLocalCategories();
        let idx = local.findIndex(c => Number(c.id) === id || Number(c.category_id) === id);
        let existing = idx !== -1 ? local[idx] : null;

        if (!existing) {
            try {
                const dbLookup = await pool.query("SELECT * FROM categories WHERE id = $1 LIMIT 1", [id]);
                if (dbLookup.rows && dbLookup.rows.length > 0) {
                    existing = normalizeCategory(dbLookup.rows[0]);
                }
            } catch (_) {}
        }

        if (!existing) {
            return res.status(404).json({ success: false, message: `Category #${id} not found.` });
        }

        // Process fields explicitly so empty string ("") properly clears the description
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
        const updatedKey = (body.category_key || body.slug || existing.category_key || existing.slug || updatedName.toLowerCase().replace(/[^a-z0-9]/g, "_")).trim();
        const updatedOrder = body.display_order !== undefined ? parseInt(body.display_order, 10) : existing.display_order;
        const updatedActive = body.is_active !== undefined ? Boolean(body.is_active) : existing.is_active;
        const updatedIcon = body.category_icon || body.emoji || existing.category_icon || existing.emoji || "🥛";

        const prevWebImg = existing.website_image || existing.image;
        const prevMobImg = existing.mobile_image || existing.appImage || existing.category_image;

        // Image Handling: prioritize explicit image fields, honor clearing
        let incomingImg = undefined;
        if (body.category_image !== undefined) incomingImg = body.category_image;
        else if (body.image_web !== undefined) incomingImg = body.image_web;
        else if (body.image_url !== undefined) incomingImg = body.image_url;
        else if (body.image !== undefined) incomingImg = body.image;
        else if (body.mobile_image !== undefined) incomingImg = body.mobile_image;
        else if (body.website_image !== undefined) incomingImg = body.website_image;

        let finalImage = existing.category_image || existing.website_image || existing.image || null;

        if (incomingImg !== undefined) {
            if (incomingImg === null || (typeof incomingImg === "string" && incomingImg.trim().length === 0)) {
                finalImage = null; // Image explicitly removed
            } else {
                finalImage = saveBase64Image(incomingImg.toString().trim(), "cat");
            }
        }

        const savedWebImg = finalImage;
        const savedMobImg = finalImage;

        // 1. Try DB update (persisting service_type + extended metadata + monotonic version!)
        const updatedSvc = normalizeServiceType(req.body.service_type || req.body.serviceType || existing.service_type || "daily_essentials", "daily_essentials", false);
        const updatedSlug = String(req.body.slug || existing.slug || updatedKey || updatedName).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
        const updatedBanner = req.body.banner_image !== undefined ? (req.body.banner_image || null) : (existing.banner_image || null);
        const updatedThumb = req.body.thumbnail_image !== undefined ? (req.body.thumbnail_image || null) : (existing.thumbnail_image || savedMobImg || null);
        const updatedParentId = req.body.parent_id !== undefined ? (req.body.parent_id ? Number(req.body.parent_id) : null) : (existing.parent_id || null);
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
                     mobile_image = $7,
                     category_image = $7,
                     emoji = $8,
                     category_icon = $8,
                     display_order = $9,
                     is_active = $10,
                     service_type = $11,
                     banner_image = $12,
                     thumbnail_image = $13,
                     icon = $8,
                     parent_id = $14,
                     version = COALESCE(version, 1) + 1,
                     updated_at = NOW()
                 WHERE id = $15`,
                [updatedName, updatedDisplayName, updatedDescription, updatedSlug, updatedKey, savedWebImg, savedMobImg, updatedIcon, updatedOrder, updatedActive, updatedSvc, updatedBanner, updatedThumb, updatedParentId, id]
            );
        } catch (dbErr) {
            try {
                await pool.query(
                    `UPDATE categories
                     SET name = $1,
                         display_name = $2,
                         description = $3,
                         image = $4,
                         website_image = $4,
                         mobile_image = $5,
                         emoji = $6,
                         display_order = $7,
                         is_active = $8,
                         service_type = $9
                     WHERE id = $10`,
                    [updatedName, updatedDisplayName, updatedDescription, savedWebImg, savedMobImg, updatedIcon, updatedOrder, updatedActive, updatedSvc, id]
                );
            } catch (_) {}
        }
        try { require("../services/catalogSyncService").bumpCatalogVersion(updatedSvc, "category", "updated", id); } catch (_) {}

        // 2. Persist to disk
        const updatedNormalized = normalizeCategory({
            ...existing,
            id,
            category_id: id,
            name: updatedName,
            category_name: updatedName,
            displayName: updatedDisplayName,
            display_name: updatedDisplayName,
            category_key: updatedKey,
            slug: updatedKey,
            description: updatedDescription,
            category_description: updatedDescription,
            image: savedWebImg,
            category_image: savedMobImg,
            website_image: savedWebImg,
            mobile_image: savedMobImg,
            appImage: savedMobImg,
            emoji: updatedIcon,
            category_icon: updatedIcon,
            display_order: updatedOrder,
            is_active: updatedActive,
            updated_at: now
        });

        if (idx !== -1) {
            local[idx] = updatedNormalized;
        } else {
            local.push(updatedNormalized);
        }

        local.sort((a, b) => a.display_order - b.display_order || a.id - b.id);
        saveLocalCategories(local);

        // Cleanup orphaned category image files if replaced or removed
        if (prevWebImg && prevWebImg !== savedWebImg && prevWebImg !== savedMobImg) {
            cleanupOldCategoryImage(prevWebImg, savedWebImg);
        }
        if (prevMobImg && prevMobImg !== savedMobImg && prevMobImg !== savedWebImg && prevMobImg !== prevWebImg) {
            cleanupOldCategoryImage(prevMobImg, savedMobImg);
        }

        broadcastCategoryUpdate(req, { action: "update", category: updatedNormalized });

        return res.json({
            success: true,
            message: "Category updated successfully",
            category: updatedNormalized
        });
    } catch (err) {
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
             SET image = NULL, category_image = NULL, website_image = NULL, mobile_image = NULL, updated_at = CURRENT_TIMESTAMP
             WHERE id = $1`,
            [id]
        );
        if (oldImg && oldImg.includes("/uploads/categories/")) {
            deleteOldImageIfOrphaned(oldImg, null, id);
        }
        try { require("../services/catalogSyncService").bumpCatalogVersion(row.service_type || "daily_essentials", "category", "image_removed", id, { image: null }); } catch (_) {}
        return res.json({ success: true, message: "Category image removed.", id });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

// DELETE CATEGORY (Admin Only — cascade-deletes all products under that category)
router.delete("/:id", authenticateToken, adminOnly, async (req, res) => {
    try {
        const id = parseInt(req.params.id, 10);
        const local = loadLocalCategories();
        const toDelete = local.find(c => Number(c.id) === id || Number(c.category_id) === id) || null;
        let catName = toDelete ? (toDelete.name || toDelete.display_name || "") : "";

        try {
            if (!catName) {
                const cRes = await pool.query("SELECT name FROM categories WHERE id = $1 LIMIT 1", [id]);
                if (cRes.rows[0]) catName = cRes.rows[0].name || "";
            }

            // Find all products under this category in DB
            const pRows = await pool.query(
                "SELECT id FROM products WHERE category_id = $1 OR ($2 <> '' AND LOWER(COALESCE(category, '')) = LOWER($2))",
                [id, catName]
            ).catch(() => ({ rows: [] }));

            for (const pr of (pRows.rows || [])) {
                try {
                    await pool.query("DELETE FROM product_variants WHERE product_id = $1", [pr.id]).catch(() => {});
                    await pool.query("DELETE FROM products WHERE id = $1", [pr.id]);
                } catch (_) {
                    // If product is referenced by historical order_items/subscriptions, detach & soft-delete it so category can still be deleted
                    await pool.query(
                        "UPDATE products SET category_id = NULL, category = NULL, status = 'deleted', is_active = false, updated_at = CURRENT_TIMESTAMP WHERE id = $1",
                        [pr.id]
                    ).catch(() => {});
                }
            }

            // Delete category itself (by id or name)
            await pool.query("UPDATE products SET category_id = NULL WHERE category_id = $1", [id]).catch(() => {});
            await pool.query(
                "DELETE FROM categories WHERE id = $1 OR ($2 <> '' AND LOWER(name) = LOWER($2))",
                [id, catName]
            );
        } catch (dbErr) {
            console.warn("[DELETE CATEGORY DB WARN]", dbErr.message);
        }

        // Also delete matching products from local products.json
        let deletedProductsCount = 0;
        try {
            const prodsFile = path.resolve(__dirname, "..", "data", "products.json");
            if (fs.existsSync(prodsFile)) {
                const prods = JSON.parse(fs.readFileSync(prodsFile, "utf-8"));
                const nextProds = prods.filter(p => {
                    const matchId = Number(p.category_id) === id;
                    const matchName = catName && String(p.category || p.category_name || "").toLowerCase().trim() === catName.toLowerCase().trim();
                    return !(matchId || matchName);
                });
                deletedProductsCount = prods.length - nextProds.length;
                if (deletedProductsCount > 0) {
                    fs.writeFileSync(prodsFile, JSON.stringify(nextProds, null, 2), "utf-8");
                }
            }
        } catch (_) {}

        const updated = local.filter(c => Number(c.id) !== id && Number(c.category_id) !== id);
        saveLocalCategories(updated);

        if (toDelete) {
            const img1 = toDelete.website_image || toDelete.image;
            const img2 = toDelete.mobile_image || toDelete.category_image;
            if (img1) cleanupOldCategoryImage(img1, null, id);
            if (img2 && img2 !== img1) cleanupOldCategoryImage(img2, null, id);
        }

        broadcastCategoryUpdate(req, { action: "delete", id, deleted_products: deletedProductsCount });

        return res.json({
            success: true,
            message: `Category deleted along with ${deletedProductsCount} product(s) under it.`,
            deleted_products: deletedProductsCount
        });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

module.exports = router;
