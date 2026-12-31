const express = require("express");
const { pool } = require("../config/database");
const { authenticateToken } = require("../middleware/auth");

const router = express.Router();

const normUid = (v) => String(v ?? "").trim().replace(/^(usr|cus)-?/i, "");
const isAdmin = (u) => ["admin", "super_admin"].includes(String(u?.role || "").toLowerCase().trim());

function parsePositiveInt(raw) {
    const n = Number.parseInt(String(raw ?? "").trim(), 10);
    return Number.isFinite(n) && n > 0 && String(n) === String(raw ?? "").trim().replace(/^0+/, "")
        ? n
        : (Number.isFinite(n) && n > 0 ? n : null);
}

function validateAddressPayload(body = {}, { partial = false } = {}) {
    const errors = [];
    const { name, phone, address, pincode, latitude, longitude } = body;

    if (!partial || name !== undefined) {
        if (!name || String(name).trim().length < 2) errors.push("Valid name/label is required.");
    }
    if (!partial || phone !== undefined) {
        const cleanPhone = String(phone || "").replace(/\D/g, "");
        const phone10 = cleanPhone.length > 10 ? cleanPhone.slice(-10) : cleanPhone;
        if (!/^[6-9]\d{9}$/.test(phone10)) errors.push("Please provide a valid 10-digit Indian mobile number.");
    }
    if (!partial || address !== undefined) {
        if (!address || String(address).trim().length < 5) errors.push("Complete delivery address is required.");
    }
    if (!partial || pincode !== undefined) {
        if (!/^\d{6}$/.test(String(pincode || "").trim())) errors.push("Please provide a valid 6-digit PIN code.");
    }
    if (latitude !== undefined && latitude !== null && latitude !== "") {
        const latNum = Number(latitude);
        if (!Number.isFinite(latNum) || latNum < -90 || latNum > 90) errors.push("Invalid latitude coordinate.");
    }
    if (longitude !== undefined && longitude !== null && longitude !== "") {
        const lngNum = Number(longitude);
        if (!Number.isFinite(lngNum) || lngNum < -180 || lngNum > 180) errors.push("Invalid longitude coordinate.");
    }
    return errors;
}

async function enrichAddressServiceability(addr) {
    const { checkServiceability } = require("../services/serviceabilityService");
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
}

function setNoStore(res) {
    res.set("Cache-Control", "no-store, no-cache, must-revalidate, private");
    res.set("Pragma", "no-cache");
}

/* GET CURRENT AUTHENTICATED USER'S ADDRESSES */
router.get("/", authenticateToken, async (req, res) => {
    setNoStore(res);
    const uid = normUid(req.user?.id);
    if (!uid) {
        return res.status(401).json({ success: false, message: "Authentication required." });
    }
    try {
        const result = await pool.query(
            "SELECT * FROM addresses WHERE user_id IS NOT NULL AND user_id::text = $1 ORDER BY is_default DESC, id DESC",
            [uid]
        );
        const verifiedAddresses = await Promise.all(result.rows.map(enrichAddressServiceability));
        return res.json({ success: true, addresses: verifiedAddresses });
    } catch (err) {
        console.error("[Addresses GET /] DB error:", err.message);
        return res.status(503).json({ success: false, message: "Unable to load addresses right now." });
    }
});

/* GET USER ADDRESSES (strict authenticated + owner check; PostgreSQL is sole source of truth) */
router.get("/user/:userId", authenticateToken, async (req, res) => {
    setNoStore(res);
    const requestedRaw = String(req.params.userId ?? "").trim();
    const authUid = normUid(req.user?.id);
    if (!authUid) {
        return res.status(401).json({ success: false, message: "Authentication required." });
    }

    if (requestedRaw === "all") {
        if (!isAdmin(req.user)) {
            return res.status(403).json({ success: false, code: "FORBIDDEN", message: "Not authorized to view other customers' addresses." });
        }
        try {
            const result = await pool.query("SELECT * FROM addresses WHERE user_id IS NOT NULL ORDER BY user_id ASC, is_default DESC, id DESC");
            return res.json({ success: true, addresses: result.rows });
        } catch (err) {
            console.error("[Addresses GET /user/all] DB error:", err.message);
            return res.status(503).json({ success: false, message: "Unable to load addresses right now." });
        }
    }

    const reqUid = normUid(requestedRaw);
    if (!isAdmin(req.user) && reqUid !== authUid) {
        return res.status(403).json({ success: false, code: "FORBIDDEN", message: "Not authorized to view these addresses." });
    }
    const targetUid = isAdmin(req.user) ? reqUid : authUid;

    try {
        const result = await pool.query(
            "SELECT * FROM addresses WHERE user_id IS NOT NULL AND user_id::text = $1 ORDER BY is_default DESC, id DESC",
            [targetUid]
        );
        const verifiedAddresses = await Promise.all(result.rows.map(enrichAddressServiceability));
        return res.json({ success: true, addresses: verifiedAddresses });
    } catch (err) {
        console.error("[Addresses GET /user/:userId] DB error:", err.message);
        return res.status(503).json({ success: false, message: "Unable to load addresses right now." });
    }
});

/* GET SINGLE ADDRESS BY ID (strict ownership check against IDOR) */
router.get("/:id", authenticateToken, async (req, res) => {
    setNoStore(res);
    const id = parsePositiveInt(req.params.id);
    if (!id) {
        return res.status(400).json({ success: false, message: "Invalid address ID." });
    }
    try {
        const result = await pool.query("SELECT * FROM addresses WHERE id = $1 LIMIT 1", [id]);
        const addr = result.rows[0];
        if (!addr) {
            return res.status(404).json({ success: false, message: "Address not found." });
        }
        if (!isAdmin(req.user) && normUid(addr.user_id) !== normUid(req.user?.id)) {
            return res.status(403).json({ success: false, code: "FORBIDDEN", message: "Not authorized to view this address." });
        }
        const enriched = await enrichAddressServiceability(addr);
        return res.json({ success: true, address: enriched });
    } catch (err) {
        console.error("[Addresses GET /:id] DB error:", err.message);
        return res.status(503).json({ success: false, message: "Unable to load address right now." });
    }
});

/* ADD NEW ADDRESS (strictly binds to authenticated req.user.id unless admin) */
router.post("/", authenticateToken, async (req, res) => {
    setNoStore(res);
    const authUid = normUid(req.user?.id);
    if (!authUid) {
        return res.status(401).json({ success: false, message: "Authentication required." });
    }
    const {
        user_id, name, phone, address, city, state, pincode, is_default,
        street, area, landmark, delivery_instructions, latitude, longitude
    } = req.body || {};

    // NEVER trust client-submitted user_id for non-admin requests
    const effectiveUserIdRaw = isAdmin(req.user) && user_id ? normUid(user_id) : authUid;
    const effectiveUserId = parsePositiveInt(effectiveUserIdRaw);
    if (!effectiveUserId) {
        return res.status(400).json({ success: false, message: "Valid authenticated user ID is required." });
    }

    const errors = validateAddressPayload(req.body, { partial: false });
    if (errors.length) {
        return res.status(400).json({ success: false, message: errors[0], errors });
    }

    const latNum = latitude !== undefined && latitude !== null && latitude !== "" ? Number(latitude) : null;
    const lngNum = longitude !== undefined && longitude !== null && longitude !== "" ? Number(longitude) : null;

    const { checkServiceability } = require("../services/serviceabilityService");
    const sCheck = await checkServiceability({
        latitude: latNum,
        longitude: lngNum,
        pincode: String(pincode).trim(),
        area_name: area,
        address
    });

    const is_serviceable = sCheck.serviceable;
    const serviceable_area_id = sCheck.area ? sCheck.area.id : null;
    const wantDefault = Boolean(is_default);

    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        const countRes = await client.query("SELECT COUNT(*)::int AS cnt FROM addresses WHERE user_id = $1", [effectiveUserId]);
        const finalDefault = wantDefault || Number(countRes.rows[0]?.cnt || 0) === 0;
        if (finalDefault) {
            await client.query("UPDATE addresses SET is_default = false WHERE user_id = $1", [effectiveUserId]);
        }
        const result = await client.query(`
            INSERT INTO addresses (
                user_id, name, phone, address, street, area, landmark, delivery_instructions,
                city, state, pincode, latitude, longitude, serviceable_area_id, is_serviceable, is_default
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
            RETURNING *
        `, [
            effectiveUserId,
            String(name).trim(),
            String(phone).trim(),
            String(address).trim(),
            String(street || "").trim(),
            String(area || "").trim(),
            String(landmark || "").trim(),
            String(delivery_instructions || "").trim(),
            String(city || (sCheck.area ? sCheck.area.city : "Chennai")).trim(),
            String(state || (sCheck.area ? sCheck.area.state : "Tamil Nadu")).trim(),
            String(pincode).trim(),
            latNum,
            lngNum,
            serviceable_area_id,
            is_serviceable,
            finalDefault
        ]);
        await client.query("COMMIT");
        return res.status(201).json({
            success: true,
            address: {
                ...result.rows[0],
                availability_mode: sCheck.availability_mode || "none",
                services: sCheck.services || null,
                thulirva_serviceable: Boolean(sCheck.services?.daily_essentials?.available),
                kc_serviceable: Boolean(sCheck.services?.meat_seafood?.available)
            },
            serviceable: is_serviceable,
            services: sCheck.services || null,
            message: "Address added successfully"
        });
    } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        console.error("[Addresses POST] DB error:", err.message);
        return res.status(503).json({ success: false, message: "Unable to save address right now. Please try again." });
    } finally {
        client.release();
    }
});

async function updateAddressHandler(req, res) {
    setNoStore(res);
    const id = parsePositiveInt(req.params.id);
    if (!id) {
        return res.status(400).json({ success: false, message: "Invalid address ID." });
    }
    const authUid = normUid(req.user?.id);
    if (!authUid) {
        return res.status(401).json({ success: false, message: "Authentication required." });
    }

    const body = req.body || {};
    const errors = validateAddressPayload(body, { partial: true });
    if (errors.length) {
        return res.status(400).json({ success: false, message: errors[0], errors });
    }

    const {
        name, phone, address, city, state, pincode, is_default,
        street, area, landmark, delivery_instructions, latitude, longitude
    } = body;

    let is_serviceable = undefined;
    let serviceable_area_id = undefined;
    const latVal = latitude !== undefined && latitude !== null && latitude !== "" ? Number(latitude) : null;
    const lngVal = longitude !== undefined && longitude !== null && longitude !== "" ? Number(longitude) : null;

    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        // STRICT OWNERSHIP CHECK FIRST — BEFORE touching any is_default flag or column!
        const ownRes = await client.query("SELECT * FROM addresses WHERE id = $1 LIMIT 1 FOR UPDATE", [id]);
        const existing = ownRes.rows[0];
        if (!existing) {
            await client.query("ROLLBACK");
            return res.status(404).json({ success: false, message: "Address not found." });
        }
        if (!isAdmin(req.user) && normUid(existing.user_id) !== authUid) {
            await client.query("ROLLBACK");
            return res.status(403).json({ success: false, code: "FORBIDDEN", message: "Not authorized to update this address." });
        }

        if (latitude !== undefined || longitude !== undefined || pincode !== undefined) {
            const { checkServiceability } = require("../services/serviceabilityService");
            const sCheck = await checkServiceability({
                latitude: latVal !== null ? latVal : existing.latitude,
                longitude: lngVal !== null ? lngVal : existing.longitude,
                pincode: pincode !== undefined ? String(pincode).trim() : existing.pincode,
                area_name: area !== undefined ? area : existing.area,
                address: address !== undefined ? address : existing.address
            });
            is_serviceable = sCheck.serviceable;
            serviceable_area_id = sCheck.area ? sCheck.area.id : null;
        }

        if (is_default === true) {
            await client.query(
                "UPDATE addresses SET is_default = false WHERE user_id = $1 AND id <> $2",
                [existing.user_id, id]
            );
        }

        const result = await client.query(`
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
            WHERE id = $16 AND user_id = $17
            RETURNING *
        `, [
            name !== undefined ? String(name).trim() : null,
            phone !== undefined ? String(phone).trim() : null,
            address !== undefined ? String(address).trim() : null,
            city !== undefined ? String(city).trim() : null,
            state !== undefined ? String(state).trim() : null,
            pincode !== undefined ? String(pincode).trim() : null,
            is_default !== undefined ? Boolean(is_default) : null,
            street !== undefined ? String(street).trim() : null,
            area !== undefined ? String(area).trim() : null,
            landmark !== undefined ? String(landmark).trim() : null,
            delivery_instructions !== undefined ? String(delivery_instructions).trim() : null,
            latVal,
            lngVal,
            serviceable_area_id !== undefined ? serviceable_area_id : null,
            is_serviceable !== undefined ? is_serviceable : null,
            id,
            existing.user_id
        ]);

        await client.query("COMMIT");
        return res.json({ success: true, address: result.rows[0], message: "Address updated successfully" });
    } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        console.error("[Addresses UPDATE] DB error:", err.message);
        return res.status(503).json({ success: false, message: "Unable to update address right now." });
    } finally {
        client.release();
    }
}

/* UPDATE ADDRESS (PUT & PATCH) + DEFAULT SELECTION */
router.put("/:id", authenticateToken, updateAddressHandler);
router.patch("/:id", authenticateToken, updateAddressHandler);
router.patch("/:id/default", authenticateToken, (req, res) => {
    req.body = { ...(req.body || {}), is_default: true };
    return updateAddressHandler(req, res);
});
router.put("/:id/default", authenticateToken, (req, res) => {
    req.body = { ...(req.body || {}), is_default: true };
    return updateAddressHandler(req, res);
});

/* DELETE ADDRESS (strict ownership check inside transaction) */
router.delete("/:id", authenticateToken, async (req, res) => {
    setNoStore(res);
    const id = parsePositiveInt(req.params.id);
    if (!id) {
        return res.status(400).json({ success: false, message: "Invalid address ID." });
    }
    const authUid = normUid(req.user?.id);
    if (!authUid) {
        return res.status(401).json({ success: false, message: "Authentication required." });
    }

    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        const ownRes = await client.query("SELECT id, user_id, is_default FROM addresses WHERE id = $1 LIMIT 1 FOR UPDATE", [id]);
        const existing = ownRes.rows[0];
        if (!existing) {
            await client.query("ROLLBACK");
            return res.status(404).json({ success: false, message: "Address not found." });
        }
        if (!isAdmin(req.user) && normUid(existing.user_id) !== authUid) {
            await client.query("ROLLBACK");
            return res.status(403).json({ success: false, code: "FORBIDDEN", message: "Not authorized to delete this address." });
        }
        await client.query("DELETE FROM addresses WHERE id = $1 AND user_id = $2", [id, existing.user_id]);
        if (existing.is_default && existing.user_id) {
            await client.query(
                `UPDATE addresses SET is_default = true
                 WHERE id = (SELECT id FROM addresses WHERE user_id = $1 ORDER BY id DESC LIMIT 1)`,
                [existing.user_id]
            );
        }
        await client.query("COMMIT");
        return res.json({ success: true, message: "Address deleted successfully" });
    } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        console.error("[Addresses DELETE] DB error:", err.message);
        return res.status(503).json({ success: false, message: "Unable to delete address right now." });
    } finally {
        client.release();
    }
});

module.exports = router;
