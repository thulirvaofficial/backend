const express = require("express");
const { authenticateToken, adminOnly } = require("../middleware/auth");
const {
    TIMEZONE,
    FESTIVAL_CATALOG,
    readStore,
    updateConfig,
    publishConfig,
    disableService,
    resolveServiceStatus,
    formatNowIst,
    normalizeService
} = require("../services/festivalEffectsService");

const router = express.Router();

function broadcastUpdate(store) {
    try {
        const socketService = require("../services/socketService");
        if (socketService && typeof socketService.getIO === "function") {
            const io = socketService.getIO();
            if (io) {
                io.emit("festival:updated", {
                    thulirva: resolveServiceStatus(store.thulirva, "thulirva"),
                    kc: resolveServiceStatus(store.kc, "kc")
                });
            }
        }
    } catch (_) {}
}

function formatAdminPayload(store, extra = {}) {
    return {
        success: true,
        timezone: TIMEZONE,
        server_time_ist: formatNowIst(),
        services: {
            thulirva: store.thulirva,
            kc: store.kc
        },
        // Backward-compat alias
        config: store.thulirva,
        catalog: FESTIVAL_CATALOG,
        status: {
            thulirva: resolveServiceStatus(store.thulirva, "thulirva"),
            kc: resolveServiceStatus(store.kc, "kc")
        },
        ...extra
    };
}

// Public: storefront loads independent festive theme config for its own service
router.get("/active", async (req, res) => {
    res.set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
    res.set("Pragma", "no-cache");
    try {
        const store = await readStore();
        const svc = normalizeService(req.query.service || "thulirva");
        return res.json({ success: true, ...resolveServiceStatus(store[svc], svc) });
    } catch (err) {
        return res.status(500).json({ success: false, active: false, message: err.message });
    }
});

// Public: catalog metadata for the 6 complete festive themes
router.get("/catalog", (req, res) => {
    res.set("Cache-Control", "no-store");
    return res.json({ success: true, timezone: TIMEZONE, festivals: FESTIVAL_CATALOG });
});

// Admin: independent Thulirva & KC configs + resolved statuses
router.get("/", authenticateToken, adminOnly, async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
        const store = await readStore();
        return res.json(formatAdminPayload(store));
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

// Admin: save draft/schedule independently for Thulirva, KC, or both
router.put("/", authenticateToken, adminOnly, async (req, res) => {
    try {
        const adminName = req.user?.name || req.user?.email || "Admin";
        const body = req.body || {};
        const target = body.target_service || req.query.service || "thulirva";
        const store = await updateConfig(target, body, adminName);
        broadcastUpdate(store);
        return res.json(formatAdminPayload(store, { message: `Festive theme settings saved for ${target}.` }));
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

// Admin: publish immediately (or activate IST schedule) independently
router.post("/publish", authenticateToken, adminOnly, async (req, res) => {
    try {
        const adminName = req.user?.name || req.user?.email || "Admin";
        const body = req.body || {};
        const target = body.target_service || req.query.service || "thulirva";
        const store = await publishConfig(target, body, adminName);
        broadcastUpdate(store);
        return res.json(formatAdminPayload(store, { message: `Festive theme published live for ${target}.` }));
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

// Admin: restore original normal website appearance for Thulirva, KC, or both
router.post("/disable", authenticateToken, adminOnly, async (req, res) => {
    try {
        const adminName = req.user?.name || req.user?.email || "Admin";
        const target = req.body?.target_service || req.query.service || "both";
        const store = await disableService(target, adminName);
        broadcastUpdate(store);
        return res.json(formatAdminPayload(store, { message: `Original website appearance restored for ${target}.` }));
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

// Admin: emergency disable killing effects across BOTH services instantly
router.post("/emergency-disable", authenticateToken, adminOnly, async (req, res) => {
    try {
        const adminName = req.user?.name || req.user?.email || "Admin";
        const store = await disableService("both", adminName);
        broadcastUpdate(store);
        return res.json(formatAdminPayload(store, { message: "All festive effects disabled immediately across both services." }));
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

module.exports = router;
