const express = require("express");
const fs = require("fs");
const path = require("path");
const jwt = require("jsonwebtoken");
const { pool } = require("../config/database");
const { authenticateToken, adminOnly } = require("../middleware/auth");
const { notifyAdminNewOrder, notifyOrderStatusChange, sendNotification, sendPaymentNotification, sendPickupNotification } = require("../services/notificationService");
const emailService = require("../services/emailService");
const { computeAvailableDates } = require("./meatPreorder");
const { validatePhone, validateAddress } = require("../utils/validators");
const { DAILY_SERVICE, MEAT_SERVICE, normalizeServiceType, classifyProductService } = require("../utils/serviceIsolation");
const { checkServiceability } = require("../services/serviceabilityService");

const router = express.Router();

function saveBase64Image(image) {
    if (!image || typeof image !== "string") return image;
    if (image.startsWith("data:image/")) {
        try {
            const matches = image.match(/^data:image\/([a-zA-Z0-9\+\-\.]+);base64,(.+)$/);
            if (matches) {
                const ext = matches[1].includes("jpeg") ? "jpg" : (matches[1].includes("png") ? "png" : "jpg");
                const buffer = Buffer.from(matches[2], "base64");
                const uploadsDir = path.resolve(__dirname, "..", "..", "website", "website", "assets", "images", "uploads");
                if (!fs.existsSync(uploadsDir)) {
                    fs.mkdirSync(uploadsDir, { recursive: true });
                }
                const fileName = `proof_${Date.now()}_${Math.floor(Math.random() * 1000)}.${ext}`;
                const filePath = path.join(uploadsDir, fileName);
                fs.writeFileSync(filePath, buffer);
                return `/assets/images/uploads/${fileName}`;
            }
        } catch (err) {
            // Keep base64 data string if filesystem write not permitted
        }
    }
    return image;
}

function generateUniqueOrderNumber() {
    const today = new Date();
    const dateStr = today.toISOString().slice(0, 10).replace(/-/g, "");
    const randomSuffix = Math.floor(1000 + Math.random() * 9000);
    return `THU-${dateStr}-${randomSuffix}`;
}

const subscriptionsRouter = require("./subscriptions");

// Real-time Mock Orders with disk persistence
const DATA_DIR = path.resolve(__dirname, "..", "data");
const ORDERS_FILE = path.join(DATA_DIR, "orders.json");

function loadOrdersFromDisk() {
    try {
        if (!fs.existsSync(DATA_DIR)) {
            fs.mkdirSync(DATA_DIR, { recursive: true });
        }
        if (fs.existsSync(ORDERS_FILE)) {
            const data = fs.readFileSync(ORDERS_FILE, "utf-8");
            return JSON.parse(data);
        }
    } catch (e) {
        console.warn("[ORDERS DISK LOAD WARN]:", e.message);
    }
    return [];
}

function saveOrdersToDisk(orders) {
    try {
        if (!fs.existsSync(DATA_DIR)) {
            fs.mkdirSync(DATA_DIR, { recursive: true });
        }
        fs.writeFileSync(ORDERS_FILE, JSON.stringify(orders, null, 2), "utf-8");
    } catch (e) {
        console.warn("[ORDERS DISK SAVE WARN]:", e.message);
    }
}

let MOCK_ORDERS = loadOrdersFromDisk();

function getMockOrders() {
    MOCK_ORDERS = loadOrdersFromDisk();
    return MOCK_ORDERS;
}

router.getOrders = () => getMockOrders();

/* CREATE ORDER */
router.post("/", async (req, res) => {
    try {
        const address = req.body.address || req.body.delivery_address || req.body.shipping_address || "";
        const {
            city,
            state,
            pincode,
            payment_method
        } = req.body;
        let items = req.body.items || [];

        const customer_name = req.body.customer_name || req.body.customerName || "Valued Customer";
        const customer_phone = req.body.customer_phone || req.body.customerPhone || "";
        const customer_email = req.body.customer_email || req.body.customerEmail || "";
        const transaction_id = req.body.transaction_id || req.body.transactionId || req.body.utr || "";
        const payment_proof = req.body.payment_proof || req.body.paymentProof || req.body.proof || "";

        // Authoritative authenticated user ID from JWT token to prevent account impersonation
        let authenticatedUserId = null;
        const authHeader = req.headers.authorization;
        if (authHeader && authHeader.startsWith("Bearer ")) {
            try {
                const token = authHeader.substring(7);
                const { verifyToken } = require("../utils/jwtConfig");
                const decoded = verifyToken(token);
                authenticatedUserId = decoded.id;
            } catch (_) { }
        }
        const user_id = authenticatedUserId || req.body.user_id || req.body.userId || null;
        const order_type = req.body.order_type || (req.body.is_pickup ? "pickup" : "delivery");
        const delivery_zone = req.body.delivery_zone || req.body.deliveryZone || "";
        const coupon_code = req.body.coupon_code || req.body.couponCode || null;
        // Security: Never trust client-supplied discount_amount; recompute server-side from coupons table
        let discount_amount = 0;
        const tip_amount = Math.max(0, Math.min(500, Number(req.body.tip_amount || req.body.tipAmount || 0) || 0));
        let service_type = (req.body.service_type || req.body.serviceType || "").toLowerCase().trim();
        const scheduled_delivery_date = req.body.scheduled_delivery_date || req.body.delivery_date || null;
        const scheduled_slot_id = req.body.scheduled_slot_id ? Number(req.body.scheduled_slot_id) : null;
        let scheduled_slot_label = req.body.scheduled_slot_label || req.body.delivery_slot || null;

        // Validation
        if (!items || !Array.isArray(items) || items.length === 0) {
            return res.status(400).json({ success: false, message: "Cart cannot be empty. Please add items." });
        }

        // STRICT SEPARATION: Detect Subscription items vs Normal Order items
        const subscriptionItems = items.filter(it => {
            const cat = (it.category || "").toLowerCase();
            const idStr = String(it.id || it.product_id || "");
            const nameLower = (it.name || it.product_name || "").toLowerCase();
            return cat === "subscription" || idStr.startsWith("SUB_") || it.is_subscription === true || nameLower.includes("(30 days plan)") || nameLower.includes("subscription plan");
        });

        const normalOrderItems = items.filter(it => {
            const cat = (it.category || "").toLowerCase();
            const idStr = String(it.id || it.product_id || "");
            const nameLower = (it.name || it.product_name || "").toLowerCase();
            return cat !== "subscription" && !idStr.startsWith("SUB_") && !it.is_subscription && !nameLower.includes("(30 days plan)") && !nameLower.includes("subscription plan");
        });

        // If subscription items are present, block meat_seafood before creating subscription records
        let createdSubs = [];
        if (subscriptionItems.length > 0 && typeof subscriptionsRouter.createSubscriptionRecord === "function") {
            const reqSvcLower = String(service_type || "").toLowerCase().trim();
            if (reqSvcLower === MEAT_SERVICE || reqSvcLower === "kc") {
                return res.status(400).json({
                    success: false,
                    message: "Subscriptions are only available for Thulirva Dairy & Agro products, not Kari & Catch."
                });
            }
            for (const subIt of subscriptionItems) {
                const subSvc = classifyProductService(subIt);
                if (subSvc === MEAT_SERVICE) {
                    return res.status(400).json({
                        success: false,
                        message: "Meat & Seafood items cannot be purchased as subscriptions."
                    });
                }
            }
            for (const subIt of subscriptionItems) {
                const subPlanId = String(subIt.id || "").replace("SUB_", "") || null;
                const createdSub = await subscriptionsRouter.createSubscriptionRecord({
                    user_id: user_id,
                    customer_name: customer_name,
                    customer_phone: customer_phone,
                    customer_email: customer_email,
                    plan_id: subPlanId && !isNaN(Number(subPlanId)) ? Number(subPlanId) : null,
                    product_id: subIt.product_id || null,
                    product_name: subIt.name || subIt.product_name || "Daily Fresh Cow Milk",
                    product_image: subIt.image || subIt.product_image,
                    time_period: subIt.time_period || "Daily Morning (30 Days)",
                    frequency: subIt.frequency || subIt.weight || "Daily",
                    quantity: Number(subIt.quantity) || 1,
                    delivery_slot: req.body.pickup_slot || "6:00 AM - 7:00 AM",
                    total_price: Number(subIt.price || 0) * Number(subIt.quantity || 1),
                    address: address || "Doorstep Address",
                    city: city || "Kanchipuram",
                    pincode: pincode || "631601",
                    payment_method: payment_method || "UPI Direct Payment (7904880944@superyes)",
                    transaction_id: transaction_id,
                    payment_proof: payment_proof,
                    payment_status: transaction_id ? "Verification Pending" : "Pending",
                    status: transaction_id ? "Pending Approval" : "Pending"
                });
                createdSubs.push(createdSub);
            }
        }

        // If the cart contained ONLY subscription items:
        // Return subscription response immediately and DO NOT insert into normal orders!
        if (normalOrderItems.length === 0) {
            return res.json({
                success: true,
                is_subscription: true,
                message: "Subscription created successfully! Pending admin approval.",
                subscription: createdSubs[0],
                subscriptions: createdSubs
            });
        }

        // Otherwise proceed with ONLY normal product items
        items = normalOrderItems;

        // Enforce strict Service Separation (daily_essentials vs meat_seafood)
        // Always derive service ownership from backend catalog records when possible.
        try {
            const detectedServices = new Set();
            for (const it of items) {
                let itemSvc = null;
                const pId = Number(it.product_id || it.id);
                if (pId) {
                    const sRes = await pool.query(
                        `SELECT p.name, p.sku, p.service_type, c.name AS category_name, c.slug AS category_slug, c.service_type AS category_service_type
                         FROM products p LEFT JOIN categories c ON p.category_id = c.id WHERE p.id = $1 LIMIT 1`,
                        [pId]
                    ).catch(() => ({ rows: [] }));
                    if (sRes.rows?.[0]) {
                        itemSvc = classifyProductService(sRes.rows[0]);
                    }
                }
                if (!itemSvc) {
                    itemSvc = classifyProductService(it);
                }
                detectedServices.add(itemSvc);
            }
            if (detectedServices.size > 1) {
                return res.status(400).json({
                    success: false,
                    message: "Thulirva (Daily Essentials) and Kari & Catch (Meat & Seafood) items cannot be mixed in a single order. Please place separate orders."
                });
            }
            const resolvedOrderSvc = detectedServices.size === 1 ? [...detectedServices][0] : null;
            const requestedSvc = service_type ? normalizeServiceType(service_type, null, false) : null;
            if (resolvedOrderSvc && requestedSvc && resolvedOrderSvc !== requestedSvc) {
                return res.status(400).json({
                    success: false,
                    message: "Order service type does not match the products in your cart."
                });
            }
            service_type = resolvedOrderSvc || requestedSvc || DAILY_SERVICE;
        } catch (_) {
            service_type = normalizeServiceType(service_type, DAILY_SERVICE, false);
        }
        if (service_type !== MEAT_SERVICE) service_type = DAILY_SERVICE;

        // Meat & Seafood Pre-Order Schedule & Slot Validation
        let validatedMeatSlot = null;
        if (service_type === "meat_seafood") {
            if (!scheduled_delivery_date || !scheduled_slot_id) {
                return res.status(400).json({
                    success: false,
                    message: "Meat & Seafood pre-orders require a scheduled delivery date and time slot."
                });
            }
            const cfgRes = await pool.query("SELECT * FROM meat_preorder_config ORDER BY id ASC LIMIT 1").catch(() => ({ rows: [] }));
            const cfg = cfgRes.rows[0] || { cutoff_time_hour: 21, cutoff_time_minute: 0, min_advance_days: 1, max_advance_days: 7, same_day_allowed: false, blocked_dates: [] };
            const avail = computeAvailableDates(cfg);
            if (!avail.dates.includes(String(scheduled_delivery_date).slice(0, 10))) {
                return res.status(400).json({
                    success: false,
                    message: `Selected date (${scheduled_delivery_date}) is unavailable or past the ${avail.cutoffLabel} cutoff time.`
                });
            }
            const slotRes = await pool.query("SELECT * FROM meat_preorder_slots WHERE id = $1 AND is_active = true LIMIT 1", [scheduled_slot_id]);
            if (slotRes.rows.length === 0) {
                return res.status(400).json({ success: false, message: "Selected delivery slot is invalid or inactive." });
            }
            validatedMeatSlot = slotRes.rows[0];
            scheduled_slot_label = scheduled_slot_label || validatedMeatSlot.slot_label;
        }

        // Strict Server-Side Polygon/Zone Serviceability Enforcement (for Delivery Orders)
        const ordLat = req.body.latitude ?? req.body.delivery_latitude ?? null;
        const ordLng = req.body.longitude ?? req.body.delivery_longitude ?? null;
        if (order_type !== "pickup") {
            const hasLat = ordLat !== null && ordLat !== undefined && String(ordLat).trim() !== "";
            const hasLng = ordLng !== null && ordLng !== undefined && String(ordLng).trim() !== "";
            if (hasLat !== hasLng) {
                return res.status(400).json({
                    success: false,
                    code: "INVALID_COORDINATES",
                    message: "Both delivery latitude and longitude are required when providing coordinates."
                });
            }
            if (hasLat && hasLng) {
                const nLat = Number(ordLat);
                const nLng = Number(ordLng);
                if (!Number.isFinite(nLat) || !Number.isFinite(nLng) || nLat < -90 || nLat > 90 || nLng < -180 || nLng > 180) {
                    return res.status(400).json({
                        success: false,
                        code: "INVALID_COORDINATES",
                        message: "Invalid delivery coordinates supplied."
                    });
                }
            }
            if ((hasLat && hasLng) || pincode) {
                const svcCheck = await checkServiceability({
                    latitude: hasLat ? Number(ordLat) : null,
                    longitude: hasLng ? Number(ordLng) : null,
                    pincode,
                    service_type,
                    bypass_cache: true
                });
                const svcState = svcCheck.services?.[service_type];
                if (!svcCheck.serviceable || !svcState?.available) {
                    return res.status(400).json({
                        success: false,
                        code: "OUT_OF_SERVICE_AREA",
                        availability_mode: svcCheck.availability_mode,
                        message: (svcState && svcState.reason) || svcCheck.message || "Sorry, We Currently Don't Deliver to This Location."
                    });
                }
                if (service_type === MEAT_SERVICE && svcState.preorder_enabled === false) {
                    return res.status(400).json({
                        success: false,
                        code: "PREORDER_DISABLED_IN_ZONE",
                        message: `Kari & Catch pre-orders are currently disabled in ${svcState.zone_name || "your zone"}.`
                    });
                }
                // Enforce per-zone unavailable product IDs & allowed categories
                for (const it of items) {
                    const itemCheck = await checkServiceability({
                        latitude: hasLat ? Number(ordLat) : null,
                        longitude: hasLng ? Number(ordLng) : null,
                        pincode,
                        service_type,
                        product_id: it.product_id || it.id,
                        category: it.category,
                        bypass_cache: false
                    });
                    const iState = itemCheck.services?.[service_type];
                    if (iState && !iState.available) {
                        return res.status(400).json({
                            success: false,
                            code: "ITEM_UNAVAILABLE_IN_ZONE",
                            message: iState.reason || `${it.name || "Item"} is unavailable in ${svcState.zone_name || "your zone"}.`
                        });
                    }
                }
                // Persist resolved zone ID for partner routing & admin zone insights
                if (svcState.zone_id && !req.body.serviceable_area_id) {
                    req.body.serviceable_area_id = svcState.zone_id;
                }
            }
        }

        // Enforce category visibility & product stock validation on backend
        try {
            const fsOrderCat = require("fs");
            const pathOrderCat = require("path");
            const catFile = pathOrderCat.resolve(__dirname, "..", "data", "categories.json");
            const prodFile = pathOrderCat.resolve(__dirname, "..", "data", "products.json");
            let allCats = [];
            let allProds = [];
            try {
                const cRes = await pool.query("SELECT id, name, slug, is_active FROM categories");
                if (cRes.rows && cRes.rows.length) allCats = cRes.rows;
            } catch (_) { }
            if (!allCats.length && fsOrderCat.existsSync(catFile)) {
                allCats = JSON.parse(fsOrderCat.readFileSync(catFile, "utf-8"));
            }
            try {
                const pRes = await pool.query("SELECT id, name, category, category_id, stock, status, COALESCE(manual_out_of_stock, false) AS manual_out_of_stock FROM products");
                if (pRes.rows && pRes.rows.length) allProds = pRes.rows;
            } catch (_) { }
            if (!allProds.length && fsOrderCat.existsSync(prodFile)) {
                allProds = JSON.parse(fsOrderCat.readFileSync(prodFile, "utf-8"));
            }

            const { isMarketFreshDay, isMarketFreshCategory } = require("../utils/marketFreshSchedule");
            const marketDay = isMarketFreshDay();
            const inactiveSet = new Set();
            for (const c of allCats) {
                const effInactive = (c.is_active === false) || (isMarketFreshCategory(c) && !marketDay);
                if (effInactive) {
                    if (c.name) inactiveSet.add(String(c.name).toLowerCase().trim());
                    if (c.slug) inactiveSet.add(String(c.slug).toLowerCase().trim());
                    if (c.id !== undefined) inactiveSet.add(String(c.id));
                }
            }

            for (const it of items) {
                const prod = allProds.find(p => String(p.id) === String(it.product_id || it.id));
                const catName = String((prod && (prod.category || prod.category_name)) || it.category || "").toLowerCase().trim();
                const catId = prod && prod.category_id !== undefined ? String(prod.category_id) : "";
                if (inactiveSet.has(catName) || (catId && inactiveSet.has(catId))) {
                    return res.status(400).json({
                        success: false,
                        message: `Category '${(prod && prod.category) || it.category || "Market Fresh"}' is currently unavailable for new orders.`
                    });
                }
                if (prod && prod.manual_out_of_stock === true) {
                    return res.status(409).json({
                        success: false,
                        error: "OUT_OF_STOCK",
                        message: `${prod.name || it.name} is currently out of stock.`
                    });
                }
                if (prod && prod.stock !== undefined && prod.stock !== null && Number(prod.stock) < Number(it.quantity || 1)) {
                    return res.status(409).json({
                        success: false,
                        error: "OUT_OF_STOCK",
                        message: `Insufficient stock for ${prod.name || it.name}. Available: ${prod.stock}`
                    });
                }
            }
        } catch (catValErr) {
            console.warn("[ORDER CATEGORY/STOCK CHECK WARN]", catValErr.message);
        }

        // Strict Master Switch Check: Cash on Delivery (COD) Validation (Module 4)
        const isCodOrder = String(payment_method || "").toLowerCase().includes("cod") ||
            String(payment_method || "").toLowerCase().includes("cash on delivery");
        if (isCodOrder && (req.body.is_prepaid_pickup === true || req.body.prepaid_pickup === true)) {
            return res.status(400).json({
                success: false,
                message: "Prepaid Pickup orders require online payment (COD is not allowed for Prepaid Pickup)."
            });
        }
        if (isCodOrder) {
            const { getDeliveryConfig } = require("../services/businessConfigService");
            const bConfig = await getDeliveryConfig();
            if (bConfig.cod_enabled === false) {
                return res.status(400).json({
                    success: false,
                    message: "Cash on Delivery (COD) is currently disabled by Admin. Please choose UPI QR or Online Payment."
                });
            }

            // Strict Customer Account Level COD Restriction Enforcement
            const { checkCustomerCodEligibility } = require("../services/codRiskService");
            const codCheck = await checkCustomerCodEligibility(user_id, customer_phone);
            if (!codCheck.eligible) {
                return res.status(400).json({
                    success: false,
                    cod_restricted: true,
                    message: codCheck.reason || "Cash on Delivery (COD) is unavailable for your account due to previous unaccepted deliveries. Please proceed with UPI QR or Online Payment."
                });
            }
        }

        // Order Idempotency Guard (Prevents double order submission for same payment reference)
        if (transaction_id && transaction_id.trim().length > 3) {
            const cleanTx = transaction_id.trim().toLowerCase();
            const existingOrder = getMockOrders().find(o =>
                ((o.transaction_id || o.transactionId || "").trim().toLowerCase() === cleanTx)
            );
            if (existingOrder) {
                console.log(`[ORDER DEDUP] Blocked duplicate order for transaction_id '${transaction_id}'. Returning existing order: ${existingOrder.id}`);
                return res.json({
                    success: true,
                    order: existingOrder,
                    message: "Order placed successfully! Pending payment verification."
                });
            }
        }

        let serviceableAreaId = null;
        if (order_type !== "pickup") {
            const addrVal = validateAddress(address);
            if (!addrVal.valid) {
                return res.status(400).json({ success: false, message: addrVal.message });
            }

            // Server-Side Serviceability Validation (shared geographic coverage + active service)
            const { checkServiceability } = require("../services/serviceabilityService");
            const sCheck = await checkServiceability({
                latitude: req.body.latitude || req.body.lat,
                longitude: req.body.longitude || req.body.lng,
                pincode: pincode,
                service_type,
                bypass_cache: true
            });
            const svcState2 = sCheck.services?.[service_type];
            if (!sCheck.serviceable || !svcState2?.available) {
                return res.status(400).json({
                    success: false,
                    serviceable: false,
                    code: "OUT_OF_SERVICE_AREA",
                    message: (svcState2 && svcState2.reason) || sCheck.message || `Sorry, ${service_type === MEAT_SERVICE ? "Kari & Catch" : "Thulirva"} does not deliver to this location yet.`
                });
            }
            if (sCheck.area) {
                serviceableAreaId = sCheck.area.id;
            }
        }

        if (customer_phone) {
            const phoneVal = validatePhone(customer_phone);
            if (!phoneVal.valid) {
                return res.status(400).json({ success: false, message: phoneVal.message });
            }
        }

        // Authoritative Cart Items & Pricing Validation
        const localProds = (() => {
            try {
                const prodFile = path.resolve(__dirname, "..", "data", "products.json");
                if (fs.existsSync(prodFile)) return JSON.parse(fs.readFileSync(prodFile, "utf-8"));
            } catch (_) { }
            return [];
        })();

        let subtotal = 0;
        for (const item of items) {
            const pId = Number(item.id || item.product_id);
            const reqQty = Math.max(1, parseInt(item.quantity) || 1);
            item.quantity = reqQty;

            let productRecord = null;
            try {
                if (pId) {
                    const dbRes = await pool.query("SELECT * FROM products WHERE id = $1", [pId]);
                    if (dbRes.rows && dbRes.rows.length > 0) {
                        productRecord = dbRes.rows[0];
                    }
                }
            } catch (_) { }

            if (!productRecord && pId) {
                productRecord = localProds.find(p => Number(p.id) === pId);
            }

            if (productRecord) {
                // Ensure product is active, not manually marked out-of-stock, and available
                if ((productRecord.status && productRecord.status !== "active") || productRecord.manual_out_of_stock === true) {
                    return res.status(409).json({
                        success: false,
                        error: "OUT_OF_STOCK",
                        message: `Product "${productRecord.name}" is currently out of stock.`
                    });
                }

                // Authoritative stock verification
                const curStock = Number(productRecord.stock || 0);
                if (curStock < reqQty) {
                    return res.status(409).json({
                        success: false,
                        error: "OUT_OF_STOCK",
                        message: `Cannot place order. "${productRecord.name}" only has ${curStock} items available in stock.`
                    });
                }

                // Authoritative server-side price enforcement (DB product & variant price)
                let authoritativePrice = Number(productRecord.price || 0);
                const vId = Number(item.variant_id || item.variantId);
                if (vId && !isNaN(vId)) {
                    const varRes = await pool.query(
                        "SELECT price FROM product_variants WHERE id = $1 AND product_id = $2 AND is_active = true LIMIT 1",
                        [vId, productRecord.id]
                    ).catch(() => ({ rows: [] }));
                    if (varRes.rows.length > 0 && varRes.rows[0].price !== null) {
                        authoritativePrice = Number(varRes.rows[0].price);
                    }
                }

                item.price = authoritativePrice;
                item.name = item.name || productRecord.name;
            } else if (!item.price || isNaN(Number(item.price))) {
                return res.status(400).json({
                    success: false,
                    message: `Invalid product in cart: ID ${pId}`
                });
            }

            subtotal += Number(item.price) * reqQty;
        }

        // 1. Delivery Availability Check (Morning, Evening, 24/7 or Temporarily Disabled)
        const { calculateDeliveryCharge, checkDeliveryAvailability } = require("../services/businessConfigService");
        if (order_type !== "pickup") {
            const avail = await checkDeliveryAvailability({ zone: delivery_zone });
            if (!avail.available && !avail.advance_ordering_enabled) {
                return res.status(400).json({
                    success: false,
                    message: avail.message || "Delivery is currently unavailable. Please check our next available delivery time."
                });
            }
        }

        // 1b. Authoritative server-side coupon validation (never trust client discount)
        if (coupon_code && String(coupon_code).trim().length > 0 && subtotal > 0) {
            const cleanCode = String(coupon_code).trim().toUpperCase();
            try {
                const cRes = await pool.query(
                    "SELECT * FROM coupons WHERE UPPER(code) = $1 AND status = 'active' LIMIT 1",
                    [cleanCode]
                );
                const cRow = cRes.rows?.[0];
                if (cRow) {
                    const cSvc = cRow.service_type && cRow.service_type !== "all"
                        ? normalizeServiceType(cRow.service_type, null, true)
                        : "all";
                    const notExpired = !cRow.expiry_date || new Date(cRow.expiry_date) >= new Date(new Date().setHours(0, 0, 0, 0));
                    const withinLimit = !cRow.usage_limit || Number(cRow.usage_count || 0) < Number(cRow.usage_limit);
                    const meetsMin = !cRow.min_order || subtotal >= Number(cRow.min_order);
                    const svcOk = cSvc === "all" || cSvc === service_type;
                    if (notExpired && withinLimit && meetsMin && svcOk) {
                        let d = 0;
                        if (cRow.discount_type === "percent") {
                            d = Math.round((subtotal * Number(cRow.discount_value || 0)) / 100);
                            if (Number(cRow.max_discount || 0) > 0 && d > Number(cRow.max_discount)) {
                                d = Number(cRow.max_discount);
                            }
                        } else {
                            d = Number(cRow.discount_value || 0);
                        }
                        discount_amount = Math.max(0, Math.min(subtotal, d));
                    }
                }
            } catch (_) {
                discount_amount = 0;
            }
        }

        // 2. Authoritative Dynamic Delivery Fee Calculation
        const chargeCalc = await calculateDeliveryCharge({
            subtotal,
            order_type,
            zone: delivery_zone,
            distance_km: req.body.distance_km || null
        });
        let delivery = chargeCalc.delivery_fee;
        let delivery_waiver_reason = chargeCalc.is_free_delivery ? (chargeCalc.reason || null) : null;

        // Cross-Service Benefit: Active Thulirva Milk Subscription -> FREE KC Delivery (backend validated ONLY!)
        if (service_type === "meat_seafood" && order_type !== "pickup" && delivery > 0 && authenticatedUserId) {
            try {
                const { checkFreeKcDeliveryEligibility } = require("../services/crossServiceBenefitService");
                const subBenefit = await checkFreeKcDeliveryEligibility({ userId: authenticatedUserId, subtotal });
                if (subBenefit.eligible) {
                    delivery = 0;
                    delivery_waiver_reason = subBenefit.label || "Thulirva Subscriber Benefit – Free KC Delivery";
                }
            } catch (_) {}
        }
        let total = Math.max(0, subtotal + delivery - discount_amount + tip_amount);

        // Server-side Loyalty Points & Wallet Validation (Never trust frontend amounts or unauth user_id)
        const rewardsService = require("../services/rewardsService");
        const rewardActorId = authenticatedUserId || null;
        let loyalty_points_redeemed = 0;
        let loyalty_discount = 0;
        let wallet_used = 0;

        if (rewardActorId && Number(req.body.redeem_loyalty_points || 0) > 0) {
            try {
                const lp = await rewardsService.previewLoyaltyRedemption(rewardActorId, req.body.redeem_loyalty_points, total);
                if (lp.eligible && lp.discount_amount > 0) {
                    loyalty_points_redeemed = lp.points;
                    loyalty_discount = lp.discount_amount;
                    total = Math.max(0, total - loyalty_discount);
                }
            } catch (lpErr) {
                console.warn("[LOYALTY PREVIEW WARN]", lpErr.message);
            }
        }

        if (rewardActorId && Number(req.body.use_wallet_amount || 0) > 0) {
            try {
                const rSum = await rewardsService.getCustomerRewardsSummary(rewardActorId);
                const availWal = Number(rSum.wallet?.available_balance || 0);
                const reqWal = Math.max(0, Number(req.body.use_wallet_amount) || 0);
                wallet_used = Math.round(Math.min(reqWal, availWal, total) * 100) / 100;
                if (wallet_used > 0) {
                    total = Math.max(0, Math.round((total - wallet_used) * 100) / 100);
                }
            } catch (wErr) {
                console.warn("[WALLET CHECKOUT WARN]", wErr.message);
            }
        }

        const savedProof = saveBase64Image(payment_proof);
        const order_number = generateUniqueOrderNumber();
        const pickup_location_id = req.body.pickup_location_id || 1;
        const pickup_location_name = req.body.pickup_location_name || (order_type === "pickup" ? "THULIRVA Farm Store" : null);
        const pickup_slot = req.body.pickup_slot || (order_type === "pickup" ? "7:00 AM - 9:00 AM" : null);

        let createdOrderId = null;
        let dbOrder = null;

        // Resolve valid integer user_id for PostgreSQL foreign key constraint to avoid transaction aborts
        let validUserId = null;
        if (user_id && !isNaN(Number(user_id)) && Number(user_id) > 0) {
            try {
                const uChk = await pool.query("SELECT id FROM users WHERE id = $1", [Number(user_id)]);
                if (uChk.rows.length > 0) validUserId = uChk.rows[0].id;
            } catch (_) { }
        }
        if (!validUserId && customer_email && customer_email.includes("@")) {
            try {
                const uEmail = await pool.query("SELECT id FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1", [customer_email.trim()]);
                if (uEmail.rows.length > 0) validUserId = uEmail.rows[0].id;
            } catch (_) { }
        }
        if (!validUserId && customer_phone && customer_phone.length >= 10) {
            try {
                const cleanPh = customer_phone.replace(/\D/g, "");
                const uPh = await pool.query("SELECT id FROM users WHERE REPLACE(phone, ' ', '') = $1 OR phone = $2 LIMIT 1", [cleanPh, customer_phone]);
                if (uPh.rows.length > 0) validUserId = uPh.rows[0].id;
            } catch (_) { }
        }
        // Auto-provision user account in PostgreSQL if not present so foreign key passes and order history links
        if (!validUserId && (customer_email || customer_phone)) {
            try {
                const newU = await pool.query(
                    `INSERT INTO users (name, email, phone, role) 
                     VALUES ($1, $2, $3, 'customer') 
                     ON CONFLICT (email) DO UPDATE SET phone = COALESCE(users.phone, EXCLUDED.phone) 
                     RETURNING id`,
                    [
                        customer_name || "Valued Customer",
                        customer_email || `user_${Date.now()}@thulirva.local`,
                        customer_phone || ""
                    ]
                );
                if (newU.rows.length > 0) validUserId = newU.rows[0].id;
            } catch (_) {
                validUserId = null;
            }
        }

        // PostgreSQL Transaction: Insert Order, Insert Items, Deduct Stock, Insert Status History
        try {
            const client = await pool.connect();
            try {
                await client.query("BEGIN");

                const orderInsertRes = await client.query(
                    `INSERT INTO orders (
                        order_number, user_id, customer_name, customer_phone, customer_email,
                        address, city, state, pincode, subtotal, delivery_charge, discount_amount, coupon_code, total,
                        payment_method, payment_status, order_status, transaction_id, payment_proof,
                        delivery_type, delivery_zone, pickup_location_id, pickup_location_name, pickup_slot, tip_amount,
                        service_type, is_preorder, scheduled_delivery_date, scheduled_slot_id, scheduled_slot_label, preparation_status
                    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31)
                    RETURNING *`,
                    [
                        order_number, validUserId, customer_name, customer_phone, customer_email,
                        address || (order_type === "pickup" ? "THULIRVA Farm Store, Thimmarajampettai, Kanchipuram" : "Doorstep Address"),
                        city || (order_type === "pickup" ? "Kanchipuram" : "Chennai"),
                        state || "Tamil Nadu",
                        pincode || (order_type === "pickup" ? "631601" : "600001"),
                        subtotal, delivery, discount_amount, coupon_code, total,
                        payment_method || "UPI QR (7904880944@superyes)",
                        transaction_id ? "Verification Pending" : "Awaiting Payment",
                        "pending",
                        transaction_id, savedProof || "",
                        order_type, delivery_zone,
                        pickup_location_id, pickup_location_name, pickup_slot, tip_amount,
                        service_type, service_type === "meat_seafood",
                        service_type === "meat_seafood" ? scheduled_delivery_date : null,
                        service_type === "meat_seafood" ? scheduled_slot_id : null,
                        service_type === "meat_seafood" ? scheduled_slot_label : null,
                        service_type === "meat_seafood" ? "confirmed" : null
                    ]
                );

                dbOrder = orderInsertRes.rows[0];
                createdOrderId = dbOrder.id;

                if (delivery_waiver_reason) {
                    await client.query(
                        "UPDATE orders SET delivery_waiver_reason = $1, free_delivery_applied = true WHERE id = $2",
                        [delivery_waiver_reason, createdOrderId]
                    ).catch(() => {});
                    dbOrder.delivery_waiver_reason = delivery_waiver_reason;
                    dbOrder.free_delivery_applied = true;
                }

                // Atomic Meat & Seafood Pre-Order Slot Capacity Reservation
                if (service_type === "meat_seafood" && validatedMeatSlot) {
                    const slotLock = await client.query(
                        `INSERT INTO meat_slot_bookings (slot_id, delivery_date, booked_count, updated_at)
                         VALUES ($1, $2::date, 1, CURRENT_TIMESTAMP)
                         ON CONFLICT (slot_id, delivery_date) DO UPDATE SET
                            booked_count = meat_slot_bookings.booked_count + 1,
                            updated_at = CURRENT_TIMESTAMP
                         WHERE meat_slot_bookings.booked_count < $3
                         RETURNING booked_count`,
                        [scheduled_slot_id, scheduled_delivery_date, Number(validatedMeatSlot.max_orders || 40)]
                    );
                    if (slotLock.rows.length === 0) {
                        const slotErr = new Error("Selected Meat & Seafood delivery slot is now full. Please pick another slot.");
                        slotErr.statusCode = 400;
                        throw slotErr;
                    }
                }

                // Insert items & deduct stock atomically
                for (const item of items) {
                    const rawProdId = item.id || item.product_id || null;
                    let validProdId = null;
                    if (rawProdId && !isNaN(Number(rawProdId))) {
                        const prCheck = await client.query("SELECT id FROM products WHERE id = $1", [Number(rawProdId)]).catch(() => ({ rows: [] }));
                        if (prCheck.rows.length > 0) validProdId = prCheck.rows[0].id;
                    }

                    const prodName = item.name || item.product_name || "THULIRVA Product";
                    const qty = Number(item.quantity || 1);
                    const prc = Number(item.price || 0);
                    const itmTot = qty * prc;

                    await client.query(
                        `INSERT INTO order_items (order_id, product_id, product_name, quantity, price, total, weight, image, cut_type, cleaning_option, special_instructions)
                         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
                        [
                            createdOrderId, validProdId, prodName, qty, prc, itmTot,
                            item.weight || "", item.image || "",
                            item.cut_type || item.cutType || null,
                            item.cleaning_option || item.cleaningOption || null,
                            item.special_instructions || item.specialInstructions || null
                        ]
                    );

                    // Atomic stock reduction (prevents overselling under concurrent checkouts)
                    if (validProdId) {
                        const stockRes = await client.query(
                            `UPDATE products 
                             SET stock = stock - $1, updated_at = CURRENT_TIMESTAMP 
                             WHERE id = $2
                               AND stock >= $1
                               AND COALESCE(manual_out_of_stock, false) = false
                             RETURNING id, name, stock`,
                            [qty, validProdId]
                        );
                        if (stockRes.rows.length === 0) {
                            const err = new Error(`"${prodName}" is out of stock or has insufficient quantity. Please update your cart.`);
                            err.statusCode = 409;
                            throw err;
                        }
                        if (Number(stockRes.rows[0].stock) <= 5) {
                            sendNotification({
                                title: "Low Stock Alert ⚠️",
                                message: `"${stockRes.rows[0].name}" stock is low (${stockRes.rows[0].stock} items remaining).`,
                                type: "low_stock",
                                targetId: validProdId.toString(),
                                forAdmin: true
                            }).catch(() => { });
                        }
                    }
                }

                // Initial status history
                await client.query(
                    `INSERT INTO order_status_history (order_id, status, comment)
                     VALUES ($1, 'pending', 'Order placed by customer')`,
                    [createdOrderId]
                );

                // Apply eligible Subscription Benefits atomically inside order transaction (backend validated!)
                const requestedEntitlementIds = Array.isArray(req.body.benefit_entitlement_ids)
                    ? req.body.benefit_entitlement_ids
                    : [];
                if (validUserId && requestedEntitlementIds.length > 0) {
                    const benefitsService = require("../services/subscriptionBenefitsService");
                    const appliedBen = await benefitsService.applyEntitlementsToOrder({
                        client,
                        userId: validUserId,
                        orderId: createdOrderId,
                        serviceType: service_type,
                        subtotal,
                        deliveryFee: delivery,
                        entitlementIds: requestedEntitlementIds
                    });
                    if (appliedBen.freeDeliveryApplied || appliedBen.discountAmount > 0 || appliedBen.freebieItems.length > 0) {
                        const updatedTotal = Math.max(0, Math.round((total - (delivery - appliedBen.deliveryFee) - appliedBen.discountAmount) * 100) / 100);
                        await client.query(
                            `UPDATE orders SET
                                delivery_charge = $1,
                                total = $2,
                                free_delivery_applied = $3,
                                free_delivery_entitlement_id = $4,
                                benefit_discount_amount = $5,
                                freebie_items = $6::jsonb,
                                benefit_redemption_ids = $7::jsonb
                             WHERE id = $8`,
                            [
                                appliedBen.deliveryFee,
                                updatedTotal,
                                appliedBen.freeDeliveryApplied,
                                appliedBen.freeDeliveryEntitlementId,
                                appliedBen.discountAmount,
                                JSON.stringify(appliedBen.freebieItems),
                                JSON.stringify(appliedBen.redemptionIds),
                                createdOrderId
                            ]
                        );
                        dbOrder.delivery_charge = appliedBen.deliveryFee;
                        dbOrder.total = updatedTotal;
                        dbOrder.free_delivery_applied = appliedBen.freeDeliveryApplied;
                        dbOrder.benefit_discount_amount = appliedBen.discountAmount;
                        dbOrder.freebie_items = appliedBen.freebieItems;
                    }
                }

                await client.query("COMMIT");
                client.release();
            } catch (txErr) {
                await client.query("ROLLBACK");
                client.release();
                console.error("Order Transaction Error:", txErr.message);
                return res.status(500).json({
                    success: false,
                    message: "Database failed to save order: " + txErr.message
                });
            }
        } catch (dbErr) {
            console.error("Database Connection Error on Order:", dbErr.message);
            // Only fall back if database is completely offline/unreachable
        }

        let fallbackId = Date.now();
        const numericIds = (getMockOrders() || []).map(o => Number(o.id)).filter(n => !isNaN(n) && n > 0);
        if (numericIds.length > 0) {
            fallbackId = Math.max(...numericIds) + 1;
        }
        const finalId = createdOrderId || fallbackId;

        const orderData = {
            id: finalId,
            order_number: order_number,
            orderNumber: order_number,
            user_id: validUserId || user_id,
            userId: validUserId || user_id,
            customer_name: customer_name,
            customerName: customer_name,
            customer_phone: customer_phone,
            customerPhone: customer_phone,
            customer_email: customer_email,
            customerEmail: customer_email,
            delivery_type: order_type,
            order_type: order_type,
            delivery_zone: delivery_zone,
            is_pickup: order_type === "pickup",
            pickup_location_id: pickup_location_id,
            pickup_location_name: pickup_location_name,
            pickup_slot: pickup_slot,
            delivery_slot: req.body.delivery_slot || req.body.deliverySlot || (order_type === "pickup" ? (pickup_slot || "7:00 AM - 9:00 AM") : null),
            deliverySlot: req.body.delivery_slot || req.body.deliverySlot || (order_type === "pickup" ? (pickup_slot || "7:00 AM - 9:00 AM") : null),
            delivery_slot_id: req.body.delivery_slot_id || req.body.deliverySlotId || null,
            deliverySlotId: req.body.delivery_slot_id || req.body.deliverySlotId || null,
            delivery_date: req.body.delivery_date || req.body.deliveryDate || null,
            deliveryDate: req.body.delivery_date || req.body.deliveryDate || null,
            delivery_start_time: req.body.delivery_start_time || req.body.deliveryStartTime || null,
            deliveryStartTime: req.body.delivery_start_time || req.body.deliveryStartTime || null,
            delivery_end_time: req.body.delivery_end_time || req.body.deliveryEndTime || null,
            deliveryEndTime: req.body.delivery_end_time || req.body.deliveryEndTime || null,
            address: address || (order_type === "pickup" ? "THULIRVA Farm Store, Thimmarajampettai, Kanchipuram" : "Doorstep Address"),
            city: city || (order_type === "pickup" ? "Kanchipuram" : "Chennai"),
            state: state || "Tamil Nadu",
            pincode: pincode || (order_type === "pickup" ? "631601" : "600001"),
            latitude: req.body.latitude || req.body.lat || null,
            longitude: req.body.longitude || req.body.lng || null,
            landmark: req.body.landmark || "",
            delivery_instructions: req.body.delivery_instructions || req.body.instructions || "",
            serviceable_area_id: serviceableAreaId,
            subtotal,
            delivery_charge: delivery,
            discount_amount,
            coupon_code,
            loyalty_points_redeemed,
            loyalty_discount,
            wallet_used,
            total,
            total_price: total,
            totalPrice: total,
            tip_amount: tip_amount,
            tipAmount: tip_amount,
            tip_for_partner: tip_amount,
            financial_breakdown: {
                customer_delivery_fee: chargeCalc.delivery_fee,
                partner_delivery_earning: chargeCalc.partner_delivery_earning,
                company_delivery_revenue: chargeCalc.company_delivery_revenue,
                company_funded_delivery_expense: chargeCalc.company_funded_delivery_expense,
                zone: chargeCalc.zone,
                order_type: chargeCalc.order_type,
                pricing_version: chargeCalc.pricing_version,
                calculated_at: chargeCalc.calculation_timestamp || new Date().toISOString()
            },
            payment_method: payment_method || "UPI QR (7904880944@superyes)",
            payment_status: transaction_id ? "Verification Pending" : "Awaiting Payment",
            transaction_id: transaction_id,
            transactionId: transaction_id,
            payment_proof: savedProof || "",
            paymentProof: savedProof || "",
            order_status: "pending",
            service_type: service_type,
            is_preorder: service_type === "meat_seafood",
            scheduled_delivery_date: service_type === "meat_seafood" ? scheduled_delivery_date : null,
            scheduled_slot_id: service_type === "meat_seafood" ? scheduled_slot_id : null,
            scheduled_slot_label: service_type === "meat_seafood" ? scheduled_slot_label : null,
            preparation_status: service_type === "meat_seafood" ? "confirmed" : null,
            created_at: dbOrder?.created_at ? new Date(dbOrder.created_at).toISOString() : new Date().toISOString(),
            items: items || []
        };

        const curMocks = getMockOrders(); curMocks.unshift(orderData); saveOrdersToDisk(curMocks);

        // Execute atomic wallet debit, loyalty redemption, and deposit record after order creation
        const rewardUid = orderData.user_id;
        if (rewardUid) {
            if (loyalty_points_redeemed > 0) {
                rewardsService.redeemLoyaltyPoints({
                    userId: rewardUid,
                    points: loyalty_points_redeemed,
                    orderId: finalId,
                    creditToWallet: false,
                    idempotencyKey: `ORD_LOY_RED_${finalId}`
                }).catch(e => console.warn("[LOYALTY REDEEM ORD ERR]", e.message));
            }
            if (wallet_used > 0) {
                rewardsService.debitWallet({
                    userId: rewardUid,
                    amount: wallet_used,
                    sourceType: "order_checkout",
                    referenceId: String(finalId),
                    idempotencyKey: `ORD_WAL_${finalId}`,
                    description: `Used wallet on order #${order_number}`
                }).catch(e => console.warn("[WALLET DEBIT ORD ERR]", e.message));
            }
            if (Number(req.body.deposit_amount_paid || 0) > 0) {
                rewardsService.createDepositRecord({
                    userId: rewardUid,
                    orderId: finalId,
                    productId: req.body.deposit_product_id || null,
                    containerType: req.body.deposit_container_type || "glass_bottle_1l",
                    depositAmountPaid: Number(req.body.deposit_amount_paid),
                    referenceCode: `DEP_ORD_${finalId}`,
                    status: "eligible",
                    notes: `Container deposit on order #${order_number}`
                }).catch(e => console.warn("[DEPOSIT RECORD ERR]", e.message));
            }
        }

        // Safely increment coupon usage count on successful order placement
        if (coupon_code) {
            pool.query("UPDATE coupons SET usage_count = usage_count + 1 WHERE UPPER(code) = UPPER($1)", [coupon_code.trim()]).catch(() => { });
        }

        // Instant admin notification with sound alert & customer notification
        notifyAdminNewOrder(orderData).catch(() => { });
        sendNotification({
            userId: orderData.user_id,
            title: service_type === "meat_seafood" ? "Kari & Catch Pre-Order Confirmed" : "Order Placed",
            message: `Your ${service_type === "meat_seafood" ? "Kari & Catch" : "Thulirva Daily Essentials"} order #${orderData.order_number || orderData.id} worth ₹${Number(orderData.total || 0).toFixed(0)} has been placed successfully.`,
            type: "order_status",
            targetId: orderData.id,
            serviceType: service_type,
            forAdmin: false
        }).catch(() => { });

        if (orderData.customer_email) {
            emailService.sendOrderLifecycleEmail({
                eventType: service_type === "meat_seafood" ? "preorder_confirmed" : "order_placed",
                order: orderData,
                serviceType: service_type
            }).catch(() => { });
            if (transaction_id || savedProof) {
                emailService.sendOrderLifecycleEmail({
                    eventType: "payment_pending",
                    order: orderData,
                    serviceType: service_type
                }).catch(() => { });
            }
        }

        // Instant auto-dispatch notification to delivery partner
        try {
            const { initiateSmartDispatch } = require("../services/dispatchEngine");
            initiateSmartDispatch(finalId).catch(err => console.warn("[AUTO-DISPATCH WARN]:", err.message));
        } catch (dispatchErr) {
            console.warn("[AUTO-DISPATCH REQUIRE ERR]:", dispatchErr.message);
        }

        // Reset any existing geofence state for fresh arrival tracking
        try {
            const { resetOrderGeofence } = require("../services/geofenceService");
            resetOrderGeofence(finalId);
        } catch (_) { }

        // Payment notifications if proof or transaction ID is present
        if (transaction_id || savedProof) {
            sendPaymentNotification({
                orderOrSub: orderData,
                status: "verification_required",
                amount: orderData.total,
                forAdmin: true
            }).catch(() => { });
            sendPaymentNotification({
                orderOrSub: orderData,
                status: "pending",
                amount: orderData.total,
                forAdmin: false
            }).catch(() => { });
        }

        res.json({ success: true, order: orderData });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
});

/* HELPER: Fetch orders with their items from PostgreSQL */
const { getPartnerById } = require("../services/deliveryPartnerService");

function calculateHaversineKm(lat1, lon1, lat2, lon2) {
    if (!lat1 || !lon1 || !lat2 || !lon2) return null;
    const p = 0.017453292519943295;
    const a = 0.5 - Math.cos((lat2 - lat1) * p) / 2 +
        Math.cos(lat1 * p) * Math.cos(lat2 * p) *
        (1 - Math.cos((lon2 - lon1) * p)) / 2;
    return 12742 * Math.asin(Math.sqrt(a));
}

function calculateEtaMinutes(distanceKm) {
    if (distanceKm == null || isNaN(distanceKm)) return null;
    return Math.min(45, Math.max(3, Math.round(distanceKm * 4.5)));
}

async function enrichOrderWithPartner(order) {
    if (!order) return order;
    const partnerId = order.partner_id || order.delivery_partner_id || null;
    let partnerData = {
        partner_id: null,
        partner_name: null,
        partner_phone: null,
        partner_photo: null,
        partner_vehicle: null,
        partner_rating: null,
        partner_latitude: null,
        partner_longitude: null,
        distance_km: null,
        eta_minutes: null,
        eta_display: "Calculating ETA"
    };

    if (partnerId) {
        try {
            const partner = await getPartnerById(partnerId);
            if (partner) {
                let pLat = null;
                let pLng = null;

                if (partner.is_online) {
                    try {
                        const { getPartnerLiveLocation } = require("../services/gpsService");
                        const live = await getPartnerLiveLocation(partnerId);
                        if (live && live.is_fresh && live.latitude && live.longitude) {
                            pLat = Number(live.latitude);
                            pLng = Number(live.longitude);
                        } else if (partner.current_latitude && partner.current_longitude) {
                            const upd = partner.location_updated_at ? new Date(partner.location_updated_at).getTime() : 0;
                            const ageSec = (Date.now() - upd) / 1000;
                            if (ageSec <= 300) {
                                pLat = Number(partner.current_latitude);
                                pLng = Number(partner.current_longitude);
                            }
                        }
                    } catch (_) { }
                }

                const cLat = order.latitude ? Number(order.latitude) : null;
                const cLng = order.longitude ? Number(order.longitude) : null;

                const dist = calculateHaversineKm(pLat, pLng, cLat, cLng);
                const etaMins = calculateEtaMinutes(dist);
                const etaDisplay = (dist != null && etaMins != null)
                    ? `ETA: ${etaMins} min (${dist.toFixed(1)} km)`
                    : (partner.is_online ? "Calculating ETA" : "Partner offline");

                partnerData = {
                    partner_id: partner.partner_id,
                    partner_name: partner.name,
                    partner_phone: partner.phone,
                    partner_photo: partner.profile_photo || null,
                    partner_vehicle: `${partner.vehicle_type || 'Electric Scooter'} (${partner.vehicle_number || ''})`.trim(),
                    partner_rating: Number(partner.rating) || 5.0,
                    partner_latitude: pLat,
                    partner_longitude: pLng,
                    distance_km: dist != null ? Number(dist.toFixed(1)) : null,
                    eta_minutes: etaMins,
                    eta_display: etaDisplay
                };
            }
        } catch (_) { }
    }

    return {
        ...order,
        ...partnerData
    };
}

async function enrichOrdersWithPartners(orders) {
    if (!Array.isArray(orders)) return [];
    return await Promise.all(orders.map(enrichOrderWithPartner));
}

async function getOrdersWithItems(whereClause = "", params = []) {
    try {
        const sql = `SELECT * FROM orders ${whereClause} ORDER BY created_at DESC`;
        const res = await pool.query(sql, params);
        if (res.rows.length === 0) return [];

        const orderIds = res.rows.map(r => r.id);
        const itemsRes = await pool.query(
            `SELECT * FROM order_items WHERE order_id = ANY($1::int[])`,
            [orderIds]
        );

        const itemsMap = {};
        for (const it of itemsRes.rows) {
            if (!itemsMap[it.order_id]) itemsMap[it.order_id] = [];
            itemsMap[it.order_id].push({
                id: it.id,
                product_id: it.product_id,
                name: it.product_name,
                product_name: it.product_name,
                quantity: it.quantity,
                price: Number(it.price),
                total: Number(it.total),
                weight: it.weight || "",
                image: it.image || "",
                cut_type: it.cut_type || "",
                cleaning_option: it.cleaning_option || "",
                special_instructions: it.special_instructions || ""
            });
        }

        return res.rows.map(o => ({
            ...o,
            items: itemsMap[o.id] || []
        }));
    } catch (err) {
        return [];
    }
}

function getOrderDateInKolkata(dateStr) {
    if (!dateStr) return null;
    try {
        const d = new Date(dateStr);
        if (isNaN(d.getTime())) return null;
        return d.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
    } catch (_) {
        return null;
    }
}

function computeOrderStats(ordersList) {
    const total = ordersList.length;
    let delivered = 0;
    let pending = 0;
    let cancelled = 0;
    let revenue = 0;

    for (const o of ordersList) {
        const s = (o.order_status || o.status || '').toLowerCase();
        if (s === 'delivered') {
            delivered++;
            revenue += Number(o.total || o.total_price || 0);
        } else if (s === 'cancelled') {
            cancelled++;
        } else {
            pending++;
        }
    }

    return { total, delivered, pending, cancelled, revenue };
}

/* GET ALL ORDERS (Admin Only) */
router.get("/", authenticateToken, adminOnly, async (req, res) => {
    try {
        const includeSubs = req.query.include_subscriptions === "true" || req.query.type === "all";
        const dateFilter = req.query.date ? req.query.date.trim() : null;
        const serviceTypeFilter = req.query.service_type ? req.query.service_type.toLowerCase().trim() : null;
        const orders = await getOrdersWithItems();
        const dbIds = new Set(orders.map(o => o.id.toString()));
        const memOrders = (getMockOrders() || []).filter(o => !dbIds.has(o.id.toString()));

        let allOrders = [...orders, ...memOrders].filter(o => {
            const isSub = (o.delivery_type === "subscription" || o.order_type === "subscription" || (o.id && o.id.toString().startsWith("SUB-")));
            return !isSub;
        }).map(o => ({
            ...o,
            order_type: "product"
        }));

        if (includeSubs) {
            const subsList = await subscriptionsRouter.getDirectSubscriptionsList();
            allOrders = [...allOrders, ...subsList];
        }

        if (dateFilter) {
            allOrders = allOrders.filter(o => getOrderDateInKolkata(o.created_at) === dateFilter);
        }

        if (serviceTypeFilter && serviceTypeFilter !== "all") {
            allOrders = allOrders.filter(o => (o.service_type || "daily_essentials").toLowerCase() === serviceTypeFilter);
        }

        const stats = computeOrderStats(allOrders);

        res.json({
            success: true,
            total: allOrders.length,
            stats,
            selected_date: dateFilter,
            orders: allOrders
        });
    } catch (err) {
        let memOrders = (getMockOrders() || []).map(o => ({ ...o, order_type: "product" }));
        const dateFilter = req.query.date ? req.query.date.trim() : null;
        if (dateFilter) {
            memOrders = memOrders.filter(o => getOrderDateInKolkata(o.created_at) === dateFilter);
        }
        const stats = computeOrderStats(memOrders);
        res.json({
            success: true,
            total: memOrders.length,
            stats,
            selected_date: dateFilter,
            orders: memOrders
        });
    }
});

/* ADMIN ALL ORDERS */
router.get("/admin/all", authenticateToken, adminOnly, async (req, res) => {
    try {
        const includeSubs = req.query.include_subscriptions === "true" || req.query.type === "all";
        const dateFilter = req.query.date ? req.query.date.trim() : null;
        const serviceTypeFilter = req.query.service_type ? req.query.service_type.toLowerCase().trim() : null;
        const orders = await getOrdersWithItems();
        const dbIds = new Set(orders.map(o => o.id.toString()));
        const memOrders = (getMockOrders() || []).filter(o => !dbIds.has(o.id.toString()));

        // Strict Product Orders partition: NEVER include subscriptions unless explicitly requested with include_subscriptions=true
        let allOrders = [...orders, ...memOrders].filter(o => {
            const isSub = (o.delivery_type === "subscription" || o.order_type === "subscription" || (o.id && o.id.toString().startsWith("SUB-")));
            return !isSub;
        }).map(o => ({
            ...o,
            order_type: "product"
        }));

        if (includeSubs) {
            try {
                const subRes = await pool.query("SELECT * FROM subscriptions ORDER BY created_at DESC");
                const subRows = subRes.rows || [];
                const subDbIds = new Set(subRows.map(r => r.id.toString()));
                const subsFilePath = path.resolve(__dirname, "..", "data", "subscriptions.json");
                let memSubs = [];
                if (fs.existsSync(subsFilePath)) {
                    try { memSubs = JSON.parse(fs.readFileSync(subsFilePath, "utf8")); } catch (_) { }
                }
                const extraSubs = (memSubs || []).filter(m => !subDbIds.has(m.id.toString()));
                const mappedSubs = [...subRows, ...extraSubs].map(s => ({
                    id: s.id,
                    user_id: s.user_id,
                    customer_name: s.customer_name,
                    customer_phone: s.customer_phone,
                    customer_email: s.customer_email,
                    total: Number(s.total_price) || 0,
                    delivery_type: "subscription",
                    order_type: "subscription",
                    payment_method: s.payment_method || "UPI Direct",
                    payment_status: s.payment_status || "Pending",
                    order_status: s.status || "Active",
                    transaction_id: s.transaction_id || "",
                    payment_proof: s.payment_proof || "",
                    created_at: s.created_at || s.start_date,
                    items: [{
                        id: s.id,
                        product_name: s.product_name,
                        name: s.product_name,
                        price: Number(s.total_price) || 0,
                        quantity: Number(s.quantity) || 1,
                        weight: `${s.frequency || "Daily"} • ${s.time_period || "Monthly"}`,
                        total: Number(s.total_price) || 0
                    }],
                    subscription_plan_name: s.product_name,
                    subscription_frequency: s.frequency,
                    subscription_quantity: s.quantity,
                    subscription_delivery_slot: s.delivery_slot,
                    address: s.address,
                    city: s.city,
                    raw_subscription: s
                }));
                allOrders = [...allOrders, ...mappedSubs];
            } catch (_) { }
        }

        if (dateFilter) {
            allOrders = allOrders.filter(o => getOrderDateInKolkata(o.created_at) === dateFilter);
        }

        if (serviceTypeFilter && serviceTypeFilter !== "all") {
            allOrders = allOrders.filter(o => (o.service_type || "daily_essentials").toLowerCase() === serviceTypeFilter);
        }

        allOrders.sort((a, b) => {
            const dateA = a.created_at ? new Date(a.created_at).getTime() : 0;
            const dateB = b.created_at ? new Date(b.created_at).getTime() : 0;
            if (dateA !== dateB) return dateB - dateA;
            const idA = parseInt(a.id, 10) || 0;
            const idB = parseInt(b.id, 10) || 0;
            return idB - idA;
        });
        const enrichedAll = await enrichOrdersWithPartners(allOrders);
        const stats = computeOrderStats(enrichedAll);
        return res.json({ success: true, total: enrichedAll.length, stats, selected_date: dateFilter, orders: enrichedAll });
    } catch (err) {
        let prodMocks = (getMockOrders() || []).filter(o => o.order_type !== "subscription" && !String(o.id).startsWith("SUB-"));
        const dateFilter = req.query.date ? req.query.date.trim() : null;
        if (dateFilter) {
            prodMocks = prodMocks.filter(o => getOrderDateInKolkata(o.created_at) === dateFilter);
        }
        const enrichedMocks = await enrichOrdersWithPartners(prodMocks);
        const stats = computeOrderStats(enrichedMocks);
        res.json({ success: true, total: enrichedMocks.length, stats, selected_date: dateFilter, orders: enrichedMocks });
    }
});

/* GET ALL PAYMENT VERIFICATIONS & PAYMENT RECORDS (ADMIN) */
router.get("/admin/verifications", authenticateToken, adminOnly, async (req, res) => {
    try {
        const orders = await getOrdersWithItems();
        const dbIds = new Set(orders.map(o => o.id.toString()));
        const memOrders = (getMockOrders() || []).filter(o => !dbIds.has(o.id.toString()));
        const allOrders = [...orders, ...memOrders];
        allOrders.sort((a, b) => {
            const dateA = a.created_at ? new Date(a.created_at).getTime() : 0;
            const dateB = b.created_at ? new Date(b.created_at).getTime() : 0;
            if (dateA !== dateB) return dateB - dateA;
            const idA = parseInt(a.id, 10) || 0;
            const idB = parseInt(b.id, 10) || 0;
            return idB - idA;
        });
        return res.json({ success: true, orders: allOrders });
    } catch (err) {
        res.json({ success: true, orders: getMockOrders() || [] });
    }
});

/* GET ALL PICKUP ORDERS */
router.get("/admin/pickup", authenticateToken, adminOnly, async (req, res) => {
    try {
        const orders = await getOrdersWithItems("WHERE LOWER(COALESCE(delivery_type, '')) = 'pickup'");
        const dbIds = new Set(orders.map(o => o.id.toString()));
        const memPickups = getMockOrders().filter(o => (o.delivery_type === "pickup" || o.is_pickup === true) && !dbIds.has(o.id.toString()));
        return res.json({ success: true, orders: [...orders, ...memPickups] });
    } catch { }

    const pickupList = getMockOrders().filter(o => o.delivery_type === "pickup" || o.is_pickup === true);
    res.json({ success: true, orders: pickupList });
});

/* USER ORDERS (Strict Customer Isolation) */
const resolveOrderSvc = (o) => {
    if (!o) return DAILY_SERVICE;
    if (o.service_type) return normalizeServiceType(o.service_type, DAILY_SERVICE, false);
    if (o.scheduled_slot_id || o.scheduled_slot_label || o.preparation_status) return MEAT_SERVICE;
    const items = Array.isArray(o.items) ? o.items : [];
    if (items.length && items.every(it => classifyProductService(it) === MEAT_SERVICE)) return MEAT_SERVICE;
    return DAILY_SERVICE;
};

const computeOrderCounts = (orders) => {
    const list = Array.isArray(orders) ? orders : [];
    let active = 0;
    let preorders = 0;
    let history = 0;
    for (const o of list) {
        const rawSt = String(o.preparation_status || o.order_status || o.status || "").toLowerCase();
        const isHist = (rawSt.includes("deliver") && !rawSt.includes("out")) || rawSt.includes("cancel") || rawSt.includes("reject");
        if (isHist) history++;
        else active++;
        if (o.scheduled_delivery_date || o.scheduled_slot_id || o.scheduled_slot_label) preorders++;
    }
    return { all: list.length, active, preorders, history };
};

const normalizeComparableUserId = (raw) => {
    const s = String(raw || "").trim().toLowerCase().replace(/^(usr|cus)-?/i, "");
    return s;
};

const isAdminUser = (u) => {
    const r = String(u?.role || "").toLowerCase().trim();
    return r === "admin" || r === "super_admin";
};

const userMatchesOrder = (u, o) => {
    if (!u || !o) return false;
    const myId = normalizeComparableUserId(u.id);
    const myEmail = String(u.email || "").toLowerCase().trim();
    const myPhone = String(u.phone || "").replace(/\D/g, "");
    const oId = normalizeComparableUserId(o.user_id || o.userId);
    const oEmail = String(o.customer_email || o.customerEmail || "").toLowerCase().trim();
    const oPhone = String(o.customer_phone || o.customerPhone || "").replace(/\D/g, "");
    if (myId && oId && myId === oId) return true;
    if (myEmail && oEmail && myEmail === oEmail) return true;
    if (myPhone && myPhone.length >= 10 && oPhone && (myPhone === oPhone || myPhone.endsWith(oPhone) || oPhone.endsWith(myPhone))) return true;
    return false;
};

async function queryOrdersForIdentity({ userNumericId, userEmail, userPhone, ident, cleanDigits, serviceTypeFilter }) {
    let whereClauses = [];
    let params = [];

    if (userNumericId) {
        params.push(userNumericId);
        whereClauses.push(`user_id = $${params.length}`);
    }
    if (userEmail) {
        params.push(userEmail);
        whereClauses.push(`LOWER(customer_email) = $${params.length}`);
    }
    if (userPhone && userPhone.length >= 10) {
        params.push(userPhone);
        whereClauses.push(`REPLACE(customer_phone, ' ', '') = $${params.length}`);
    }

    if (whereClauses.length === 0 && ident) {
        params.push(ident);
        whereClauses.push(`LOWER(COALESCE(user_id::text, '')) = $1 OR LOWER(customer_email) = $1`);
    }

    const whereSql = whereClauses.length
        ? `WHERE (${whereClauses.join(" OR ")}) AND (LOWER(COALESCE(delivery_type, '')) != 'subscription')`
        : "WHERE 1=0";
    let orders = [];
    try {
        orders = await getOrdersWithItems(whereSql, params);
    } catch (_) {
        orders = [];
    }

    const dbIds = new Set((orders || []).filter(o => o && o.id != null).map(o => o.id.toString()));
    const memOrders = (getMockOrders() || []).filter(o => {
        if (!o) return false;
        if (o.id != null && dbIds.has(o.id.toString())) return false;
        if ((o.delivery_type || "").toLowerCase() === "subscription") return false;
        if (o.id && o.id.toString().startsWith("SUB-")) return false;
        const oUid = normalizeComparableUserId(o.user_id || o.userId);
        const oEmail = (o.customer_email || o.customerEmail || "").toLowerCase().trim();
        const oPhone = (o.customer_phone || o.customerPhone || "").replace(/\D/g, "");

        if (userNumericId && oUid === String(userNumericId)) return true;
        if (userEmail && oEmail === userEmail) return true;
        if (userPhone && userPhone.length >= 10 && oPhone === userPhone) return true;
        if (ident && (oUid === normalizeComparableUserId(ident) || oEmail === ident || (cleanDigits && cleanDigits.length >= 10 && oPhone === cleanDigits))) return true;
        return false;
    });

    let allUserOrders = [...orders, ...memOrders].map(o => ({ ...o, service_type: resolveOrderSvc(o) }));
    if (serviceTypeFilter && serviceTypeFilter !== "all") {
        allUserOrders = allUserOrders.filter(o => o.service_type === serviceTypeFilter);
    }
    allUserOrders.sort((a, b) => {
        const dateA = a.created_at ? new Date(a.created_at).getTime() : 0;
        const dateB = b.created_at ? new Date(b.created_at).getTime() : 0;
        if (dateA !== dateB) return dateB - dateA;
        return (parseInt(b.id, 10) || 0) - (parseInt(a.id, 10) || 0);
    });
    return allUserOrders;
}

/* AUTHENTICATED CUSTOMER ORDERS — uses ONLY verified req.user from server-side JWT */
router.get("/my-orders", authenticateToken, async (req, res) => {
    try {
        const u = req.user || {};
        const rawId = normalizeComparableUserId(u.id);
        const userNumericId = rawId && /^\d+$/.test(rawId) ? parseInt(rawId, 10) : null;
        const userEmail = u.email ? String(u.email).toLowerCase().trim() : null;
        const userPhone = u.phone ? String(u.phone).replace(/\D/g, "") : null;
        const serviceTypeFilter = req.query.service_type
            ? (String(req.query.service_type).toLowerCase().trim() === "all"
                ? "all"
                : normalizeServiceType(req.query.service_type, DAILY_SERVICE, false))
            : DAILY_SERVICE;

        const filteredOrders = await queryOrdersForIdentity({
            userNumericId,
            userEmail,
            userPhone,
            ident: rawId || userEmail || userPhone || "",
            cleanDigits: userPhone || "",
            serviceTypeFilter
        });
        const enrichedUserOrders = await enrichOrdersWithPartners(filteredOrders);
        return res.json({
            success: true,
            customer_id: u.id,
            service_type: serviceTypeFilter,
            counts: computeOrderCounts(enrichedUserOrders),
            orders: enrichedUserOrders
        });
    } catch (err) {
        console.error("[ORDERS MY-ORDERS ERROR]", err.message);
        return res.status(500).json({ success: false, message: "Unable to load orders", orders: [], counts: { all: 0, active: 0, preorders: 0, history: 0 } });
    }
});

/* AUTHENTICATED + AUTHORIZED USER ORDERS BY IDENTIFIER (backward compatibility) */
router.get("/user/:identifier", authenticateToken, async (req, res) => {
    const rawIdent = req.params.identifier.trim();
    const ident = rawIdent.toLowerCase();
    const cleanDigits = rawIdent.replace(/\D/g, "");
    const isEmail = ident.includes("@");
    const isPhone = cleanDigits.length >= 10 && /^[6-9]\d{9}$/.test(cleanDigits);
    const isCusCode = ident.startsWith("cus-") || ident.startsWith("cus") || ident.startsWith("usr-") || ident.startsWith("usr");
    const parsedCusNum = isCusCode && cleanDigits.length > 0 ? parseInt(cleanDigits, 10) : null;
    const isNumericId = (!isEmail && !isPhone && !isNaN(Number(ident))) || (parsedCusNum != null && !isNaN(parsedCusNum));
    const effectiveNumericId = isNumericId ? (parsedCusNum != null ? parsedCusNum : Number(ident)) : null;

    // Authorization check: customers can ONLY read their own orders
    if (!isAdminUser(req.user)) {
        const callerId = normalizeComparableUserId(req.user?.id);
        const callerEmail = String(req.user?.email || "").toLowerCase().trim();
        const callerPhone = String(req.user?.phone || "").replace(/\D/g, "");
        const targetIdNorm = normalizeComparableUserId(rawIdent);
        const ownsTarget =
            (callerId && targetIdNorm && callerId === targetIdNorm) ||
            (callerEmail && isEmail && callerEmail === ident) ||
            (callerPhone && isPhone && (callerPhone === cleanDigits || callerPhone.endsWith(cleanDigits) || cleanDigits.endsWith(callerPhone)));
        if (!ownsTarget) {
            return res.status(403).json({
                success: false,
                code: "FORBIDDEN",
                message: "You are not authorized to access another customer's orders."
            });
        }
    }

    try {
        let matchedUser = null;
        if (effectiveNumericId) {
            const uRes = await pool.query("SELECT id, email, phone FROM users WHERE id = $1 LIMIT 1", [effectiveNumericId]).catch(() => ({ rows: [] }));
            if (uRes.rows.length > 0) matchedUser = uRes.rows[0];
        } else if (isEmail) {
            const uRes = await pool.query("SELECT id, email, phone FROM users WHERE LOWER(email) = $1 LIMIT 1", [ident]).catch(() => ({ rows: [] }));
            if (uRes.rows.length > 0) matchedUser = uRes.rows[0];
        } else if (isPhone) {
            const uRes = await pool.query("SELECT id, email, phone FROM users WHERE REPLACE(phone, ' ', '') = $1 OR phone = $2 LIMIT 1", [cleanDigits, rawIdent]).catch(() => ({ rows: [] }));
            if (uRes.rows.length > 0) matchedUser = uRes.rows[0];
        }

        const userNumericId = matchedUser ? matchedUser.id : (effectiveNumericId || null);
        const userEmail = matchedUser?.email ? matchedUser.email.toLowerCase().trim() : (isEmail ? ident : null);
        const userPhone = matchedUser?.phone ? matchedUser.phone.replace(/\D/g, "") : (isPhone ? cleanDigits : null);
        const rawSvcQuery = req.query.service_type !== undefined ? req.query.service_type : req.query.serviceType;
        const serviceTypeFilter = rawSvcQuery
            ? (String(rawSvcQuery).toLowerCase().trim() === "all"
                ? "all"
                : normalizeServiceType(rawSvcQuery, DAILY_SERVICE, false))
            : null;

        const allUserOrders = await queryOrdersForIdentity({
            userNumericId,
            userEmail,
            userPhone,
            ident,
            cleanDigits,
            serviceTypeFilter
        });
        const enrichedUserOrders = await enrichOrdersWithPartners(allUserOrders);
        return res.json({
            success: true,
            service_type: serviceTypeFilter || "all",
            counts: computeOrderCounts(enrichedUserOrders),
            orders: enrichedUserOrders
        });
    } catch (err) {
        console.error("[ORDERS USER QUERY ERROR]", err.message);
        return res.json({ success: true, orders: [], counts: { all: 0, active: 0, preorders: 0, history: 0 } });
    }
});

/* GET SINGLE ORDER BY ID OR ORDER NUMBER (authenticated + ownership + service_type isolation guard) */
router.get("/:id", authenticateToken, async (req, res) => {
    const idParam = req.params.id;
    const requestedSvc = req.query.service_type
        ? normalizeServiceType(req.query.service_type, null, false)
        : null;
    const checkAccess = (ord) => {
        if (!isAdminUser(req.user) && !userMatchesOrder(req.user, ord)) {
            return { ok: false, status: 403, code: "FORBIDDEN", message: "You do not have permission to view this order." };
        }
        const actual = resolveOrderSvc(ord);
        if (requestedSvc && actual !== requestedSvc) {
            return { ok: false, status: 403, code: "CROSS_SERVICE_ACCESS_DENIED", message: "This order does not belong to the requested service." };
        }
        return { ok: true, actual };
    };
    try {
        const numId = parseInt(idParam, 10);
        let orders = [];
        if (!isNaN(numId)) {
            orders = await getOrdersWithItems("WHERE id = $1", [numId]);
        }
        if (orders.length === 0) {
            orders = await getOrdersWithItems("WHERE order_number = $1", [idParam]);
        }
        if (orders.length > 0) {
            const access = checkAccess(orders[0]);
            if (!access.ok) {
                return res.status(access.status).json({
                    success: false,
                    code: access.code,
                    message: access.message
                });
            }
            // Synchronize with disk store if disk has newer live dispatch state
            const diskOrder = getMockOrders().find(o => o.id == idParam || o.order_number == idParam);
            if (diskOrder) {
                if (diskOrder.partner_id && !orders[0].partner_id) orders[0].partner_id = diskOrder.partner_id;
                if (diskOrder.order_status && orders[0].order_status === 'pending' && diskOrder.order_status !== 'pending') {
                    orders[0].order_status = diskOrder.order_status;
                    orders[0].status = diskOrder.order_status;
                }
            }
            const histRes = await pool.query(
                "SELECT * FROM order_status_history WHERE order_id = $1 ORDER BY created_at ASC",
                [orders[0].id]
            ).catch(() => ({ rows: [] }));
            const enriched = await enrichOrderWithPartner({ ...orders[0], service_type: access.actual });
            return res.json({ success: true, order: enriched, history: histRes.rows });
        }
    } catch { }

    const mem = getMockOrders().find(o => o.id == idParam || o.order_number == idParam);
    if (mem) {
        const access = checkAccess(mem);
        if (!access.ok) {
            return res.status(access.status).json({
                success: false,
                code: access.code,
                message: access.message
            });
        }
        const enriched = await enrichOrderWithPartner({ ...mem, service_type: access.actual });
        return res.json({ success: true, order: enriched, history: [] });
    }
    res.status(404).json({ success: false, message: "Order not found" });
});

async function getOrderForNotification(id) {
    try {
        const res = await pool.query("SELECT * FROM orders WHERE id::text = $1 OR order_number = $1", [id.toString()]);
        if (res.rows.length) return res.rows[0];
    } catch { }
    const diskList = getMockOrders();
    return diskList.find(o => o.id?.toString() === id?.toString() || o.order_number === id?.toString()) || null;
}

/* UPDATE ORDER STATUS (PUT & PATCH supported) */
const { validateTransition, normalizeStatus, recordStatusHistory, broadcastStatusChange } = require("../utils/deliveryStateMachine");

const updateOrderStatusHandler = async (req, res) => {
    const rawId = req.params.id;
    const numId = parseInt(rawId);
    const id = isNaN(numId) ? rawId : numId;
    const status = req.body.status || req.body.order_status;
    const payment_status = req.body.payment_status;
    const comment = req.body.comment || `Status updated to ${status}`;
    const partnerId = req.partner?.partner_id || req.body.partner_id || req.user?.partner_id;

    const currentOrders = getMockOrders();
    let order = currentOrders.find(o => o.id?.toString() === rawId.toString() || o.order_number === rawId.toString());
    if (!order) {
        order = await getOrderForNotification(rawId);
        if (order) currentOrders.unshift(order);
    }

    if (!order) {
        return res.status(404).json({ success: false, message: "Order not found" });
    }

    // Enforce mandatory delivery state machine
    if (status) {
        const check = validateTransition(order.order_status, status, {
            partnerId,
            orderPartnerId: order.partner_id,
            hasProof: Boolean(order.delivery_proof || req.body.imageBase64 || req.body.image || req.body.delivery_proof_url || req.body.proof),
            isAdmin: Boolean(req.user && (req.user.role === "admin" || req.user.role === "super_admin" || req.user.role === "order_manager"))
        });

        if (!check.valid) {
            return res.status(check.status).json({
                success: false,
                error_code: check.code,
                message: check.message
            });
        }
    }

    const normStatus = status ? normalizeStatus(status) : order.order_status;

    try {
        if (normStatus && payment_status) {
            await pool.query(
                `UPDATE orders 
                 SET order_status = $1, payment_status = $2,
                     partner_id = COALESCE(NULLIF(partner_id, ''), $4),
                     delivered_at = CASE WHEN $1 = 'delivered' THEN NOW() ELSE delivered_at END,
                     updated_at = CURRENT_TIMESTAMP 
                 WHERE id::text = $3 OR order_number = $3`,
                [normStatus, payment_status, rawId.toString(), partnerId || null]
            );
        } else if (normStatus) {
            await pool.query(
                `UPDATE orders 
                 SET order_status = $1, 
                     partner_id = COALESCE(NULLIF(partner_id, ''), $3),
                     delivered_at = CASE WHEN $1 = 'delivered' THEN NOW() ELSE delivered_at END,
                     updated_at = CURRENT_TIMESTAMP 
                 WHERE id::text = $2 OR order_number = $2`,
                [normStatus, rawId.toString(), partnerId || null]
            );
        } else if (payment_status) {
            await pool.query(
                `UPDATE orders SET payment_status = $1, updated_at = CURRENT_TIMESTAMP WHERE id::text = $2 OR order_number = $2`,
                [payment_status, rawId.toString()]
            );
        }

        if (normStatus) {
            await recordStatusHistory({
                orderId: order.id || rawId,
                status: normStatus,
                partnerId: partnerId || order.partner_id,
                notes: comment
            });
        }
    } catch (err) {
        console.error("Order status update DB error:", err.message);
    }

    if (status) {
        order.order_status = normStatus;
        order.status = normStatus;
        if (partnerId && !order.partner_id) order.partner_id = partnerId;

        if (normStatus === "delivered") {
            order.delivered_at = new Date().toISOString();
            if (order.partner_id) {
                try {
                    const { getPartnerById, savePartner } = require("../services/deliveryPartnerService");
                    const partner = await getPartnerById(order.partner_id);
                    if (partner) {
                        partner.total_deliveries_count = (partner.total_deliveries_count || 0) + 1;
                        partner.today_deliveries_count = (partner.today_deliveries_count || 0) + 1;
                        await savePartner(partner);
                    }
                } catch (_) { }
            }
        }
    }
    if (payment_status) order.payment_status = payment_status;
    saveOrdersToDisk(currentOrders);

    // Real-time Socket Updates via state machine
    try {
        broadcastStatusChange({
            orderId: rawId,
            status: normStatus,
            partnerId: order.partner_id,
            userId: order.user_id,
            additionalData: { delivered_at: order.delivered_at }
        });
    } catch (_) { }

    if (status) {
        notifyOrderStatusChange(order, normStatus).catch(e => {
            console.error("[NOTIFY STATUS CHANGE ERROR]", e.message);
        });
        if (normStatus === "delivered" && order.user_id) {
            const rewardsService = require("../services/rewardsService");
            const amt = Number(order.subtotal || order.total || 0);
            rewardsService.awardCashbackForOrder({
                userId: order.user_id,
                orderId: order.id,
                orderAmount: amt,
                items: order.items || [],
                trigger: "on_delivery"
            }).catch(() => { });
            if (String(order.payment_status || "").toLowerCase() === "verified") {
                rewardsService.awardLoyaltyPoints({
                    userId: order.user_id,
                    orderId: order.id,
                    orderAmount: amt,
                    isPaid: true
                }).catch(() => { });
            }
            try {
                require("../services/subscriptionBenefitsService").processOrderDeliveredRewards(order).catch(() => { });
            } catch (_) { }
        }
    }

    res.json({ success: true, message: "Order updated successfully", order });
};

/* VERIFY PAYMENT (ADMIN / PAYMENT STAFF) */
const verifyPaymentHandler = async (req, res) => {
    const rawId = req.params.id;
    if (rawId && rawId.toString().startsWith("SUB-")) {
        return res.status(400).json({
            success: false,
            message: `ID ${rawId} is a subscription. Please use /api/subscriptions/${rawId.toString().replace('SUB-', '')}/verify-payment`
        });
    }
    const numId = parseInt(rawId);
    const id = isNaN(numId) ? -1 : numId;
    const verifiedBy = req.user?.email || req.user?.name || req.body.verified_by || req.body.staff_name || "THULIRVA Operations";

    // Prevent duplicate verification
    try {
        const chk = await pool.query("SELECT id, payment_status FROM orders WHERE id = $1 OR order_number = $2 LIMIT 1", [id, rawId]);
        if (chk.rows[0] && ["verified", "paid"].includes(String(chk.rows[0].payment_status || "").toLowerCase())) {
            return res.status(409).json({
                success: false,
                already_verified: true,
                message: "Payment for this order is already verified."
            });
        }
    } catch (_) { }
    const existingMem = getMockOrders().find(o => o.id == rawId || o.id == id || o.order_number == rawId);
    if (existingMem && ["verified", "paid"].includes(String(existingMem.payment_status || "").toLowerCase())) {
        return res.status(409).json({
            success: false,
            already_verified: true,
            message: "Payment for this order is already verified."
        });
    }

    try {
        await pool.query(
            `UPDATE orders SET
                payment_status = 'verified',
                order_status = CASE WHEN delivery_type = 'pickup' THEN 'ready_for_pickup' ELSE 'processing' END,
                verified_at = CURRENT_TIMESTAMP,
                verified_by = $1,
                updated_at = CURRENT_TIMESTAMP
             WHERE id = $2 OR order_number = $3`,
            [verifiedBy, id, rawId]
        );
        if (id > 0) {
            await pool.query(
                `INSERT INTO order_status_history (order_id, status, comment)
                 VALUES ($1, 'payment_verified', $2)`,
                [id, `Payment verified by ${verifiedBy}`]
            ).catch(() => { });
        }
    } catch (err) {
        console.error("Verify payment DB error:", err.message);
        await pool.query(
            `UPDATE orders SET payment_status = 'verified', order_status = 'processing' WHERE id = $1`,
            [id]
        ).catch(async () => {
            await pool.query(
                `UPDATE orders SET payment_status = 'verified' WHERE id = $1`,
                [id]
            ).catch(e => console.error("Verify fallback error:", e.message));
        });
    }

    const mockList = getMockOrders();
    const memOrder = mockList.find(o => o.id == rawId || o.id == id || o.order_number == rawId);
    const crypto = require("crypto");
    const isPickupOrd = (memOrder && (memOrder.delivery_type === "pickup" || memOrder.is_pickup || memOrder.is_prepaid_pickup)) || false;
    const todayStr = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    const generatedPickupId = `PKP-${todayStr}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;

    if (memOrder) {
        memOrder.payment_status = "verified";
        memOrder.order_status = memOrder.delivery_type === "pickup" ? "ready_for_pickup" : "processing";
        memOrder.verified_at = new Date().toISOString();
        memOrder.verified_by = verifiedBy;
        if (isPickupOrd && !memOrder.pickup_id) {
            memOrder.pickup_id = generatedPickupId;
            memOrder.pickup_generated_at = new Date().toISOString();
            memOrder.pickup_expires_at = new Date(Date.now() + 48 * 3600 * 1000).toISOString();
        }
        saveOrdersToDisk(mockList);
    }

    const order = (await getOrderForNotification(id)) || memOrder;
    if (order) {
        order.payment_status = "verified";
        order.order_status = order.delivery_type === "pickup" ? "ready_for_pickup" : "processing";
        order.verified_at = new Date().toISOString();
        order.verified_by = verifiedBy;
        if ((order.delivery_type === "pickup" || order.is_pickup || order.is_prepaid_pickup) && !order.pickup_id) {
            order.pickup_id = (memOrder && memOrder.pickup_id) || generatedPickupId;
            order.pickup_generated_at = new Date().toISOString();
            order.pickup_expires_at = new Date(Date.now() + 48 * 3600 * 1000).toISOString();
            try {
                await pool.query(
                    "UPDATE orders SET pickup_id = COALESCE(pickup_id, $1), pickup_generated_at = COALESCE(pickup_generated_at, CURRENT_TIMESTAMP), pickup_expires_at = COALESCE(pickup_expires_at, CURRENT_TIMESTAMP + INTERVAL '48 hours') WHERE id = $2 OR order_number = $3",
                    [order.pickup_id, id, rawId]
                );
            } catch (_) { }
        }
        notifyOrderStatusChange(order, order.order_status).catch(e => {
            console.error("[NOTIFY PAYMENT VERIFIED ERROR]", e.message);
        });
        sendPaymentNotification({ orderOrSub: order, status: "verified", amount: order.total }).catch(() => { });
        saveOrdersToDisk(getMockOrders());
        if (order.user_id) {
            const rewardsService = require("../services/rewardsService");
            const amt = Number(order.subtotal || order.total || 0);
            rewardsService.awardLoyaltyPoints({
                userId: order.user_id,
                orderId: order.id,
                orderAmount: amt,
                isPaid: true
            }).catch(() => { });
            rewardsService.awardCashbackForOrder({
                userId: order.user_id,
                orderId: order.id,
                orderAmount: amt,
                items: order.items || [],
                trigger: "on_payment"
            }).catch(() => { });
        }
    }

    try {
        const rewardsService = require("../services/rewardsService");
        await rewardsService.recordAuditLog({
            adminId: req.user?.id || null,
            adminEmail: verifiedBy,
            module: "payment_verification",
            action: "verify_payment",
            reason: `Verified payment for order ${rawId}`,
            afterState: { order_id: order?.id || rawId, payment_status: "verified", verified_by: verifiedBy, verified_at: new Date().toISOString() }
        });
    } catch (_) { }

    res.json({ success: true, message: "Payment verified successfully", order });
};
router.put("/:id/verify-payment", authenticateToken, adminOnly, verifyPaymentHandler);
router.post("/:id/verify-payment", authenticateToken, adminOnly, verifyPaymentHandler);

/* REJECT PAYMENT (ADMIN / PAYMENT STAFF) */
const rejectPaymentHandler = async (req, res) => {
    const rawId = req.params.id;
    if (rawId && rawId.toString().startsWith("SUB-")) {
        return res.status(400).json({
            success: false,
            message: `ID ${rawId} is a subscription. Please use /api/subscriptions/${rawId.toString().replace('SUB-', '')}/reject-payment`
        });
    }
    const numId = parseInt(rawId);
    const id = isNaN(numId) ? -1 : numId;
    const reason = String(req.body.rejection_reason || req.body.reason || "").trim();
    if (!reason) {
        return res.status(400).json({
            success: false,
            message: "Rejection reason is required."
        });
    }
    const rejectedBy = req.user?.email || req.user?.name || req.body.rejected_by || "THULIRVA Operations";

    try {
        await pool.query(
            `UPDATE orders SET
                payment_status = 'rejected',
                rejection_reason = $1,
                updated_at = CURRENT_TIMESTAMP
             WHERE id = $2 OR order_number = $3`,
            [reason, id, rawId]
        );
        if (id > 0) {
            await pool.query(
                `INSERT INTO order_status_history (order_id, status, comment)
                 VALUES ($1, 'payment_rejected', $2)`,
                [id, `Payment rejected: ${reason}`]
            ).catch(() => { });
        }
    } catch (err) {
        console.error("Reject payment DB error:", err.message);
        await pool.query(
            `UPDATE orders SET payment_status = 'rejected' WHERE id = $1`,
            [id]
        ).catch(e => console.error("Reject fallback error:", e.message));
    }

    const memOrder = getMockOrders().find(o => o.id == rawId || o.id == id || o.order_number == rawId);
    if (memOrder) {
        memOrder.payment_status = "rejected";
        memOrder.rejection_reason = reason;
    }

    const order = (await getOrderForNotification(id)) || memOrder;
    if (order) {
        order.payment_status = "rejected";
        order.rejection_reason = reason;
        notifyOrderStatusChange(order, "payment_rejected").catch(e => {
            console.error("[NOTIFY PAYMENT REJECTED ERROR]", e.message);
        });
        sendPaymentNotification({ orderOrSub: order, status: "rejected", amount: order.total, reason }).catch(() => { });
        saveOrdersToDisk(getMockOrders());
    }

    try {
        const rewardsService = require("../services/rewardsService");
        await rewardsService.recordAuditLog({
            adminId: req.user?.id || null,
            adminEmail: rejectedBy,
            module: "payment_verification",
            action: "reject_payment",
            reason,
            afterState: { order_id: order?.id || rawId, payment_status: "rejected", rejected_by: rejectedBy, rejected_at: new Date().toISOString(), rejection_reason: reason }
        });
    } catch (_) { }

    res.json({ success: true, message: "Payment rejected", reason, order });
};
router.put("/:id/reject-payment", authenticateToken, adminOnly, rejectPaymentHandler);
router.post("/:id/reject-payment", authenticateToken, adminOnly, rejectPaymentHandler);

/* CANCEL ORDER (ADMIN & OWNING CUSTOMER with Automatic Stock Restoration) */
const cancelOrderHandler = async (req, res) => {
    const id = parseInt(req.params.id);
    const reason = req.body.reason || req.body.cancellation_reason || "Cancelled by customer/admin";
    const reqRole = String(req.user?.role || "").toLowerCase();
    const isAdminUser = ["super_admin", "admin", "employee"].includes(reqRole);

    try {
        const orderRes = await pool.query("SELECT * FROM orders WHERE id = $1", [id]);
        if (orderRes.rows.length) {
            const currentOrder = orderRes.rows[0];
            if (!isAdminUser && String(currentOrder.user_id || "") !== String(req.user?.id || "")) {
                return res.status(403).json({ success: false, message: "You are not authorized to cancel this order." });
            }
            const curSt = String(currentOrder.order_status || "").toLowerCase();
            if (curSt === "delivered" || curSt === "collected" || curSt === "completed") {
                return res.status(400).json({ success: false, message: "Delivered orders cannot be cancelled." });
            }
            // Restore product stock if not already restored
            if (!currentOrder.stock_restored) {
                const itemsRes = await pool.query("SELECT * FROM order_items WHERE order_id = $1", [id]);
                for (const it of itemsRes.rows) {
                    if (it.product_id) {
                        await pool.query(
                            "UPDATE products SET stock = stock + $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2",
                            [Number(it.quantity || 1), it.product_id]
                        );
                    }
                }
            }

            await pool.query(
                `UPDATE orders SET
                    order_status = 'cancelled',
                    cancellation_reason = $1,
                    stock_restored = true,
                    updated_at = CURRENT_TIMESTAMP
                 WHERE id = $2`,
                [reason, id]
            );

            await pool.query(
                `INSERT INTO order_status_history (order_id, status, comment)
                 VALUES ($1, 'cancelled', $2)`,
                [id, `Order cancelled: ${reason}`]
            ).catch(() => { });
        }
    } catch (err) {
        console.error("Cancel order DB error:", err.message);
    }

    const cancelMocks = getMockOrders();
    const cancelMem = cancelMocks.find(o => o.id == id || o.id == req.params.id || o.order_number == req.params.id);
    if (cancelMem) {
        cancelMem.order_status = "cancelled";
        cancelMem.cancellation_reason = reason;
        cancelMem.stock_restored = true;
        saveOrdersToDisk(cancelMocks);
    }

    const order = (await getOrderForNotification(id)) || cancelMem;
    if (order) {
        order.order_status = "cancelled";
        order.cancellation_reason = reason;
        order.stock_restored = true;
        notifyOrderStatusChange(order, "cancelled").catch(e => {
            console.error("[NOTIFY CANCEL ERROR]", e.message);
        });
        sendNotification({
            title: "Order Cancelled ❌",
            message: `Order #${order.order_number || order.id} has been cancelled (${reason}).`,
            type: "order_cancelled",
            targetId: order.id,
            forAdmin: true
        }).catch(() => { });
        if (order.user_id) {
            const rewardsService = require("../services/rewardsService");
            rewardsService.reverseLoyaltyForOrder(order.user_id, order.id, reason).catch(() => { });
            try {
                require("../services/subscriptionBenefitsService").reverseBenefitsForOrder(order.id, reason).catch(() => { });
            } catch (_) { }
            if (Number(order.wallet_used || 0) > 0) {
                rewardsService.creditWallet({
                    userId: order.user_id,
                    amount: Number(order.wallet_used),
                    sourceType: "refund",
                    referenceId: String(order.id),
                    idempotencyKey: `ORD_REFUND_${order.id}`,
                    description: `Wallet refund for cancelled order #${order.order_number || order.id}`
                }).catch(() => { });
            }
        }
    }

    res.json({ success: true, message: "Order cancelled successfully and stock restored.", order });
};
router.put("/:id/cancel", authenticateToken, cancelOrderHandler);
router.post("/:id/cancel", authenticateToken, cancelOrderHandler);

/* MARK PICKUP READY */
router.put("/:id/ready-pickup", authenticateToken, adminOnly, async (req, res) => {
    const id = parseInt(req.params.id);
    try {
        await pool.query(`UPDATE orders SET order_status = 'ready_for_pickup', updated_at = CURRENT_TIMESTAMP WHERE id = $1`, [id]);
    } catch { }

    const pickupMocks = getMockOrders();
    const pickupMem = pickupMocks.find(o => o.id == id || o.id == req.params.id || o.order_number == req.params.id);
    if (pickupMem) {
        pickupMem.order_status = "ready_for_pickup";
        pickupMem.updated_at = new Date().toISOString();
        saveOrdersToDisk(pickupMocks);
    }

    const order = (await getOrderForNotification(id)) || pickupMem;
    if (order) {
        order.order_status = "ready_for_pickup";
        notifyOrderStatusChange(order, "ready_for_pickup").catch(e => {
            console.error("[NOTIFY READY PICKUP ERROR]", e.message);
        });
    }

    res.json({
        success: true,
        message: "Order marked ready for pickup. Customer notified.",
        order
    });
});

/* MARK PICKUP COLLECTED */
router.put("/:id/collect-pickup", authenticateToken, adminOnly, async (req, res) => {
    const rawId = req.params.id;
    const id = parseInt(rawId);
    const collectedBy = req.body.collected_by || req.body.staff_name || req.user?.email || "Farm Store Staff";
    const staffId = String(req.user?.id || "admin");

    let targetOrder = null;
    try {
        const q = await pool.query("SELECT * FROM orders WHERE id = $1 OR order_number = $2 OR pickup_id = $2 LIMIT 1", [isNaN(id) ? -1 : id, rawId]);
        if (q.rows[0]) targetOrder = q.rows[0];
    } catch (_) { }
    if (!targetOrder) {
        targetOrder = getMockOrders().find(o => o.id == rawId || o.id == id || o.order_number == rawId || o.pickup_id == rawId) || null;
    }

    if (!targetOrder) {
        return res.status(404).json({ success: false, message: "Pickup order not found." });
    }
    if (String(targetOrder.order_status || "").toLowerCase() === "collected") {
        return res.status(409).json({ success: false, message: "Duplicate collection rejected: this pickup order has already been collected." });
    }
    if (["cancelled", "expired"].includes(String(targetOrder.order_status || "").toLowerCase())) {
        return res.status(400).json({ success: false, message: `Cannot collect an order with status '${targetOrder.order_status}'.` });
    }
    if (String(targetOrder.payment_status || "").toLowerCase() !== "verified") {
        return res.status(400).json({ success: false, message: "Unpaid order cannot be collected. Verify payment first." });
    }

    try {
        await pool.query(
            `UPDATE orders SET
                order_status = 'collected',
                pickup_collected_at = CURRENT_TIMESTAMP,
                pickup_collected_by = $1,
                pickup_collected_staff_id = $2,
                updated_at = CURRENT_TIMESTAMP
             WHERE id = $3 OR order_number = $4 OR pickup_id = $4`,
            [collectedBy, staffId, isNaN(id) ? -1 : id, rawId]
        );
    } catch { }

    const memOrd = getMockOrders().find(o => o.id == targetOrder.id);
    if (memOrd) {
        memOrd.order_status = "collected";
        memOrd.pickup_collected_at = new Date().toISOString();
        memOrd.pickup_collected_by = collectedBy;
        memOrd.pickup_collected_staff_id = staffId;
        saveOrdersToDisk(getMockOrders());
    }

    const order = (await getOrderForNotification(targetOrder.id)) || memOrd || targetOrder;
    if (order) {
        order.order_status = "collected";
        order.pickup_collected_at = new Date().toISOString();
        order.pickup_collected_by = collectedBy;
        order.pickup_collected_staff_id = staffId;
        notifyOrderStatusChange(order, "collected").catch(e => {
            console.error("[NOTIFY COLLECTED ERROR]", e.message);
        });
    }

    res.json({
        success: true,
        message: "Order successfully marked as collected",
        order
    });
});

/* CUSTOMER DELIVERY PARTNER RATING */
router.post("/:id/rate", async (req, res) => {
    try {
        const orderId = req.params.id;
        const { rating, feedback, tags } = req.body;

        const ratingNum = Number(rating);
        if (isNaN(ratingNum) || ratingNum < 1 || ratingNum > 5) {
            return res.status(400).json({ success: false, message: "Valid rating between 1 and 5 stars is required." });
        }

        // Find order from disk/DB
        let order = (getMockOrders() || []).find(o => o.id?.toString() === orderId.toString() || o.order_number === orderId);
        try {
            const numericOrderId = /^\d+$/.test(String(orderId)) ? Number(orderId) : null;
            const dbRes = numericOrderId !== null
                ? await pool.query("SELECT * FROM orders WHERE id = $1 OR order_number = $2", [numericOrderId, String(orderId)])
                : await pool.query("SELECT * FROM orders WHERE order_number = $1", [String(orderId)]);
            if (dbRes.rows.length > 0) order = dbRes.rows[0];
        } catch (_) { }

        if (!order) {
            return res.status(404).json({ success: false, message: "Order not found." });
        }

        if (order.order_status !== "delivered") {
            return res.status(400).json({ success: false, message: "Ratings can only be submitted for delivered orders." });
        }

        if (order.rating) {
            return res.status(400).json({ success: false, message: "This order has already been rated." });
        }

        const partnerId = order.partner_id || "THU-DP-0001";
        const ratedAt = new Date().toISOString();

        // Update order with rating
        order.rating = ratingNum;
        order.feedback = feedback || "";
        order.rating_tags = tags || [];
        order.rated_at = ratedAt;
        saveOrdersToDisk(getMockOrders());

        try {
            await pool.query(`
                ALTER TABLE orders ADD COLUMN IF NOT EXISTS rating NUMERIC(3,2);
                ALTER TABLE orders ADD COLUMN IF NOT EXISTS feedback TEXT;
                ALTER TABLE orders ADD COLUMN IF NOT EXISTS rating_tags TEXT[];
                ALTER TABLE orders ADD COLUMN IF NOT EXISTS rated_at TIMESTAMP;
                UPDATE orders SET rating = $1, feedback = $2, rated_at = NOW() WHERE id = $3;
            `, [ratingNum, feedback || "", order.id]);
        } catch (_) { }

        // Recalculate partner's real average rating across all their delivered rated orders
        const partnersFile = path.resolve(__dirname, "..", "data", "delivery_partners.json");
        let partners = [];
        try {
            if (fs.existsSync(partnersFile)) {
                partners = JSON.parse(fs.readFileSync(partnersFile, "utf-8"));
            }
        } catch (_) { }

        const partner = partners.find(p => p.partner_id === partnerId);
        let newAverage = ratingNum;
        let ratingsCount = 1;

        if (partner) {
            const allPartnerOrders = (getMockOrders() || []).filter(o => o.partner_id === partnerId && o.rating > 0);
            if (allPartnerOrders.length > 0) {
                const sum = allPartnerOrders.reduce((acc, curr) => acc + Number(curr.rating), 0);
                newAverage = Number((sum / allPartnerOrders.length).toFixed(2));
                ratingsCount = allPartnerOrders.length;
            }
            partner.rating = newAverage;
            partner.ratings_count = ratingsCount;
            fs.writeFileSync(partnersFile, JSON.stringify(partners, null, 2), "utf-8");

            try {
                await pool.query(
                    "UPDATE delivery_partners SET rating = $1 WHERE partner_id = $2",
                    [newAverage, partnerId]
                );
            } catch (_) { }
        }

        // Real-time broadcast
        try {
            const { emitToAdmin, emitToPartner } = require("../services/socketService");
            if (typeof emitToAdmin === "function") {
                emitToAdmin("partner_rating_updated", {
                    order_id: orderId,
                    partner_id: partnerId,
                    rating: newAverage,
                    ratings_count: ratingsCount,
                    feedback: feedback || ""
                });
            }
            if (typeof emitToPartner === "function") {
                emitToPartner(partnerId, "rating_received", {
                    order_id: orderId,
                    rating: ratingNum,
                    new_average: newAverage,
                    feedback: feedback || ""
                });
            }
        } catch (_) { }

        return res.json({
            success: true,
            message: "Thank you for rating your delivery partner!",
            rating: ratingNum,
            partner_average: newAverage
        });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

router.put("/:id/status", authenticateToken, adminOnly, updateOrderStatusHandler);
router.patch("/:id/status", authenticateToken, adminOnly, updateOrderStatusHandler);
router.post("/:id/status", authenticateToken, adminOnly, updateOrderStatusHandler);

/* ============================================================
   DELIVERY PROOF & COMPLETION ENDPOINTS
============================================================ */
const {
    saveDeliveryProof,
    completeDelivery,
    getDeliveryDetails,
    verifyDeliveryProof,
    flagDeliveryProof,
    reportDeliveryIssue
} = require("../services/deliveryProofService");
const { uploadDeliveryProof } = require("../middleware/uploadMiddleware");

router.post("/:orderId/delivery-proof", uploadDeliveryProof, async (req, res) => {
    try {
        const orderId = req.params.orderId;
        const { image, photo, proof, remarks, latitude, longitude, partner_id, sub_id } = req.body || {};
        let resolvedPartnerId = partner_id || req.user?.partner_id || req.partner?.partner_id || req.headers["x-partner-id"];
        if (!resolvedPartnerId && req.headers.authorization && req.headers.authorization.startsWith("Bearer ")) {
            try {
                const token = req.headers.authorization.split(" ")[1];
                const decoded = jwt.decode(token);
                if (decoded) resolvedPartnerId = decoded.partner_id || decoded.id;
            } catch (_) { }
        }
        const result = await saveDeliveryProof({
            orderId,
            subId: sub_id,
            partnerId: resolvedPartnerId,
            file: req.file,
            imageBase64: image || photo || proof,
            remarks,
            latitude,
            longitude,
            markDelivered: true
        });
        return res.json(result);
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

router.get("/:orderId/delivery-proof", async (req, res) => {
    try {
        const details = await getDeliveryDetails(req.params.orderId);
        if (!details) return res.status(404).json({ success: false, message: "Order not found" });
        return res.json({
            success: true,
            order_id: req.params.orderId,
            delivery_proof: details.delivery_proof,
            delivery_proof_urls: details.delivery_proof_urls,
            proof_status: details.proof_status
        });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

router.get("/:orderId/delivery-details", async (req, res) => {
    try {
        const details = await getDeliveryDetails(req.params.orderId);
        if (!details) return res.status(404).json({ success: false, message: "Delivery details not found" });
        return res.json({ success: true, delivery: details, order: details });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

/**
 * GET /api/orders/:orderId/tracking
 * Real-time Order Tracking endpoint for Customer and Admin applications
 */
router.get("/:orderId/tracking", async (req, res) => {
    try {
        const orderId = req.params.orderId;
        const details = await getDeliveryDetails(orderId);
        if (!details) {
            return res.status(404).json({ success: false, message: `Order ${orderId} not found` });
        }
        const reqTrackSvc = req.query.service_type
            ? normalizeServiceType(req.query.service_type, null, false)
            : null;
        if (reqTrackSvc && resolveOrderSvc(details) !== reqTrackSvc) {
            return res.status(403).json({
                success: false,
                code: "CROSS_SERVICE_ACCESS_DENIED",
                message: "This order does not belong to the requested service."
            });
        }

        const partnerId = details.partner_id || details.partner?.partner_id;
        let partnerLocation = null;
        let partnerInfo = details.partner ? {
            partner_id: details.partner.partner_id,
            name: details.partner.name,
            phone: details.partner.phone,
            photo_url: details.partner.profile_photo || null,
            vehicle_type: details.partner.vehicle_type || "Electric Scooter",
            vehicle_number: details.partner.vehicle_number || "",
            rating: Number(details.partner.rating) || 5.0,
            is_online: Boolean(details.partner.is_online)
        } : null;

        if (partnerId) {
            try {
                const { getPartnerLiveLocation } = require("../services/gpsService");
                partnerLocation = await getPartnerLiveLocation(partnerId);
            } catch (_) { }

            try {
                const { getPartnerById } = require("../services/deliveryPartnerService");
                const p = await getPartnerById(partnerId);
                if (p) {
                    partnerInfo = {
                        partner_id: p.partner_id,
                        name: p.name,
                        phone: p.phone,
                        photo_url: p.profile_photo || null,
                        vehicle_type: p.vehicle_type || "Electric Scooter",
                        vehicle_number: p.vehicle_number || "",
                        rating: Number(p.rating) || 5.0,
                        is_online: Boolean(p.is_online)
                    };
                    if (p.is_online) {
                        try {
                            const { getPartnerLiveLocation } = require("../services/gpsService");
                            const live = await getPartnerLiveLocation(partnerId);
                            if (live && live.is_fresh && live.latitude && live.longitude) {
                                partnerLocation = {
                                    partner_id: p.partner_id,
                                    latitude: Number(live.latitude),
                                    longitude: Number(live.longitude),
                                    speed: Number(live.speed) || 0,
                                    heading: Number(live.heading) || 0,
                                    accuracy: Number(live.accuracy) || 0,
                                    is_fresh: true
                                };
                            } else if (p.current_latitude && p.current_longitude) {
                                const upd = p.location_updated_at ? new Date(p.location_updated_at).getTime() : 0;
                                const ageSec = (Date.now() - upd) / 1000;
                                if (ageSec <= 300) {
                                    partnerLocation = {
                                        partner_id: p.partner_id,
                                        latitude: Number(p.current_latitude),
                                        longitude: Number(p.current_longitude),
                                        speed: Number(p.speed) || 0,
                                        heading: Number(p.heading) || 0,
                                        accuracy: Number(p.accuracy) || 0,
                                        is_fresh: true
                                    };
                                }
                            }
                        } catch (_) { }
                    }
                }
            } catch (_) { }
        }

        // Genuine geocoding resolution for customer delivery destination
        const { geocodeAddress } = require("../services/geocodingService");
        const destinationAddress = details.delivery_address || details.address || details.shipping_address || "";
        const destinationCity = details.city || "";
        const destinationPincode = details.pincode || "";

        let destLat = details.latitude || details.delivery_latitude;
        let destLng = details.longitude || details.delivery_longitude;

        if (!destLat || !destLng || isNaN(Number(destLat)) || isNaN(Number(destLng))) {
            const geo = await geocodeAddress({ address: destinationAddress, city: destinationCity, pincode: destinationPincode });
            destLat = geo.latitude;
            destLng = geo.longitude;
        } else {
            destLat = Number(destLat);
            destLng = Number(destLng);
        }

        return res.json({
            success: true,
            order_id: details.id || orderId,
            order_number: details.order_number || orderId,
            order_status: details.order_status || details.status || "confirmed",
            order_type: details.order_type || "product",
            customer_destination: {
                address: destinationAddress,
                city: destinationCity || "Chennai",
                latitude: destLat,
                longitude: destLng
            },
            hub_location: {
                name: "Thulirva Central Hub",
                address: "Arcot Road, Valasaravakkam, Chennai, Tamil Nadu, India",
                latitude: 13.0403,
                longitude: 80.1723
            },
            partner: partnerInfo,
            partner_live_location: partnerLocation,
            timeline: details.timeline || [],
            estimated_delivery_time: details.estimated_delivery_time || "15-20 mins"
        });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

/**
 * GET /api/orders/:orderId/chat
 * Retrieve persistent chat history between customer and delivery partner
 */
router.get("/:orderId/chat", async (req, res) => {
    try {
        const { getChatMessages } = require("../services/chatService");
        const messages = await getChatMessages(req.params.orderId);
        return res.json({ success: true, order_id: req.params.orderId, messages });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

/**
 * POST /api/orders/:orderId/chat
 * Post in-app chat message between customer and delivery partner
 */
router.post("/:orderId/chat", async (req, res) => {
    try {
        const { sender, sender_name, text, message, role } = req.body || {};
        const msgText = text || message;
        if (!msgText || !msgText.trim()) {
            return res.status(400).json({ success: false, message: "Message text is required" });
        }
        const { saveChatMessage } = require("../services/chatService");
        const saved = await saveChatMessage(req.params.orderId, {
            sender: sender || "customer",
            sender_name,
            text: msgText,
            role: role || sender
        });
        return res.json({ success: true, message: saved });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

/**
 * POST /api/orders/:orderId/chat/read
 * Mark chat messages as read by role
 */
router.post("/:orderId/chat/read", async (req, res) => {
    try {
        const { role = "customer" } = req.body || {};
        const { markChatAsRead } = require("../services/chatService");
        const result = await markChatAsRead(req.params.orderId, role);
        return res.json({ success: true, ...result });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

router.post("/:orderId/complete-delivery", uploadDeliveryProof, async (req, res) => {
    try {
        const orderId = req.params.orderId;
        const { image, photo, proof, remarks, latitude, longitude, partner_id, sub_id } = req.body || {};
        const result = await completeDelivery({
            orderId,
            subId: sub_id,
            partnerId: partner_id || req.user?.partner_id,
            remarks,
            latitude,
            longitude,
            file: req.file,
            imageBase64: image || photo || proof
        });
        return res.json(result);
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

router.post("/:orderId/issues", async (req, res) => {
    try {
        const orderId = req.params.orderId;
        const { customer_id, issue_category, description, image } = req.body;
        const result = await reportDeliveryIssue({
            orderId,
            customerId: customer_id || req.user?.id,
            issueCategory: issue_category,
            description,
            imageBase64: image
        });
        return res.status(201).json(result);
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

module.exports = router;
