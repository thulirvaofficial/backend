const express = require("express");
const fs = require("fs");
const path = require("path");
const vegPosService = require("../services/vegPosService");
const { uploadProductImage } = require("../middleware/uploadMiddleware");

const router = express.Router();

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

        // 2. Bearer token verification
        if (authHeader.startsWith("Bearer ")) {
            const token = authHeader.slice(7);
            try {
                const payload = JSON.parse(Buffer.from(token, "base64").toString("utf8"));
                if (payload && payload.system === "veg_pos" && (payload.role === "admin" || payload.role === "super_admin")) {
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
        const result = await vegPosService.createBill(billData, { deviceId });
        return res.status(201).json(result);
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

// 5. Get Completed Bills
router.get("/bills", async (req, res) => {
    try {
        const { date_from, date_to, search, payment_method, status, limit, offset } = req.query;
        const result = await vegPosService.getBills({
            date_from,
            date_to,
            search,
            payment_method,
            status,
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

// 8. Offline Bills Batch Synchronization
router.post("/sync", async (req, res) => {
    try {
        const { bills, device_id } = req.body;
        const deviceId = device_id || req.headers["x-device-id"] || "DEV-OFFLINE";
        const result = await vegPosService.syncOfflineBills(bills || [], deviceId);
        return res.json({ success: true, ...result });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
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
        return res.status(201).json({ success: true, data: newProduct });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

router.put("/admin/products/:id", authenticateVegAdmin, async (req, res) => {
    try {
        const updated = await vegPosService.updateProduct(req.params.id, req.body, req.vegUser?.username || "admin");
        return res.json({ success: true, data: updated });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

router.delete("/admin/products/:id", authenticateVegAdmin, async (req, res) => {
    try {
        const result = await vegPosService.deleteProduct(req.params.id, req.vegUser?.username || "admin");
        return res.json(result);
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

// 14.1 Admin Vegetable Image Upload (Supports Multipart and Base64)
router.post("/admin/upload-image", authenticateVegAdmin, uploadProductImage, async (req, res) => {
    try {
        const uploadDir = path.resolve(__dirname, "..", "public", "uploads", "veg_pos");
        if (!fs.existsSync(uploadDir)) {
            fs.mkdirSync(uploadDir, { recursive: true });
        }

        // Case 1: Uploaded via multipart file
        if (req.file) {
            const ext = path.extname(req.file.originalname).toLowerCase() || ".jpg";
            const cleanExt = [".jpg", ".jpeg", ".png", ".webp"].includes(ext) ? ext : ".jpg";
            const isQr = req.body?.image_type === "qr" || req.query?.type === "qr";
            const prefix = isQr ? "qr" : "veg";
            const filename = `${prefix}_${Date.now()}_${Math.random().toString(36).substring(2, 8)}${cleanExt}`;
            const targetPath = path.join(uploadDir, filename);

            if (fs.existsSync(req.file.path)) {
                fs.copyFileSync(req.file.path, targetPath);
            }
            const imageUrl = `/uploads/veg_pos/${filename}`;
            return res.json({ success: true, image_url: imageUrl, filename });
        }

        // Case 2: Uploaded via base64 JSON payload
        const { image_base64, image_name, image_type } = req.body;
        if (!image_base64) {
            return res.status(400).json({ success: false, message: "No image payload provided (multipart file or image_base64 required)" });
        }

        const ext = (image_name && path.extname(image_name)) || ".jpg";
        const cleanExt = [".jpg", ".jpeg", ".png", ".webp"].includes(ext.toLowerCase()) ? ext.toLowerCase() : ".jpg";
        const isQr = image_type === "qr" || req.query?.type === "qr";
        const prefix = isQr ? "qr" : "veg";
        const filename = `${prefix}_${Date.now()}_${Math.random().toString(36).substring(2, 8)}${cleanExt}`;
        const filePath = path.join(uploadDir, filename);

        // Strip data:image/...;base64, prefix if present
        const base64Data = image_base64.replace(/^data:image\/\w+;base64,/, "");
        const buffer = Buffer.from(base64Data, "base64");
        fs.writeFileSync(filePath, buffer);

        const imageUrl = `/uploads/veg_pos/${filename}`;
        return res.json({ success: true, image_url: imageUrl, filename });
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

module.exports = router;

