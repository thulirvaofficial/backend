const fs = require("fs");
const path = require("path");

const DATA_DIR = path.resolve(__dirname, "..", "data");
const CONFIG_FILE = path.join(DATA_DIR, "festival_effects.json");
const TIMEZONE = "Asia/Kolkata";

const FESTIVAL_CATALOG = [
    {
        id: "christmas",
        name: "Christmas",
        tagline: "Snowfall, twinkling fairy lights, pine corners & festive sparkles",
        decorations: {
            particles: "Falling snow & snowflakes",
            lights: "Warm twinkling Christmas lights",
            corners: "Pine & holly corner sprigs",
            patterns: "Subtle frosted sparkle accents"
        }
    },
    {
        id: "diwali",
        name: "Diwali",
        tagline: "Golden floating embers, glowing diyas, toran lights & sparkles",
        decorations: {
            particles: "Floating golden particles & sparkles",
            lights: "Warm festive string lights",
            corners: "Glowing earthen diya corner lamps",
            patterns: "Subtle golden mandala halo"
        }
    },
    {
        id: "pongal",
        name: "Pongal",
        tagline: "Flower petals, sugarcane arches, kolam motifs & Pongal pot accents",
        decorations: {
            particles: "Floating marigold & jasmine petals",
            lights: "Festive mango-leaf garland strip",
            corners: "Sugarcane & Pongal pot accents",
            patterns: "Subtle traditional kolam pattern"
        }
    },
    {
        id: "halloween",
        name: "Halloween",
        tagline: "Floating bats, glowing pumpkins, spiderwebs & subtle eerie mist",
        decorations: {
            particles: "Floating bats & subtle spooky sparks",
            lights: "Amber flickering bunting glow",
            corners: "Carved pumpkin & spiderweb corners",
            patterns: "Subtle twilight cobweb motif"
        }
    },
    {
        id: "new_year",
        name: "New Year",
        tagline: "Confetti drift, firework bursts & celebratory golden sparkles",
        decorations: {
            particles: "Multicolor confetti & golden shimmer",
            lights: "Celebratory champagne garland lights",
            corners: "Sparkling firework burst corners",
            patterns: "Subtle starburst confetti glow"
        }
    },
    {
        id: "valentine",
        name: "Valentine's Day",
        tagline: "Floating hearts, rose petals & delicate romantic shimmer",
        decorations: {
            particles: "Floating hearts & soft rose petals",
            lights: "Warm blush fairy sparkle line",
            corners: "Subtle rose & heart corner bouquets",
            patterns: "Soft romantic sparkle dots"
        }
    },
    {
        id: "tamil_new_year",
        name: "Tamil New Year (Puthandu)",
        tagline: "Flower petals, mango-leaf festoons & traditional kolam motifs",
        decorations: {
            particles: "Floating yellow & white flower petals",
            lights: "Traditional festive mango-leaf toran",
            corners: "Brass lamp & floral corner accents",
            patterns: "Subtle traditional kolam border"
        }
    }
];

const VALID_FESTIVALS = new Set(FESTIVAL_CATALOG.map(f => f.id));
const VALID_TARGETS = new Set(["both", "thulirva", "kc"]);
const VALID_MODES = new Set(["auto", "force_on", "force_off"]);
const INTENSITY_MAP = {
    low: { intensity: 0.38, density: 0.40 },
    medium: { intensity: 0.65, density: 0.68 },
    high: { intensity: 0.90, density: 0.95 }
};

const DEFAULT_CONFIG = {
    enabled: false,
    emergency_disable: false,
    festival: "diwali",
    target_service: "both",
    mode: "auto",
    speed: 0.85,
    intensity_level: "medium",
    intensity: 0.65,
    density: 0.68,
    decorations: {
        particles: true,
        lights: true,
        corners: true,
        patterns: true
    },
    schedule: {
        enabled: false,
        start_at: "",
        end_at: ""
    },
    published_at: null,
    updated_at: new Date().toISOString(),
    updated_by: "System",
    timezone: TIMEZONE
};

function ensureDir() {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

function clamp(num, min, max, fallback) {
    const n = Number(num);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
}

function sanitizeConfig(raw = {}, prev = DEFAULT_CONFIG) {
    const festival = VALID_FESTIVALS.has(raw.festival) ? raw.festival : (VALID_FESTIVALS.has(prev.festival) ? prev.festival : "diwali");
    const target = VALID_TARGETS.has(raw.target_service) ? raw.target_service : (VALID_TARGETS.has(prev.target_service) ? prev.target_service : "both");
    const mode = VALID_MODES.has(raw.mode) ? raw.mode : (VALID_MODES.has(prev.mode) ? prev.mode : "auto");
    const dec = raw.decorations && typeof raw.decorations === "object" ? raw.decorations : {};
    const prevDec = prev.decorations || DEFAULT_CONFIG.decorations;
    const sch = raw.schedule && typeof raw.schedule === "object" ? raw.schedule : {};
    const prevSch = prev.schedule || DEFAULT_CONFIG.schedule;

    const rawLevel = String(raw.intensity_level || prev.intensity_level || "").toLowerCase();
    const intensityLevel = INTENSITY_MAP[rawLevel] ? rawLevel : (raw.intensity !== undefined ? (Number(raw.intensity) <= 0.48 ? "low" : (Number(raw.intensity) >= 0.82 ? "high" : "medium")) : "medium");
    const mapped = INTENSITY_MAP[intensityLevel];

    return {
        enabled: typeof raw.enabled === "boolean" ? raw.enabled : Boolean(prev.enabled),
        emergency_disable: typeof raw.emergency_disable === "boolean" ? raw.emergency_disable : Boolean(prev.emergency_disable),
        festival,
        target_service: target,
        mode,
        speed: Number(clamp(raw.speed ?? prev.speed, 0.4, 1.8, 0.85).toFixed(2)),
        intensity_level: intensityLevel,
        intensity: Number(clamp(raw.intensity ?? mapped.intensity, 0.2, 1.0, mapped.intensity).toFixed(2)),
        density: Number(clamp(raw.density ?? mapped.density, 0.2, 1.0, mapped.density).toFixed(2)),
        decorations: {
            particles: typeof dec.particles === "boolean" ? dec.particles : Boolean(prevDec.particles),
            lights: typeof dec.lights === "boolean" ? dec.lights : Boolean(prevDec.lights),
            corners: typeof dec.corners === "boolean" ? dec.corners : Boolean(prevDec.corners),
            patterns: typeof dec.patterns === "boolean" ? dec.patterns : Boolean(prevDec.patterns)
        },
        schedule: {
            enabled: typeof sch.enabled === "boolean" ? sch.enabled : Boolean(prevSch.enabled),
            start_at: typeof sch.start_at === "string" ? sch.start_at.trim().slice(0, 25) : String(prevSch.start_at || ""),
            end_at: typeof sch.end_at === "string" ? sch.end_at.trim().slice(0, 25) : String(prevSch.end_at || "")
        },
        published_at: raw.published_at !== undefined ? raw.published_at : (prev.published_at || null),
        updated_at: new Date().toISOString(),
        updated_by: String(raw.updated_by || prev.updated_by || "Admin").slice(0, 80),
        timezone: TIMEZONE
    };
}

function readConfig() {
    ensureDir();
    if (!fs.existsSync(CONFIG_FILE)) {
        fs.writeFileSync(CONFIG_FILE, JSON.stringify(DEFAULT_CONFIG, null, 2), "utf8");
        return { ...DEFAULT_CONFIG, decorations: { ...DEFAULT_CONFIG.decorations }, schedule: { ...DEFAULT_CONFIG.schedule } };
    }
    try {
        const parsed = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8"));
        return sanitizeConfig(parsed, DEFAULT_CONFIG);
    } catch (e) {
        console.error("[FestivalEffects] Failed to read config, recovering defaults:", e.message);
        return { ...DEFAULT_CONFIG, decorations: { ...DEFAULT_CONFIG.decorations }, schedule: { ...DEFAULT_CONFIG.schedule } };
    }
}

function writeConfig(cfg) {
    ensureDir();
    const tmp = `${CONFIG_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), "utf8");
    fs.renameSync(tmp, CONFIG_FILE);
    return cfg;
}

/**
 * Parse datetime strings strictly in Asia/Kolkata (+05:30) if no explicit offset/Z is given.
 */
function parseIstTimestamp(val) {
    if (!val || typeof val !== "string") return null;
    const s = val.trim();
    if (!s) return null;
    // Already has timezone offset or Z
    if (/Z$|[+\-]\d{2}:\d{2}$/.test(s)) {
        const t = Date.parse(s);
        return Number.isFinite(t) ? t : null;
    }
    // datetime-local format YYYY-MM-DDTHH:mm(:ss)
    if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2})?$/.test(s)) {
        const iso = s.replace(" ", "T");
        const withSec = iso.length === 16 ? `${iso}:00` : iso;
        const t = Date.parse(`${withSec}+05:30`);
        return Number.isFinite(t) ? t : null;
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
        const t = Date.parse(`${s}T00:00:00+05:30`);
        return Number.isFinite(t) ? t : null;
    }
    return null;
}

function formatNowIst(nowMs = Date.now()) {
    try {
        return new Intl.DateTimeFormat("en-CA", {
            timeZone: TIMEZONE,
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
            hour12: false
        }).format(new Date(nowMs)).replace(", ", "T") + "+05:30";
    } catch {
        return new Date(nowMs).toISOString();
    }
}

function normalizeService(input) {
    const s = String(input || "thulirva").toLowerCase().trim();
    if (s === "kc" || s === "meat_seafood" || s === "kari_and_catch" || s === "meat") return "kc";
    return "thulirva";
}

function resolveStatus(cfg, service = "thulirva", nowMs = Date.now()) {
    const svc = normalizeService(service);
    const serverTimeIst = formatNowIst(nowMs);
    const base = {
        service: svc,
        timezone: TIMEZONE,
        server_time_ist: serverTimeIst
    };

    if (cfg.emergency_disable) {
        return { ...base, active: false, reason: "emergency_disable", effect: null };
    }
    if (!cfg.enabled) {
        return { ...base, active: false, reason: "disabled", effect: null };
    }
    if (cfg.mode === "force_off") {
        return { ...base, active: false, reason: "manual_off", effect: null };
    }
    if (cfg.target_service !== "both" && cfg.target_service !== svc) {
        return { ...base, active: false, reason: "service_excluded", effect: null };
    }

    if (cfg.mode === "auto" && cfg.schedule?.enabled) {
        const startMs = parseIstTimestamp(cfg.schedule.start_at);
        const endMs = parseIstTimestamp(cfg.schedule.end_at);
        if (startMs && nowMs < startMs) {
            return { ...base, active: false, reason: "scheduled_future", starts_at: cfg.schedule.start_at, effect: null };
        }
        if (endMs && nowMs > endMs) {
            return { ...base, active: false, reason: "expired", ended_at: cfg.schedule.end_at, effect: null };
        }
    }

    return {
        ...base,
        active: true,
        reason: cfg.mode === "force_on" ? "manual_override" : (cfg.schedule?.enabled ? "scheduled_active" : "active"),
        effect: {
            festival: cfg.festival,
            target_service: cfg.target_service,
            speed: cfg.speed,
            intensity_level: cfg.intensity_level || "medium",
            intensity: cfg.intensity,
            density: cfg.density,
            decorations: { ...cfg.decorations },
            published_at: cfg.published_at,
            updated_at: cfg.updated_at
        }
    };
}

function updateConfig(patch, adminName = "Admin") {
    const prev = readConfig();
    const next = sanitizeConfig({ ...patch, updated_by: adminName }, prev);
    writeConfig(next);
    return next;
}

function publishConfig(patch = {}, adminName = "Admin") {
    const prev = readConfig();
    const useSchedule = Boolean(patch?.schedule?.enabled ?? prev.schedule?.enabled);
    const next = sanitizeConfig({
        ...patch,
        enabled: true,
        emergency_disable: false,
        mode: useSchedule && patch.mode !== "force_on" ? "auto" : (patch.mode || "force_on"),
        published_at: new Date().toISOString(),
        updated_by: adminName
    }, prev);
    writeConfig(next);
    return next;
}

function emergencyDisable(adminName = "Admin") {
    const prev = readConfig();
    const next = sanitizeConfig({
        enabled: false,
        emergency_disable: true,
        mode: "force_off",
        updated_by: adminName
    }, prev);
    writeConfig(next);
    return next;
}

module.exports = {
    TIMEZONE,
    FESTIVAL_CATALOG,
    readConfig,
    updateConfig,
    publishConfig,
    emergencyDisable,
    resolveStatus,
    formatNowIst
};

