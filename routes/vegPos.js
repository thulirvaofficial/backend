const express = require("express");
const fs = require("fs");
const path = require("path");
const multer = require("multer");
const vegPosService = require("../services/vegPosService");
const vegProfitService = require("../services/vegProfitService");
const { authenticateToken, adminOnly } = require("../middleware/auth");

const router = express.Router();

function emitVegPos(req, event, payload = {}) {
    try {
        const io = req.app.get("io");
        if (io) io.emit(event, { ...payload, ts: new Date().toISOString() });
    } catch (_) {}
}

const VEG_POS_UPLOADS_DIR = path.resolve(__dirname, "..", "public", "uploads", "veg_pos");
if (!fs.existsSync(VEG_POS_UPLOADS_DIR)) {
    try { fs.mkdirSync(VEG_POS_UPLOADS_DIR, { recursive: true }); } catch (_) {}
}

const vegPosStorage = multer.diskStorage({
    destination: (req, file, cb) => {
        if (!fs.existsSync(VEG_POS_UPLOADS_DIR)) {
            try { fs.mkdirSync(VEG_POS_UPLOADS_DIR, { recursive: true }); } catch (_) {}
        }
        cb(null, VEG_POS_UPLOADS_DIR);
    },
    filename: (req, file, cb) => {
        let ext = path.extname(file.originalname || "").toLowerCase();
        if (![".jpg", ".jpeg", ".png", ".webp"].includes(ext)) {
            const mime = (file.mimetype || "").toLowerCase();
            ext = mime.includes("png") ? ".png" : mime.includes("webp") ? ".webp" : ".jpg";
        }
        const isQr = req.body?.image_type === "qr" || req.query?.type === "qr";
        const prefix = isQr ? "qr" : "veg";
        cb(null, `${prefix}_${Date.now()}_${Math.random().toString(36).substring(2, 8)}${ext}`);
    }
});

const uploadVegPosMulter = multer({
    storage: vegPosStorage,
    limits: { fileSize: 5 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
        const ext = path.extname(file.originalname || "").toLowerCase().replace(".", "");
        const mime = (file.mimetype || "").toLowerCase();
        if (/^(jpeg|jpg|png|webp)$/.test(ext) || mime.startsWith("image/")) {
            cb(null, true);
        } else {
            cb(new Error("Invalid image format. Only JPG, JPEG, PNG, and WEBP files are allowed."));
        }
    }
});

const uploadVegPosImage = (req, res, next) => {
    const ct = (req.headers["content-type"] || "").toLowerCase();
    if (!ct.includes("multipart/form-data")) {
        return next();
    }
    const handler = uploadVegPosMulter.fields([
        { name: "image", maxCount: 1 },
        { name: "qr_image", maxCount: 1 },
        { name: "file", maxCount: 1 },
        { name: "photo", maxCount: 1 }
    ]);
    handler(req, res, (err) => {
        if (err) {
            if (err.code === "LIMIT_FILE_SIZE") {
                return res.status(400).json({ success: false, message: "Image exceeds 5 MB size limit." });
            }
            return res.status(400).json({ success: false, message: err.message || "Multipart image upload failed." });
        }
        if (req.files) {
            req.file = req.files["image"]?.[0] || req.files["qr_image"]?.[0] || req.files["file"]?.[0] || req.files["photo"]?.[0];
        }
        next();
    });
};

/**
 * Vegetable POS Admin Authorization Middleware
 * Verifies bearer token or Admin PIN in headers
 */
async function authenticateVegAdmin(req, res, next) {
    try {
        const authHeader = req.headers.authorization || "";
        const pinHeader = req.headers["x-admin-pin"] || req.headers["x-pos-pin"];

        // 1. PIN verification header
        if (pinHeader) {
            const isValid = await vegPosService.verifyAdminPin(pinHeader);
            if (isValid) {
                req.vegUser = { role: "admin", username: "pin_verified" };
                return next();
            }
        }

        // 2. Signed JWT Bearer token verification (never trust unsigned base64)
        if (authHeader.startsWith("Bearer ")) {
            const token = authHeader.slice(7);
            try {
                const { verifyToken } = require("../utils/jwtConfig");
                const payload = verifyToken(token);
                if (payload && (payload.role === "admin" || payload.role === "super_admin")) {
                    req.vegUser = payload;
                    return next();
                }
            } catch (_) {}
        }

        return res.status(403).json({
            success: false,
            message: "Unauthorized: Vegetable POS Admin permissions required."
        });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
}

/* ============================================================
   PUBLIC POS BILLING & CATALOG ENDPOINTS
============================================================ */

// 1. Get Categories
router.get("/categories", async (req, res) => {
    try {
        const categories = await vegPosService.getCategories();
        return res.json({ success: true, data: categories });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

// 2. Get Products
router.get("/products", async (req, res) => {
    try {
        const { category_id, search, active_only } = req.query;
        const products = await vegPosService.getProducts({
            category_id,
            search,
            active_only: active_only === "true" || active_only === "1"
        });
        return res.json({ success: true, data: products, count: products.length });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

// 3. Get Single Product
router.get("/products/:id", async (req, res) => {
    try {
        const product = await vegPosService.getProductById(req.params.id);
        if (!product) {
            return res.status(404).json({ success: false, message: "Vegetable product not found" });
        }
        return res.json({ success: true, data: product });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

// 4. Create POS Bill
router.post("/bills", async (req, res) => {
    try {
        const billData = req.body;
        const deviceId = req.headers["x-device-id"] || billData.device_id || "DEV-01";
        if (!(await vegPosService.isDeviceAuthorized(deviceId))) {
            return res.status(403).json({ success: false, message: "Device access has been revoked by admin." });
        }
        const result = await vegPosService.createBill(billData, { deviceId });
        emitVegPos(req, "vegpos:bill_created", { bill: result.bill || result.data || null, device_id: deviceId });
        emitVegPos(req, "vegpos:stock_updated", { source: "bill", device_id: deviceId });
        emitVegPos(req, "vegpos:profit_updated", { source: "bill" });
        return res.status(201).json(result);
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

// 5. Get Completed Bills
router.get("/bills", async (req, res) => {
    try {
        const { date_from, date_to, search, payment_method, status, service_type, limit, offset } = req.query;
        const result = await vegPosService.getBills({
            date_from,
            date_to,
            search,
            payment_method,
            status,
            service_type: service_type || "all",
            limit: parseInt(limit, 10) || 50,
            offset: parseInt(offset, 10) || 0
        });
        return res.json({ success: true, ...result });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

// 6. Get Bill Details
router.get("/bills/:id", async (req, res) => {
    try {
        const bill = await vegPosService.getBillById(req.params.id);
        if (!bill) {
            return res.status(404).json({ success: false, message: "Bill not found" });
        }
        return res.json({ success: true, data: bill });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

// 6.1 Update / Edit Bill Products & Totals
router.put("/bills/:id", async (req, res) => {
    try {
        const userId = req.body?.user_id || req.vegUser?.username || "admin";
        const result = await vegPosService.updateBill(req.params.id, req.body, userId);
        return res.json({ success: true, ...result });
    } catch (err) {
        const status = err.message === "Bill not found" ? 404 : 400;
        return res.status(status).json({ success: false, message: err.message });
    }
});

// 7. Cancel Bill
router.post("/bills/:id/cancel", async (req, res) => {
    try {
        const { reason, pin } = req.body;
        if (pin) {
            const isPinValid = await vegPosService.verifyAdminPin(pin);
            if (!isPinValid) {
                return res.status(403).json({ success: false, message: "Invalid administrator PIN" });
            }
        }
        const cancelledBill = await vegPosService.cancelBill(req.params.id, reason, req.body.user_id || "admin");
        return res.json({ success: true, data: cancelledBill, message: "Bill cancelled successfully" });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

// 7.1 Delete Bill (handles paid/synced bills safely with audit trail)
router.delete("/bills/:id", async (req, res) => {
    try {
        const pin = req.headers["x-admin-pin"] || req.body?.pin || req.query?.pin;
        if (pin) {
            const isPinValid = await vegPosService.verifyAdminPin(pin);
            if (!isPinValid) {
                return res.status(403).json({ success: false, message: "Invalid administrator PIN" });
            }
        }
        const reason = req.body?.reason || req.query?.reason || "Deleted from Billing App";
        const userId = req.body?.user_id || "admin";
        const result = await vegPosService.deleteBill(req.params.id, userId, reason);
        return res.json({ success: true, ...result });
    } catch (err) {
        const status = err.message === "Bill not found" ? 404 : 400;
        return res.status(status).json({ success: false, message: err.message });
    }
});

router.post("/bills/:id/delete", async (req, res) => {
    try {
        const pin = req.headers["x-admin-pin"] || req.body?.pin;
        if (pin) {
            const isPinValid = await vegPosService.verifyAdminPin(pin);
            if (!isPinValid) {
                return res.status(403).json({ success: false, message: "Invalid administrator PIN" });
            }
        }
        const reason = req.body?.reason || "Deleted from Billing App";
        const userId = req.body?.user_id || "admin";
        const result = await vegPosService.deleteBill(req.params.id, userId, reason);
        return res.json({ success: true, ...result });
    } catch (err) {
        const status = err.message === "Bill not found" ? 404 : 400;
        return res.status(status).json({ success: false, message: err.message });
    }
});

// 8. Offline Bills Batch Synchronization
router.post("/sync", async (req, res) => {
    try {
        const { bills, device_id } = req.body;
        const deviceId = device_id || req.headers["x-device-id"] || "DEV-OFFLINE";
        if (!(await vegPosService.isDeviceAuthorized(deviceId))) {
            return res.status(403).json({ success: false, message: "Device access has been revoked by admin." });
        }
        const result = await vegPosService.syncOfflineBills(bills || [], deviceId);
        emitVegPos(req, "vegpos:bill_created", { synced: result.synced_count || 0, device_id: deviceId });
        emitVegPos(req, "vegpos:stock_updated", { source: "sync", device_id: deviceId });
        emitVegPos(req, "vegpos:profit_updated", { source: "sync" });
        return res.json({ success: true, ...result });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

// 8b. Delta Synchronization (fetch only records changed since timestamp)
router.get("/sync/changes", async (req, res) => {
    try {
        const since = req.query.since ? new Date(req.query.since).getTime() : 0;
        const [cats, prods, billsRes] = await Promise.all([
            vegPosService.getCategories(),
            vegPosService.getProducts({ active_only: false }),
            vegPosService.getBills({ limit: 200 })
        ]);
        const afterSince = (item) => {
            if (!since || isNaN(since)) return true;
            const ts = new Date(item.updated_at || item.created_at || 0).getTime();
            return ts >= since;
        };
        const bills = Array.isArray(billsRes?.bills) ? billsRes.bills : [];
        return res.json({
            success: true,
            server_time: new Date().toISOString(),
            categories: cats.filter(afterSince),
            products: prods.filter(afterSince),
            bills: bills.filter(afterSince)
        });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

// 9. Get Shop Settings
router.get("/settings", async (req, res) => {
    try {
        const settings = await vegPosService.getSettings();
        return res.json({ success: true, data: settings });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

// 10. Register Device
router.post("/devices/register", async (req, res) => {
    try {
        const device = await vegPosService.registerDevice({
            ...req.body,
            ip_address: req.headers["x-forwarded-for"] || req.socket.remoteAddress || "127.0.0.1"
        });
        emitVegPos(req, "vegpos:device_updated", { device });
        return res.json({ success: true, data: device });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

// 11. User Login / PIN Verification
router.post("/auth/login", async (req, res) => {
    try {
        const { username, pin, password } = req.body;
        const result = await vegPosService.authenticatePosUser({ username, pin, password });
        return res.json(result);
    } catch (err) {
        return res.status(401).json({ success: false, message: err.message });
    }
});

router.post("/auth/verify-pin", async (req, res) => {
    try {
        const { pin } = req.body;
        const isValid = await vegPosService.verifyAdminPin(pin);
        return res.json({ success: isValid, valid: isValid });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

/* ============================================================
   PROTECTED IN-APP ADMIN PANEL ENDPOINTS
============================================================ */

// 12. Admin Dashboard Summary
router.get("/admin/dashboard", authenticateVegAdmin, async (req, res) => {
    try {
        const date = req.query.date;
        const summary = await vegPosService.getDashboardSummary(date);
        return res.json({ success: true, data: summary });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

// 13. Admin Sales Reports
router.get("/admin/reports", authenticateVegAdmin, async (req, res) => {
    try {
        const { date_from, date_to } = req.query;
        const report = await vegPosService.getSalesReport({ date_from, date_to });
        return res.json({ success: true, data: report });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

// 14. Admin Products Management
router.post("/admin/products", authenticateVegAdmin, async (req, res) => {
    try {
        const newProduct = await vegPosService.createProduct(req.body, req.vegUser?.username || "admin");
        emitVegPos(req, "vegpos:product_updated", { action: "create", product: newProduct });
        return res.status(201).json({ success: true, data: newProduct });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

router.put("/admin/products/:id", authenticateVegAdmin, async (req, res) => {
    try {
        const updated = await vegPosService.updateProduct(req.params.id, req.body, req.vegUser?.username || "admin");
        emitVegPos(req, "vegpos:product_updated", { action: "update", product: updated });
        return res.json({ success: true, data: updated });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

router.delete("/admin/products/:id", authenticateVegAdmin, async (req, res) => {
    try {
        const result = await vegPosService.deleteProduct(req.params.id, req.vegUser?.username || "admin");
        emitVegPos(req, "vegpos:product_updated", { action: "delete", id: req.params.id });
        return res.json(result);
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

// 14.1 Admin Vegetable / QR Image Upload (Supports Multipart and Base64)
router.post("/admin/upload-image", authenticateVegAdmin, uploadVegPosImage, async (req, res) => {
    try {
        if (!fs.existsSync(VEG_POS_UPLOADS_DIR)) {
            fs.mkdirSync(VEG_POS_UPLOADS_DIR, { recursive: true, mode: 0o775 });
        }

        // Case 1: Uploaded via multipart/form-data (already saved into VEG_POS_UPLOADS_DIR by multer)
        if (req.file) {
            try { fs.chmodSync(req.file.path, 0o664); } catch (_) {}
            const filename = req.file.filename;
            const imageUrl = `/uploads/veg_pos/${filename}`;
            return res.json({
                success: true,
                message: "Image uploaded successfully",
                image_url: imageUrl,
                url: imageUrl,
                filename
            });
        }

        // Case 2: Uploaded via base64 JSON payload
        const { image_base64, image_name, image_type } = req.body || {};
        if (!image_base64 || typeof image_base64 !== "string") {
            return res.status(400).json({ success: false, message: "No image payload provided (multipart file or image_base64 required)" });
        }

        let ext = (image_name && path.extname(image_name).toLowerCase()) || "";
        const mimeMatch = image_base64.match(/^data:image\/([a-zA-Z0-9+.-]+);base64,/);
        if (![".jpg", ".jpeg", ".png", ".webp"].includes(ext)) {
            const sub = (mimeMatch && mimeMatch[1] || "").toLowerCase();
            ext = sub.includes("png") ? ".png" : sub.includes("webp") ? ".webp" : ".jpg";
        }
        const isQr = image_type === "qr" || req.query?.type === "qr";
        const prefix = isQr ? "qr" : "veg";
        const filename = `${prefix}_${Date.now()}_${Math.random().toString(36).substring(2, 8)}${ext}`;
        const filePath = path.join(VEG_POS_UPLOADS_DIR, filename);

        const base64Data = image_base64.includes(",") ? image_base64.split(",")[1] : image_base64;
        const buffer = Buffer.from(base64Data, "base64");
        if (!buffer.length || buffer.length > 5 * 1024 * 1024) {
            return res.status(400).json({ success: false, message: "Invalid image size (must be > 0 bytes and <= 5 MB)" });
        }
        fs.writeFileSync(filePath, buffer, { mode: 0o664 });

        const imageUrl = `/uploads/veg_pos/${filename}`;
        return res.json({
            success: true,
            message: "Image uploaded successfully",
            image_url: imageUrl,
            url: imageUrl,
            filename
        });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

// 14.1.b Manual Trigger to Sync Veg POS Catalog to Website & Customer App
router.post("/admin/sync-to-catalog", authenticateVegAdmin, async (req, res) => {
    try {
        const stats = await vegPosService.syncVegPosToCatalog();
        return res.json({ success: true, message: "Vegetable catalogue synchronized to Website & Customer App", stats });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

// 14.2 Admin Delete Product Image
router.delete("/admin/products/:id/image", authenticateVegAdmin, async (req, res) => {
    try {
        const updated = await vegPosService.updateProduct(
            req.params.id,
            { image_url: "" },
            req.vegUser?.username || "admin"
        );
        return res.json({ success: true, data: updated, message: "Image removed" });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

// 15. Admin Categories Management
router.post("/admin/categories", authenticateVegAdmin, async (req, res) => {
    try {
        const newCategory = await vegPosService.createCategory(req.body, req.vegUser?.username || "admin");
        return res.status(201).json({ success: true, data: newCategory });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

router.put("/admin/categories/:id", authenticateVegAdmin, async (req, res) => {
    try {
        const updated = await vegPosService.updateCategory(req.params.id, req.body, req.vegUser?.username || "admin");
        return res.json({ success: true, data: updated });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

router.delete("/admin/categories/:id", authenticateVegAdmin, async (req, res) => {
    try {
        const result = await vegPosService.deleteCategory(req.params.id, req.vegUser?.username || "admin");
        return res.json(result);
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

// 16. Admin Inventory Management
router.get("/admin/inventory", authenticateVegAdmin, async (req, res) => {
    try {
        const inventory = await vegPosService.getInventory();
        return res.json({ success: true, data: inventory });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/admin/inventory/adjust", authenticateVegAdmin, async (req, res) => {
    try {
        const { product_id, change_qty, reason } = req.body;
        const updated = await vegPosService.adjustStock(
            product_id,
            parseFloat(change_qty),
            reason,
            req.vegUser?.username || "admin"
        );
        emitVegPos(req, "vegpos:stock_updated", { product_id, source: "adjust" });
        return res.json({ success: true, data: updated });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

router.get("/admin/inventory/movements", authenticateVegAdmin, async (req, res) => {
    try {
        const { product_id, limit } = req.query;
        const movements = await vegPosService.getStockMovements(product_id, parseInt(limit, 10) || 50);
        return res.json({ success: true, data: movements });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

// 17. Admin Shop Settings
router.put("/admin/settings", authenticateVegAdmin, async (req, res) => {
    try {
        const updated = await vegPosService.updateSettings(req.body, req.vegUser?.username || "admin");
        emitVegPos(req, "vegpos:settings_updated", { settings: updated });
        return res.json({ success: true, data: updated });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

// 18. Admin Devices Management
router.get("/admin/devices", authenticateVegAdmin, async (req, res) => {
    try {
        const devices = await vegPosService.getDevices();
        return res.json({ success: true, data: devices });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/admin/devices/:deviceId/revoke", authenticateVegAdmin, async (req, res) => {
    try {
        const device = await vegPosService.setDeviceActive(req.params.deviceId, false);
        emitVegPos(req, "vegpos:device_updated", { device });
        return res.json({ success: true, data: device });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

router.post("/admin/devices/:deviceId/restore", authenticateVegAdmin, async (req, res) => {
    try {
        const device = await vegPosService.setDeviceActive(req.params.deviceId, true);
        emitVegPos(req, "vegpos:device_updated", { device });
        return res.json({ success: true, data: device });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

router.put("/admin/devices/:deviceId/permissions", authenticateVegAdmin, async (req, res) => {
    try {
        const device = await vegPosService.updateDevicePermissions(req.params.deviceId, req.body?.permissions || []);
        emitVegPos(req, "vegpos:device_updated", { device });
        return res.json({ success: true, data: device });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

/* ============================================================
   19. VEGETABLE SHOP PROFIT & LOSS MANAGEMENT APIs
============================================================ */
async function authenticateProfitAdmin(req, res, next) {
    // Allow Veg POS admin PIN/token OR main THULIRVA admin JWT
    const pinHeader = req.headers["x-admin-pin"] || req.headers["x-pos-pin"];
    if (pinHeader) {
        const isValid = await vegPosService.verifyAdminPin(pinHeader);
        if (isValid) {
            req.vegUser = { role: "admin", username: "pin_verified" };
            return next();
        }
    }
    const authHeader = req.headers.authorization || "";
    if (authHeader.startsWith("Bearer ")) {
        const token = authHeader.slice(7);
        try {
            const { verifyToken } = require("../utils/jwtConfig");
            const payload = verifyToken(token);
            if (payload && (payload.role === "admin" || payload.role === "super_admin")) {
                req.vegUser = payload;
                return next();
            }
        } catch (_) {}
    }
    return authenticateToken(req, res, () => adminOnly(req, res, next));
}

router.get("/profit/dashboard", authenticateProfitAdmin, async (req, res) => {
    try {
        const data = await vegProfitService.getProfitDashboard({ from: req.query.from || null, to: req.query.to || null });
        return res.json({ success: true, data });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

router.get("/profit/suppliers", authenticateProfitAdmin, async (req, res) => {
    try {
        const suppliers = await vegProfitService.listSuppliers();
        return res.json({ success: true, suppliers });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/profit/suppliers", authenticateProfitAdmin, async (req, res) => {
    try {
        const supplier = await vegProfitService.createSupplier(req.body || {});
        return res.status(201).json({ success: true, supplier });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

router.post("/profit/purchases", authenticateProfitAdmin, async (req, res) => {
    try {
        const purchase = await vegProfitService.recordPurchase({ ...(req.body || {}), created_by: req.user?.email || req.vegUser?.username || "admin" });
        emitVegPos(req, "vegpos:profit_updated", { type: "purchase", purchase });
        emitVegPos(req, "vegpos:stock_updated", { product_id: purchase.product_id });
        return res.status(201).json({ success: true, purchase });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

router.post("/profit/sales", authenticateProfitAdmin, async (req, res) => {
    try {
        const sale = await vegProfitService.recordManualSale({ ...(req.body || {}), created_by: req.user?.email || req.vegUser?.username || "admin" });
        emitVegPos(req, "vegpos:profit_updated", { type: "sale", sale });
        return res.status(201).json({ success: true, sale });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

router.post("/profit/expenses", authenticateProfitAdmin, async (req, res) => {
    try {
        const expense = await vegProfitService.recordExpense({ ...(req.body || {}), created_by: req.user?.email || req.vegUser?.username || "admin" });
        emitVegPos(req, "vegpos:profit_updated", { type: "expense", expense });
        return res.status(201).json({ success: true, expense });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

router.delete("/profit/expenses/:id", authenticateProfitAdmin, async (req, res) => {
    try {
        await vegProfitService.deleteExpense(req.params.id);
        emitVegPos(req, "vegpos:profit_updated", { type: "expense_deleted", id: req.params.id });
        return res.json({ success: true });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

router.post("/profit/wastage", authenticateProfitAdmin, async (req, res) => {
    try {
        const wastage = await vegProfitService.recordWastage({ ...(req.body || {}), created_by: req.user?.email || req.vegUser?.username || "admin" });
        emitVegPos(req, "vegpos:profit_updated", { type: "wastage", wastage });
        emitVegPos(req, "vegpos:stock_updated", { product_id: wastage.product_id });
        return res.status(201).json({ success: true, wastage });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

router.get("/profit/export.csv", authenticateProfitAdmin, async (req, res) => {
    try {
        const type = String(req.query.type || "summary");
        const dashboard = await vegProfitService.getProfitDashboard({ from: req.query.from || null, to: req.query.to || null });
        const csv = vegProfitService.buildCsvExport(dashboard, type);
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", `attachment; filename="thulirva-veg-${type}-report.csv"`);
        return res.send(csv);
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

module.exports = router;

