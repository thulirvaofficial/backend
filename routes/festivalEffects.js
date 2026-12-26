const express = require("express");
const { authenticateToken, adminOnly } = require("../middleware/auth");
const {
    TIMEZONE,
    FESTIVAL_CATALOG,
    readConfig,
    updateConfig,
    publishConfig,
    emergencyDisable,
    resolveStatus,
    formatNowIst
} = require("../services/festivalEffectsService");

const router = express.Router();

function broadcastUpdate(cfg) {
    try {
        const socketService = require("../services/socketService");
        if (socketService && typeof socketService.getIO === "function") {
            const io = socketService.getIO();
            if (io) {
                io.emit("festival:updated", {
                    thulirva: resolveStatus(cfg, "thulirva"),
                    kc: resolveStatus(cfg, "kc")
                });
            }
        }
    } catch (_) {}
}

// Public: storefront polls/loads active transparent overlay configuration for its service
router.get("/active", (req, res) => {
    res.set("Cache-Control", "no-store, no-cache, must-revalidate");
    const cfg = readConfig();
    const service = req.query.service || "thulirva";
    const resolved = resolveStatus(cfg, service);
    return res.json({ success: true, ...resolved });
});

// Public: catalog metadata for 7 supported festivals
router.get("/catalog", (req, res) => {
    return res.json({ success: true, timezone: TIMEZONE, festivals: FESTIVAL_CATALOG });
});

// Admin: full config + live resolved status for both services
router.get("/", authenticateToken, adminOnly, (req, res) => {
    res.set("Cache-Control", "no-store");
    const cfg = readConfig();
    return res.json({
        success: true,
        timezone: TIMEZONE,
        server_time_ist: formatNowIst(),
        config: cfg,
        catalog: FESTIVAL_CATALOG,
        status: {
            thulirva: resolveStatus(cfg, "thulirva"),
            kc: resolveStatus(cfg, "kc")
        }
    });
});

// Admin: save settings / draft / schedule without necessarily publishing immediately
router.put("/", authenticateToken, adminOnly, (req, res) => {
    try {
        const adminName = req.user?.name || req.user?.email || "Admin";
        const cfg = updateConfig(req.body || {}, adminName);
        broadcastUpdate(cfg);
        return res.json({
            success: true,
            message: "Festival effects configuration saved.",
            config: cfg,
            status: {
                thulirva: resolveStatus(cfg, "thulirva"),
                kc: resolveStatus(cfg, "kc")
            }
        });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

// Admin: publish immediately (or activate configured schedule)
router.post("/publish", authenticateToken, adminOnly, (req, res) => {
    try {
        const adminName = req.user?.name || req.user?.email || "Admin";
        const cfg = publishConfig(req.body || {}, adminName);
        broadcastUpdate(cfg);
        return res.json({
            success: true,
            message: cfg.schedule?.enabled && cfg.mode === "auto"
                ? "Festival effect schedule activated (Asia/Kolkata)."
                : "Festival effect published live.",
            config: cfg,
            status: {
                thulirva: resolveStatus(cfg, "thulirva"),
                kc: resolveStatus(cfg, "kc")
            }
        });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

// Admin: instant emergency disable killing effects across both services
router.post("/emergency-disable", authenticateToken, adminOnly, (req, res) => {
    try {
        const adminName = req.user?.name || req.user?.email || "Admin";
        const cfg = emergencyDisable(adminName);
        broadcastUpdate(cfg);
        return res.json({
            success: true,
            message: "Emergency disable activated. All festival effects stopped immediately.",
            config: cfg,
            status: {
                thulirva: resolveStatus(cfg, "thulirva"),
                kc: resolveStatus(cfg, "kc")
            }
        });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

module.exports = router;

