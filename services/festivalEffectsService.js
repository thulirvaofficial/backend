const fs = require("fs");
const path = require("path");
const { pool } = require("../config/database");

const DATA_DIR = path.resolve(__dirname, "..", "data");
const CONFIG_FILE = path.join(DATA_DIR, "festival_effects.json");
const DB_SETTING_KEY = "festive_themes_config_v3";
const TIMEZONE = "Asia/Kolkata";

const FESTIVAL_CATALOG = [
    {
        id: "christmas",
        name: "Christmas",
        tagline: "Layered snowfall, snow-cap rim, warm filament fairy lights & frosted aura",
        decorations: {
            particles: "Multi-depth snowfall with wind drift",
            lights: "Warm golden filament fairy lights",
            corners: "Snow-cap rim & frosted pine edges",
            atmosphere: "Subtle winter glow & bokeh"
        }
    },
    {
        id: "new_year",
        name: "New Year",
        tagline: "Champagne gold sparklers, rising stardust bokeh, shimmer hairline & midnight glow",
        decorations: {
            particles: "Golden sparkler glints & champagne bokeh",
            lights: "Metallic gold shimmer hairline",
            corners: "Fine-line starburst corner filigree",
            atmosphere: "Subtle midnight champagne aura"
        }
    },
    {
        id: "diwali",
        name: "Diwali",
        tagline: "Sculpted brass diyas with live flames, golden bokeh embers, light rays & rangoli",
        decorations: {
            particles: "Rising golden embers & bokeh sparks",
            lights: "Warm golden festoon lights",
            corners: "Glowing traditional oil lamps (diyas)",
            atmosphere: "Warm light rays & rangoli filigree"
        }
    },
    {
        id: "pongal",
        name: "Pongal",
        tagline: "Pulli kolam corners, sculpted sugarcane stalks, sunlit rays & drifting petals",
        decorations: {
            particles: "Sunlit marigold & jasmine petals",
            lights: "Golden harvest shimmer border",
            corners: "Sugarcane stalks & pulli kolam corners",
            atmosphere: "Warm golden harvest sunlight"
        }
    },
    {
        id: "ramzan",
        name: "Ramadan / Ramzan",
        tagline: "Hanging brass crescent lanterns, starlight twinkle & Islamic geometric corners",
        decorations: {
            particles: "Warm golden dust & starlight",
            lights: "Soft gold crescent accent strip",
            corners: "Hanging brass lanterns (fanous)",
            atmosphere: "Islamic geometric filigree & lantern glow"
        }
    },
    {
        id: "holi",
        name: "Holi",
        tagline: "Edge-side gulal powder clouds, drifting colour particles & soft bursts",
        decorations: {
            particles: "Drifting gulal colour particles",
            lights: "Prism shimmer top edge line",
            corners: "Edge-side soft powder bursts",
            atmosphere: "Outer-margin coloured powder clouds"
        }
    },
    {
        id: "halloween",
        name: "Halloween",
        tagline: "Drifting bottom mist, moonlit glow, fine cobwebs & gliding bat silhouettes",
        decorations: {
            particles: "Gliding bats & twilight embers",
            lights: "Muted amber twilight edge glow",
            corners: "Fine-line cobweb corner filigree",
            atmosphere: "Bottom drifting fog & moonlit aura"
        }
    }
];

const VALID_FESTIVALS = new Set(FESTIVAL_CATALOG.map(f => f.id));
const VALID_MODES = new Set(["auto", "force_on", "force_off"]);
const INTENSITY_MAP = {
    low: { intensity: 0.45, density: 0.45 },
    medium: { intensity: 0.78, density: 0.75 },
    high: { intensity: 1.0, density: 1.0 }
};

function makeDefaultServiceConfig(defaultFestival = "christmas") {
    return {
        enabled: false,
        emergency_disable: false,
        festival: defaultFestival,
        mode: "auto",
        speed: 1.0,
        intensity_level: "medium",
        intensity: 0.78,
        density: 0.75,
        decorations: {
            particles: true,
            lights: true,
            corners: true,
            atmosphere: true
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
}

function makeDefaultStore() {
    return {
        version: 3,
        timezone: TIMEZONE,
        thulirva: makeDefaultServiceConfig("christmas"),
        kc: makeDefaultServiceConfig("diwali")
    };
}

function ensureDir() {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

function clamp(num, min, max, fallback) {
    const n = Number(num);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
}

function normalizeService(input) {
    const s = String(input || "thulirva").toLowerCase().trim();
    if (s === "kc" || s === "meat_seafood" || s === "kari_and_catch" || s === "meat") return "kc";
    return "thulirva";
}

function sanitizeServiceConfig(raw = {}, prev = makeDefaultServiceConfig()) {
    const rawFest = raw.festival === "ramadan" ? "ramzan" : raw.festival;
    const festival = VALID_FESTIVALS.has(rawFest)
        ? rawFest
        : (VALID_FESTIVALS.has(prev.festival) ? prev.festival : "christmas");
    const mode = VALID_MODES.has(raw.mode) ? raw.mode : (VALID_MODES.has(prev.mode) ? prev.mode : "auto");
    const rawLevel = String(raw.intensity_level || prev.intensity_level || "medium").toLowerCase();
    const intensityLevel = INTENSITY_MAP[rawLevel] ? rawLevel : "medium";
    const mapped = INTENSITY_MAP[intensityLevel];

    const dec = raw.decorations && typeof raw.decorations === "object" ? raw.decorations : {};
    const prevDec = prev.decorations || { particles: true, lights: true, corners: true, atmosphere: true };
    const sch = raw.schedule && typeof raw.schedule === "object" ? raw.schedule : {};
    const prevSch = prev.schedule || { enabled: false, start_at: "", end_at: "" };

    return {
        enabled: typeof raw.enabled === "boolean" ? raw.enabled : Boolean(prev.enabled),
        emergency_disable: typeof raw.emergency_disable === "boolean" ? raw.emergency_disable : Boolean(prev.emergency_disable),
        festival,
        mode,
        speed: Number(clamp(raw.speed ?? prev.speed, 0.4, 2.0, 1.0).toFixed(2)),
        intensity_level: intensityLevel,
        intensity: Number(clamp(raw.intensity ?? mapped.intensity, 0.25, 1.0, mapped.intensity).toFixed(2)),
        density: Number(clamp(raw.density ?? mapped.density, 0.25, 1.0, mapped.density).toFixed(2)),
        decorations: {
            particles: typeof dec.particles === "boolean" ? dec.particles : Boolean(prevDec.particles),
            lights: typeof dec.lights === "boolean" ? dec.lights : Boolean(prevDec.lights),
            corners: typeof dec.corners === "boolean" ? dec.corners : Boolean(prevDec.corners),
            atmosphere: typeof (dec.atmosphere ?? dec.patterns) === "boolean"
                ? Boolean(dec.atmosphere ?? dec.patterns)
                : Boolean(prevDec.atmosphere ?? prevDec.patterns ?? true)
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

function normalizeStore(parsed) {
    const def = makeDefaultStore();
    if (!parsed || typeof parsed !== "object") return def;
    // Upgrade legacy v1/v2 single-object store seamlessly into independent per-service store
    if (!parsed.thulirva && !parsed.kc && parsed.festival) {
        const target = parsed.target_service || "both";
        const th = target === "both" || target === "thulirva"
            ? sanitizeServiceConfig(parsed, def.thulirva)
            : def.thulirva;
        const kc = target === "both" || target === "kc"
            ? sanitizeServiceConfig(parsed, def.kc)
            : def.kc;
        return { version: 3, timezone: TIMEZONE, thulirva: th, kc };
    }
    return {
        version: 3,
        timezone: TIMEZONE,
        thulirva: sanitizeServiceConfig(parsed.thulirva || {}, def.thulirva),
        kc: sanitizeServiceConfig(parsed.kc || {}, def.kc)
    };
}

function readFromFile() {
    ensureDir();
    if (!fs.existsSync(CONFIG_FILE)) return makeDefaultStore();
    try {
        return normalizeStore(JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8")));
    } catch (e) {
        console.warn("[FestiveEffects] File read error, using defaults:", e.message);
        return makeDefaultStore();
    }
}

function writeToFile(store) {
    try {
        ensureDir();
        const tmp = `${CONFIG_FILE}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(store, null, 2), "utf8");
        fs.renameSync(tmp, CONFIG_FILE);
    } catch (e) {
        console.warn("[FestiveEffects] File write warn:", e.message);
    }
}

async function readStore() {
    try {
        const res = await pool.query(
            "SELECT setting_value FROM system_settings WHERE setting_key = $1 LIMIT 1",
            [DB_SETTING_KEY]
        );
        if (res.rows && res.rows[0]?.setting_value) {
            const parsed = JSON.parse(res.rows[0].setting_value);
            return normalizeStore(parsed);
        }
    } catch (_) {}
    return readFromFile();
}

async function writeStore(store) {
    const clean = normalizeStore(store);
    writeToFile(clean);
    try {
        await pool.query(
            `INSERT INTO system_settings (setting_key, setting_value)
             VALUES ($1, $2)
             ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value`,
            [DB_SETTING_KEY, JSON.stringify(clean)]
        );
    } catch (e) {
        console.warn("[FestiveEffects] DB save fallback to file:", e.message);
    }
    return clean;
}

function parseIstTimestamp(val) {
    if (!val || typeof val !== "string") return null;
    const s = val.trim();
    if (!s) return null;
    if (/Z$|[+\-]\d{2}:\d{2}$/.test(s)) {
        const t = Date.parse(s);
        return Number.isFinite(t) ? t : null;
    }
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

function resolveServiceStatus(cfg, service = "thulirva", nowMs = Date.now()) {
    const svc = normalizeService(service);
    const serverTimeIst = formatNowIst(nowMs);
    const base = { service: svc, timezone: TIMEZONE, server_time_ist: serverTimeIst };

    if (!cfg) return { ...base, active: false, reason: "disabled", effect: null };
    if (cfg.emergency_disable) return { ...base, active: false, reason: "emergency_disable", effect: null };
    if (!cfg.enabled) return { ...base, active: false, reason: "disabled", effect: null };
    if (cfg.mode === "force_off") return { ...base, active: false, reason: "manual_off", effect: null };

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
            service: svc,
            festival: cfg.festival,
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

function pickTargets(targetService) {
    const t = String(targetService || "thulirva").toLowerCase().trim();
    if (t === "both" || t === "all") return ["thulirva", "kc"];
    return [normalizeService(t)];
}

async function updateConfig(targetService, patch, adminName = "Admin") {
    const store = await readStore();
    for (const svc of pickTargets(targetService)) {
        store[svc] = sanitizeServiceConfig({ ...patch, updated_by: adminName }, store[svc]);
    }
    return writeStore(store);
}

async function publishConfig(targetService, patch = {}, adminName = "Admin") {
    const store = await readStore();
    for (const svc of pickTargets(targetService)) {
        const prev = store[svc];
        const useSchedule = Boolean(patch?.schedule?.enabled ?? prev.schedule?.enabled);
        store[svc] = sanitizeServiceConfig({
            ...patch,
            enabled: true,
            emergency_disable: false,
            mode: useSchedule && patch.mode !== "force_on" ? "auto" : (patch.mode || "force_on"),
            published_at: new Date().toISOString(),
            updated_by: adminName
        }, prev);
    }
    return writeStore(store);
}

async function disableService(targetService = "both", adminName = "Admin") {
    const store = await readStore();
    for (const svc of pickTargets(targetService)) {
        store[svc] = sanitizeServiceConfig({
            enabled: false,
            emergency_disable: targetService === "both",
            mode: "force_off",
            updated_by: adminName
        }, store[svc]);
    }
    return writeStore(store);
}

module.exports = {
    TIMEZONE,
    FESTIVAL_CATALOG,
    readStore,
    updateConfig,
    publishConfig,
    disableService,
    resolveServiceStatus,
    formatNowIst,
    normalizeService
};
