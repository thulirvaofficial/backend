const express = require("express");
const fs = require("fs");
const path = require("path");
const { pool } = require("../config/database");
const { authenticateToken } = require("../middleware/auth");

const router = express.Router();
const normUid = (v) => String(v ?? "").trim().replace(/^(usr|cus)-?/i, "");
const isAdmin = (u) => ["admin", "super_admin"].includes(String(u?.role || "").toLowerCase().trim());
const DATA_DIR = path.resolve(__dirname, "..", "data");
const ADDRESSES_FILE = path.join(DATA_DIR, "addresses.json");

function loadAddresses() {
    try {
        if (fs.existsSync(ADDRESSES_FILE)) {
            const raw = fs.readFileSync(ADDRESSES_FILE, "utf-8");
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed) && parsed.length > 0) return parsed;
        }
    } catch {}
    return [
        {
            id: 1,
            user_id: 1,
            name: "Kamesh S",
            phone: "9876543210",
            address: "No. 12, Gandhi Street, KK Nagar",
            street: "Gandhi Street",
            area: "KK Nagar",
            landmark: "Near Sivan Park",
            delivery_instructions: "Leave at door",
            city: "Chennai",
            state: "Tamil Nadu",
            pincode: "600078",
            latitude: 13.0410,
            longitude: 80.1994,
            is_serviceable: true,
            serviceable_area_id: 2,
            is_default: true,
            created_at: new Date().toISOString()
        },
        {
            id: 2,
            user_id: 1,
            name: "Kamesh S (Work)",
            phone: "9876543210",
            address: "DLF Cybercity, Block 3, Porur",
            street: "Mount Poonamallee High Rd",
            area: "Porur",
            landmark: "DLF Block 3 Gate 1",
            delivery_instructions: "Security desk",
            city: "Chennai",
            state: "Tamil Nadu",
            pincode: "600116",
            latitude: 13.0382,
            longitude: 80.1565,
            is_serviceable: true,
            serviceable_area_id: 7,
            is_default: false,
            created_at: new Date().toISOString()
        }
    ];
}

function saveAddresses(addresses) {
    try {
        if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
        fs.writeFileSync(ADDRESSES_FILE, JSON.stringify(addresses, null, 2), "utf-8");
    } catch {}
}

let MOCK_ADDRESSES = loadAddresses();
if (!fs.existsSync(ADDRESSES_FILE)) saveAddresses(MOCK_ADDRESSES);

/* GET USER ADDRESSES (authenticated + owner check) */
router.get("/user/:userId", authenticateToken, async (req, res) => {
    const userId = req.params.userId;
    if (!isAdmin(req.user) && normUid(req.user?.id) !== normUid(userId)) {
        return res.status(403).json({ success: false, code: "FORBIDDEN", message: "Not authorized to view these addresses." });
    }
    const { checkServiceability } = require("../services/serviceabilityService");

    let addresses = [];
    try {
        const result = await pool.query(
            "SELECT * FROM addresses WHERE user_id = $1 ORDER BY is_default DESC, id DESC",
            [userId]
        );
        if (result.rows && result.rows.length) {
            addresses = result.rows;
        }
    } catch {}

    if (addresses.length === 0) {
        addresses = MOCK_ADDRESSES.filter(a => String(a.user_id) === String(userId) || (userId === "all" && req.user?.role === "admin"));
    }

    // Dynamically re-evaluate serviceability so newly enabled admin areas (like Thiruverkadu)
    // are immediately serviceable for existing customer saved addresses
    const verifiedAddresses = await Promise.all(addresses.map(async (addr) => {
        const sCheck = await checkServiceability({
            latitude: addr.latitude,
            longitude: addr.longitude,
            pincode: addr.pincode,
            area_name: addr.area,
            address: addr.address
        });
        return {
            ...addr,
            is_serviceable: sCheck.serviceable,
            availability_mode: sCheck.availability_mode || "none",
            services: sCheck.services || null,
            thulirva_serviceable: Boolean(sCheck.services?.daily_essentials?.available),
            kc_serviceable: Boolean(sCheck.services?.meat_seafood?.available),
            serviceable_area_id: sCheck.area ? sCheck.area.id : addr.serviceable_area_id,
            serviceability_message: sCheck.message
        };
    }));

    return res.json({ success: true, addresses: verifiedAddresses });
});

/* ADD NEW ADDRESS (authenticated; binds to req.user.id unless admin) */
router.post("/", authenticateToken, async (req, res) => {
    const {
        user_id, name, phone, address, city, state, pincode, is_default,
        street, area, landmark, delivery_instructions, latitude, longitude
    } = req.body;
    const effectiveUserId = isAdmin(req.user) && user_id ? user_id : req.user.id;

    if (!name || !phone || !address || !pincode) {
        return res.status(400).json({ success: false, message: "Name, phone, address and pincode are required" });
    }
    const cleanPhone = String(phone).replace(/\D/g, "");
    const phone10 = cleanPhone.length > 10 ? cleanPhone.slice(-10) : cleanPhone;
    if (!/^[6-9]\d{9}$/.test(phone10)) {
        return res.status(400).json({ success: false, message: "Please provide a valid 10-digit Indian mobile number." });
    }
    if (!/^\d{6}$/.test(String(pincode).trim())) {
        return res.status(400).json({ success: false, message: "Please provide a valid 6-digit PIN code." });
    }
    const latNum = latitude !== undefined && latitude !== null && latitude !== "" ? Number(latitude) : null;
    const lngNum = longitude !== undefined && longitude !== null && longitude !== "" ? Number(longitude) : null;
    if ((latNum !== null && (!Number.isFinite(latNum) || latNum < -90 || latNum > 90)) ||
        (lngNum !== null && (!Number.isFinite(lngNum) || lngNum < -180 || lngNum > 180))) {
        return res.status(400).json({ success: false, message: "Invalid latitude/longitude coordinates." });
    }

    // Check serviceability
    const { checkServiceability } = require("../services/serviceabilityService");
    const sCheck = await checkServiceability({
        latitude: latitude,
        longitude: longitude,
        pincode: pincode,
        area_name: area,
        address: address
    });

    const is_serviceable = sCheck.serviceable;
    const serviceable_area_id = sCheck.area ? sCheck.area.id : null;

    const newAddr = {
        id: Date.now(),
        user_id: effectiveUserId,
        name,
        phone,
        address,
        street: street || "",
        area: area || "",
        landmark: landmark || "",
        delivery_instructions: delivery_instructions || "",
        city: city || (sCheck.area ? sCheck.area.city : "Chennai"),
        state: state || (sCheck.area ? sCheck.area.state : "Tamil Nadu"),
        pincode,
        latitude: latitude ? Number(latitude) : null,
        longitude: longitude ? Number(longitude) : null,
        serviceable_area_id,
        is_serviceable,
        is_default: Boolean(is_default),
        created_at: new Date().toISOString()
    };

    try {
        if (newAddr.is_default && newAddr.user_id) {
            await pool.query("UPDATE addresses SET is_default = false WHERE user_id = $1", [newAddr.user_id]);
        }
        const result = await pool.query(`
            INSERT INTO addresses (
                user_id, name, phone, address, street, area, landmark, delivery_instructions,
                city, state, pincode, latitude, longitude, serviceable_area_id, is_serviceable, is_default
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
            RETURNING *
        `, [
            newAddr.user_id, name, phone, address, newAddr.street, newAddr.area, newAddr.landmark, newAddr.delivery_instructions,
            newAddr.city, newAddr.state, pincode, newAddr.latitude, newAddr.longitude, serviceable_area_id, is_serviceable, newAddr.is_default
        ]);
        if (result.rows.length) {
            return res.json({ success: true, address: result.rows[0], serviceable: is_serviceable, message: "Address added successfully" });
        }
    } catch {}

    if (newAddr.is_default) {
        MOCK_ADDRESSES.forEach(a => { if (a.user_id == newAddr.user_id) a.is_default = false; });
    }
    MOCK_ADDRESSES.unshift(newAddr);
    saveAddresses(MOCK_ADDRESSES);

    res.json({
        success: true,
        address: {
            ...newAddr,
            availability_mode: sCheck.availability_mode || "none",
            services: sCheck.services || null,
            thulirva_serviceable: Boolean(sCheck.services?.daily_essentials?.available),
            kc_serviceable: Boolean(sCheck.services?.meat_seafood?.available)
        },
        serviceable: is_serviceable,
        services: sCheck.services || null,
        message: "Address added successfully"
    });
});

/* UPDATE ADDRESS (authenticated + owner check) */
router.put("/:id", authenticateToken, async (req, res) => {
    const id = parseInt(req.params.id);
    if (!isAdmin(req.user)) {
        const diskMatch = MOCK_ADDRESSES.find(a => a.id === id);
        if (diskMatch && normUid(diskMatch.user_id) !== normUid(req.user.id)) {
            return res.status(403).json({ success: false, code: "FORBIDDEN", message: "Not authorized to update this address." });
        }
    }
    const {
        name, phone, address, city, state, pincode, is_default,
        street, area, landmark, delivery_instructions, latitude, longitude
    } = req.body;

    let is_serviceable = undefined;
    let serviceable_area_id = undefined;
    if (latitude || longitude || pincode) {
        const { checkServiceability } = require("../services/serviceabilityService");
        const sCheck = await checkServiceability({
            latitude,
            longitude,
            pincode
        });
        is_serviceable = sCheck.serviceable;
        serviceable_area_id = sCheck.area ? sCheck.area.id : null;
    }

    try {
        const whereOwner = isAdmin(req.user) ? "WHERE id = $16" : "WHERE id = $16 AND user_id::text = $17";
        const params = [
            name, phone, address, city, state, pincode, is_default,
            street, area, landmark, delivery_instructions,
            latitude !== undefined && latitude !== null && latitude !== "" && Number.isFinite(Number(latitude)) ? Number(latitude) : null,
            longitude !== undefined && longitude !== null && longitude !== "" && Number.isFinite(Number(longitude)) ? Number(longitude) : null,
            serviceable_area_id, is_serviceable, id
        ];
        if (!isAdmin(req.user)) params.push(normUid(req.user.id));
        if (is_default === true) {
            const ownerRes = await pool.query("SELECT user_id FROM addresses WHERE id = $1 LIMIT 1", [id]);
            const targetUid = ownerRes.rows?.[0]?.user_id || req.user.id;
            await pool.query("UPDATE addresses SET is_default = false WHERE user_id::text = $1 AND id <> $2", [normUid(targetUid), id]);
        }
        const result = await pool.query(`
            UPDATE addresses
            SET name = COALESCE($1, name),
                phone = COALESCE($2, phone),
                address = COALESCE($3, address),
                city = COALESCE($4, city),
                state = COALESCE($5, state),
                pincode = COALESCE($6, pincode),
                is_default = COALESCE($7, is_default),
                street = COALESCE($8, street),
                area = COALESCE($9, area),
                landmark = COALESCE($10, landmark),
                delivery_instructions = COALESCE($11, delivery_instructions),
                latitude = COALESCE($12, latitude),
                longitude = COALESCE($13, longitude),
                serviceable_area_id = COALESCE($14, serviceable_area_id),
                is_serviceable = COALESCE($15, is_serviceable)
            ${whereOwner}
            RETURNING *
        `, params);
        if (result.rows.length) {
            return res.json({ success: true, address: result.rows[0], message: "Address updated successfully" });
        }
        return res.status(404).json({ success: false, message: "Address not found or not authorized." });
    } catch (err) {
        console.warn("[Addresses PUT] DB warn:", err.message);
    }

    const addr = MOCK_ADDRESSES.find(a => a.id === id);
    if (addr) {
        if (name !== undefined) addr.name = name;
        if (phone !== undefined) addr.phone = phone;
        if (address !== undefined) addr.address = address;
        if (city !== undefined) addr.city = city;
        if (state !== undefined) addr.state = state;
        if (pincode !== undefined) addr.pincode = pincode;
        if (street !== undefined) addr.street = street;
        if (area !== undefined) addr.area = area;
        if (landmark !== undefined) addr.landmark = landmark;
        if (delivery_instructions !== undefined) addr.delivery_instructions = delivery_instructions;
        if (latitude !== undefined) addr.latitude = Number(latitude);
        if (longitude !== undefined) addr.longitude = Number(longitude);
        if (is_serviceable !== undefined) addr.is_serviceable = is_serviceable;
        if (serviceable_area_id !== undefined) addr.serviceable_area_id = serviceable_area_id;
        if (is_default !== undefined) addr.is_default = Boolean(is_default);
        saveAddresses(MOCK_ADDRESSES);
    }

    res.json({ success: true, address: addr, message: "Address updated successfully" });
});

/* DELETE ADDRESS (authenticated + owner check) */
router.delete("/:id", authenticateToken, async (req, res) => {
    const id = parseInt(req.params.id);
    if (!isAdmin(req.user)) {
        const diskMatch = MOCK_ADDRESSES.find(a => a.id === id);
        if (diskMatch && normUid(diskMatch.user_id) !== normUid(req.user.id)) {
            return res.status(403).json({ success: false, code: "FORBIDDEN", message: "Not authorized to delete this address." });
        }
        try {
            const ownRes = await pool.query("SELECT user_id FROM addresses WHERE id = $1 LIMIT 1", [id]);
            if (ownRes.rows?.[0] && normUid(ownRes.rows[0].user_id) !== normUid(req.user.id)) {
                return res.status(403).json({ success: false, code: "FORBIDDEN", message: "Not authorized to delete this address." });
            }
        } catch {}
    }
    try {
        const delRes = isAdmin(req.user)
            ? await pool.query("DELETE FROM addresses WHERE id = $1", [id])
            : await pool.query("DELETE FROM addresses WHERE id = $1 AND user_id::text = $2", [id, normUid(req.user.id)]);
        if (delRes.rowCount === 0 && !MOCK_ADDRESSES.some(a => a.id === id)) {
            return res.status(404).json({ success: false, message: "Address not found or not authorized." });
        }
    } catch (err) {
        console.error("[Addresses DELETE] DB error:", err.message);
        return res.status(503).json({ success: false, message: "Unable to delete address right now." });
    }

    MOCK_ADDRESSES = MOCK_ADDRESSES.filter(a => a.id !== id);
    saveAddresses(MOCK_ADDRESSES);
    res.json({ success: true, message: "Address deleted successfully" });
});

module.exports = router;

