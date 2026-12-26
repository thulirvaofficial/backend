const fs = require("fs");
const path = require("path");
const { pool } = require("../config/database");

const DATA_DIR = path.resolve(__dirname, "..", "data");
const AREAS_FILE = path.join(DATA_DIR, "serviceable_areas.json");

// Default 15 Thulirva Serviceable Areas
const INITIAL_15_AREAS = [
    {
        id: 1,
        area_name: "Oragadam",
        city: "Chennai / Kanchipuram",
        state: "Tamil Nadu",
        pincode: "603109",
        boundary_type: "polygon",
        latitude: 12.8342,
        longitude: 79.9575,
        radius_meters: 5000,
        is_serviceable: true,
        is_active: true,
        delivery_charge: 30,
        minimum_order_amount: 199,
        estimated_delivery_time: "30-45 minutes"
    },
    {
        id: 2,
        area_name: "Padapai",
        city: "Chennai / Kanchipuram",
        state: "Tamil Nadu",
        pincode: "601301",
        boundary_type: "polygon",
        latitude: 12.8988,
        longitude: 80.0152,
        radius_meters: 5000,
        is_serviceable: true,
        is_active: true,
        delivery_charge: 30,
        minimum_order_amount: 199,
        estimated_delivery_time: "35-50 minutes"
    },
    {
        id: 3,
        area_name: "Sriperumbudur",
        city: "Kanchipuram",
        state: "Tamil Nadu",
        pincode: "602105",
        boundary_type: "polygon",
        latitude: 12.9691,
        longitude: 79.9482,
        radius_meters: 6000,
        is_serviceable: true,
        is_active: true,
        delivery_charge: 30,
        minimum_order_amount: 199,
        estimated_delivery_time: "30-45 minutes"
    },
    {
        id: 4,
        area_name: "Valasaravakkam",
        city: "Chennai",
        state: "Tamil Nadu",
        pincode: "600087",
        boundary_type: "polygon",
        latitude: 13.0403,
        longitude: 80.1723,
        radius_meters: 4000,
        is_serviceable: true,
        is_active: true,
        delivery_charge: 0,
        minimum_order_amount: 149,
        estimated_delivery_time: "25-35 minutes"
    },
    {
        id: 5,
        area_name: "Porur",
        city: "Chennai",
        state: "Tamil Nadu",
        pincode: "600116",
        boundary_type: "polygon",
        latitude: 13.0382,
        longitude: 80.1565,
        radius_meters: 4500,
        is_serviceable: true,
        is_active: true,
        delivery_charge: 0,
        minimum_order_amount: 149,
        estimated_delivery_time: "25-35 minutes"
    },
    {
        id: 6,
        area_name: "Virugambakkam",
        city: "Chennai",
        state: "Tamil Nadu",
        pincode: "600092",
        boundary_type: "polygon",
        latitude: 13.0537,
        longitude: 80.1916,
        radius_meters: 4000,
        is_serviceable: true,
        is_active: true,
        delivery_charge: 0,
        minimum_order_amount: 149,
        estimated_delivery_time: "20-30 minutes"
    },
    {
        id: 7,
        area_name: "Vadapalani",
        city: "Chennai",
        state: "Tamil Nadu",
        pincode: "600026",
        boundary_type: "polygon",
        latitude: 13.0500,
        longitude: 80.2121,
        radius_meters: 3500,
        is_serviceable: true,
        is_active: true,
        delivery_charge: 0,
        minimum_order_amount: 149,
        estimated_delivery_time: "20-30 minutes"
    },
    {
        id: 8,
        area_name: "Koyambedu",
        city: "Chennai",
        state: "Tamil Nadu",
        pincode: "600107",
        boundary_type: "polygon",
        latitude: 13.0694,
        longitude: 80.1948,
        radius_meters: 4000,
        is_serviceable: true,
        is_active: true,
        delivery_charge: 0,
        minimum_order_amount: 149,
        estimated_delivery_time: "25-35 minutes"
    },
    {
        id: 9,
        area_name: "KK Nagar",
        city: "Chennai",
        state: "Tamil Nadu",
        pincode: "600078",
        boundary_type: "polygon",
        latitude: 13.0410,
        longitude: 80.1994,
        radius_meters: 3500,
        is_serviceable: true,
        is_active: true,
        delivery_charge: 0,
        minimum_order_amount: 149,
        estimated_delivery_time: "20-30 minutes"
    },
    {
        id: 10,
        area_name: "Alapakkam",
        city: "Chennai",
        state: "Tamil Nadu",
        pincode: "600116",
        boundary_type: "polygon",
        latitude: 13.0475,
        longitude: 80.1601,
        radius_meters: 3500,
        is_serviceable: true,
        is_active: true,
        delivery_charge: 0,
        minimum_order_amount: 149,
        estimated_delivery_time: "25-35 minutes"
    },
    {
        id: 11,
        area_name: "Maduravoyal",
        city: "Chennai",
        state: "Tamil Nadu",
        pincode: "600095",
        boundary_type: "polygon",
        latitude: 13.0637,
        longitude: 80.1661,
        radius_meters: 4000,
        is_serviceable: true,
        is_active: true,
        coverage_status: "active",
        delivery_charge: 0,
        minimum_order_amount: 149,
        estimated_delivery_time: "25-35 minutes"
    },
    {
        id: 12,
        area_name: "Anna Nagar",
        city: "Chennai",
        state: "Tamil Nadu",
        pincode: "600040, 600101, 600102",
        boundary_type: "polygon",
        latitude: 13.0850,
        longitude: 80.2100,
        radius_meters: 4500,
        is_serviceable: false,
        is_active: false,
        coverage_status: "coming_soon",
        delivery_charge: 0,
        minimum_order_amount: 199,
        estimated_delivery_time: "Coming Soon"
    },
    {
        id: 13,
        area_name: "T Nagar",
        city: "Chennai",
        state: "Tamil Nadu",
        pincode: "600017",
        boundary_type: "polygon",
        latitude: 13.0418,
        longitude: 80.2341,
        radius_meters: 4000,
        is_serviceable: false,
        is_active: false,
        coverage_status: "coming_soon",
        delivery_charge: 0,
        minimum_order_amount: 149,
        estimated_delivery_time: "Coming Soon"
    },
    {
        id: 14,
        area_name: "Velachery",
        city: "Chennai",
        state: "Tamil Nadu",
        pincode: "600042",
        boundary_type: "polygon",
        latitude: 12.9800,
        longitude: 80.2200,
        radius_meters: 4500,
        is_serviceable: false,
        is_active: false,
        coverage_status: "coming_soon",
        delivery_charge: 0,
        minimum_order_amount: 149,
        estimated_delivery_time: "Coming Soon"
    },
    {
        id: 15,
        area_name: "Adyar",
        city: "Chennai",
        state: "Tamil Nadu",
        pincode: "600020",
        boundary_type: "polygon",
        latitude: 13.0012,
        longitude: 80.2565,
        radius_meters: 4500,
        is_serviceable: false,
        is_active: false,
        coverage_status: "coming_soon",
        delivery_charge: 0,
        minimum_order_amount: 199,
        estimated_delivery_time: "Coming Soon"
    },
    {
        id: 16,
        area_name: "Thiruverkadu",
        city: "Chennai",
        state: "Tamil Nadu",
        pincode: "600077",
        boundary_type: "polygon",
        latitude: 13.0697,
        longitude: 80.1245,
        radius_meters: 5000,
        is_serviceable: true,
        is_active: true,
        coverage_status: "active",
        delivery_charge: 0,
        minimum_order_amount: 149,
        estimated_delivery_time: "25-35 minutes"
    },
    {
        id: 17,
        area_name: "Padur",
        city: "Chennai / Kanchipuram",
        state: "Tamil Nadu",
        pincode: "603103",
        boundary_type: "polygon",
        latitude: 12.7983,
        longitude: 80.2227,
        radius_meters: 5000,
        is_serviceable: true,
        is_active: true,
        coverage_status: "active",
        delivery_charge: 30,
        minimum_order_amount: 149,
        estimated_delivery_time: "25-35 minutes"
    }
];

// Generate polygonal geofence surrounding a center coordinate (approx 4km polygon with 6 vertices)
function generatePolygonForCenter(lat, lng, delta = 0.035) {
    return [
        { lat: Number((lat + delta).toFixed(6)), lng: Number(lng.toFixed(6)) },
        { lat: Number((lat + delta * 0.5).toFixed(6)), lng: Number((lng + delta * 0.866).toFixed(6)) },
        { lat: Number((lat - delta * 0.5).toFixed(6)), lng: Number((lng + delta * 0.866).toFixed(6)) },
        { lat: Number((lat - delta).toFixed(6)), lng: Number(lng.toFixed(6)) },
        { lat: Number((lat - delta * 0.5).toFixed(6)), lng: Number((lng - delta * 0.866).toFixed(6)) },
        { lat: Number((lat + delta * 0.5).toFixed(6)), lng: Number((lng - delta * 0.866).toFixed(6)) }
    ];
}

// Populate polygon coordinates & standardized fields for all initial areas
INITIAL_15_AREAS.forEach(area => {
    area.location_id = area.id;
    area.country = "India";
    area.delivery_type = "doorstep";
    area.delivery_time = area.estimated_delivery_time;
    if (area.is_active === undefined) area.is_active = true;
    if (area.is_serviceable === undefined) area.is_serviceable = true;
    if (!area.coverage_status) {
        area.coverage_status = area.is_active && area.is_serviceable ? "active" : "coming_soon";
    }
    area.boundary_coordinates = generatePolygonForCenter(area.latitude, area.longitude);
    area.boundary_polygon = area.boundary_coordinates;
    area.created_at = area.created_at || new Date().toISOString();
    area.updated_at = new Date().toISOString();
});

// Load areas from disk or initialize
function loadAreasFromDisk() {
    try {
        if (!fs.existsSync(DATA_DIR)) {
            fs.mkdirSync(DATA_DIR, { recursive: true });
        }
        if (fs.existsSync(AREAS_FILE)) {
            const content = fs.readFileSync(AREAS_FILE, "utf-8");
            const parsed = JSON.parse(content);
            if (Array.isArray(parsed) && parsed.length > 0) {
                // Ensure default configured areas (such as Thiruverkadu & Padur) exist in disk store
                let modified = false;
                for (const initial of INITIAL_15_AREAS) {
                    const exists = parsed.some(p => p.area_name && p.area_name.toLowerCase().trim() === initial.area_name.toLowerCase().trim());
                    if (!exists) {
                        parsed.push(initial);
                        modified = true;
                    }
                }
                if (modified) {
                    saveAreasToDisk(parsed);
                }
                return parsed;
            }
        }
    } catch (err) {
        console.warn("[SERVICEABILITY LOAD WARN]:", err.message);
    }
    saveAreasToDisk(INITIAL_15_AREAS);
    return [...INITIAL_15_AREAS];
}

function saveAreasToDisk(areas) {
    try {
        if (!fs.existsSync(DATA_DIR)) {
            fs.mkdirSync(DATA_DIR, { recursive: true });
        }
        fs.writeFileSync(AREAS_FILE, JSON.stringify(areas, null, 2), "utf-8");
    } catch (err) {
        console.warn("[SERVICEABILITY SAVE WARN]:", err.message);
    }
}

let MEMORY_AREAS = loadAreasFromDisk();

/* ============================================================
   GEOSPATIAL HELPER FUNCTIONS
============================================================ */

/**
 * Normalize polygon vertices from {lat,lng}, {latitude,longitude}, [lat,lng],
 * or GeoJSON Polygon { type: "Polygon", coordinates: [[[lng, lat], ...]] }.
 */
function normalizePolygonCoords(raw) {
    if (!raw) return [];
    let data = raw;
    if (typeof data === "string") {
        try { data = JSON.parse(data); } catch (_) { return []; }
    }
    if (data && typeof data === "object" && !Array.isArray(data) && data.type === "Polygon" && Array.isArray(data.coordinates?.[0])) {
        return data.coordinates[0]
            .map(pair => ({ lat: Number(pair[1]), lng: Number(pair[0]) }))
            .filter(p => Number.isFinite(p.lat) && Number.isFinite(p.lng));
    }
    if (!Array.isArray(data)) return [];
    return data
        .map(v => {
            if (Array.isArray(v) && v.length >= 2) {
                return { lat: Number(v[0]), lng: Number(v[1]) };
            }
            return { lat: Number(v?.lat ?? v?.latitude), lng: Number(v?.lng ?? v?.longitude) };
        })
        .filter(p => Number.isFinite(p.lat) && Number.isFinite(p.lng));
}

function pointOnSegment(px, py, x1, y1, x2, y2, eps = 1e-9) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    if (lenSq < 1e-24) {
        return Math.hypot(px - x1, py - y1) <= eps;
    }
    const cross = (py - y1) * dx - (px - x1) * dy;
    if (Math.abs(cross) > eps * Math.sqrt(lenSq)) return false;
    const dot = (px - x1) * dx + (py - y1) * dy;
    return dot >= -eps && dot <= lenSq + eps;
}

/**
 * Standard Ray-Casting algorithm with exact edge/vertex boundary inclusion.
 * @param {[number, number]} point [lat, lng]
 * @param {Array|Object} rawVs
 */
function pointInPolygon(point, rawVs) {
    const vs = normalizePolygonCoords(rawVs);
    if (vs.length < 3) return false;
    const x = Number(point[0]);
    const y = Number(point[1]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
    let inside = false;

    for (let i = 0, j = vs.length - 1; i < vs.length; j = i++) {
        const xi = vs[i].lat;
        const yi = vs[i].lng;
        const xj = vs[j].lat;
        const yj = vs[j].lng;

        // Treat points directly on a polygon edge or vertex as inside coverage
        if (pointOnSegment(x, y, xi, yi, xj, yj)) return true;

        if (Math.abs(yj - yi) < 1e-12) continue;
        const intersect = ((yi > y) !== (yj > y)) &&
            (x < (xj - xi) * (y - yi) / (yj - yi) + xi);
        if (intersect) inside = !inside;
    }
    return inside;
}

/**
 * Haversine formula to calculate great-circle distance between two points in meters
 */
function haversineDistanceMeters(lat1, lon1, lat2, lon2) {
    const R = 6371000; // meters
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLon = (lon2 - lon1) * Math.PI / 180;
    const a =
        Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
        Math.sin(dLon / 2) * Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
}

/**
 * Clean and normalize pincode string for comparison
 */
function matchPincode(targetPin, areaPincodes) {
    if (!targetPin || !areaPincodes) return false;
    const areaTokens = String(areaPincodes).split(/[,|\s]+/).map(p => p.trim().replace(/\D/g, "")).filter(Boolean);
    if (!areaTokens.length) return false;
    const sixDigitMatches = String(targetPin).match(/\b\d{6}\b/g);
    if (sixDigitMatches && sixDigitMatches.length) {
        return sixDigitMatches.some(pin => areaTokens.includes(pin));
    }
    const targetClean = String(targetPin).trim().replace(/\D/g, "");
    return Boolean(targetClean && areaTokens.includes(targetClean));
}

/* ============================================================
   SERVICEABILITY CORE METHODS
============================================================ */

const { DAILY_SERVICE, MEAT_SERVICE, normalizeServiceType } = require("../utils/serviceIsolation");

// Cache disabled (TTL=0) so admin delivery-area edits apply immediately with zero stale coverage
const SERVICEABILITY_CACHE = new Map();
const CACHE_TTL_MS = 0;
const CACHE_MAX_SIZE = 500;

function invalidateServiceabilityCache() {
    SERVICEABILITY_CACHE.clear();
}

function getCachedCheck(key) {
    const entry = SERVICEABILITY_CACHE.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
        SERVICEABILITY_CACHE.delete(key);
        return null;
    }
    return { ...entry.value, cached: true };
}

function setCachedCheck(key, value) {
    if (SERVICEABILITY_CACHE.size >= CACHE_MAX_SIZE) {
        const firstKey = SERVICEABILITY_CACHE.keys().next().value;
        if (firstKey !== undefined) SERVICEABILITY_CACHE.delete(firstKey);
    }
    SERVICEABILITY_CACHE.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
}

function parseJsonArray(raw, fallback = []) {
    if (Array.isArray(raw)) return raw;
    if (typeof raw === "string" && raw.trim()) {
        try {
            const p = JSON.parse(raw);
            return Array.isArray(p) ? p : fallback;
        } catch (_) {}
    }
    return fallback;
}

function normalizeZoneRecord(r) {
    if (!r) return null;
    const coords = normalizePolygonCoords(r.boundary_coordinates);

    const isActiveLegacy = r.is_active !== false && r.is_serviceable !== false;
    const statusRaw = String(r.service_status || (isActiveLegacy ? "active" : "inactive")).toLowerCase().trim();
    const serviceStatus = ["active", "inactive", "suspended"].includes(statusRaw)
        ? statusRaw
        : (isActiveLegacy ? "active" : "inactive");

    const baseCharge = Number(r.delivery_charge || 0);
    const baseMin = Number(r.minimum_order_amount || 0);
    const baseEta = r.estimated_delivery_time || "30-45 minutes";

    // Centralized company-wide geographical coverage: active zones cover both Thulirva & KC by default,
    // while explicit false flags allow independent operational suspension per service.
    const thulirvaEnabled = r.thulirva_enabled !== undefined && r.thulirva_enabled !== null
        ? Boolean(r.thulirva_enabled)
        : true;
    const kcEnabled = r.kc_enabled !== undefined && r.kc_enabled !== null
        ? Boolean(r.kc_enabled)
        : true;

    const thulirvaCharge = r.thulirva_delivery_charge !== undefined && r.thulirva_delivery_charge !== null
        ? Number(r.thulirva_delivery_charge)
        : baseCharge;
    const kcCharge = r.kc_delivery_charge !== undefined && r.kc_delivery_charge !== null
        ? Number(r.kc_delivery_charge)
        : (baseCharge > 0 ? baseCharge : 40);

    const thulirvaMin = r.thulirva_min_order !== undefined && r.thulirva_min_order !== null
        ? Number(r.thulirva_min_order)
        : baseMin;
    const kcMin = r.kc_min_order !== undefined && r.kc_min_order !== null
        ? Number(r.kc_min_order)
        : (baseMin > 0 ? baseMin : 299);

    const thulirvaEta = r.thulirva_eta || baseEta;
    const kcEta = r.kc_eta || "Pre-order slot delivery";

    const slots = parseJsonArray(r.delivery_slots, ["6:00 AM - 8:00 AM", "8:00 AM - 10:00 AM", "5:00 PM - 7:00 PM"]);
    const availCats = parseJsonArray(r.available_categories, []);
    const unavailProdIds = parseJsonArray(r.unavailable_product_ids, []).map(Number).filter(n => !isNaN(n));

    let zoneColor = "#94A3B8"; // inactive
    if (serviceStatus === "suspended") zoneColor = "#D97706";
    else if (serviceStatus === "active") {
        if (thulirvaEnabled && kcEnabled) zoneColor = "#15803D";
        else if (thulirvaEnabled) zoneColor = "#174B36";
        else if (kcEnabled) zoneColor = "#D4A63D";
    }

    return {
        id: Number(r.id),
        area_name: r.area_name,
        city: r.city || "Chennai",
        state: r.state || "Tamil Nadu",
        pincode: r.pincode || "",
        boundary_type: r.boundary_type === "circle" ? "circle" : "polygon",
        boundary_coordinates: coords,
        latitude: Number(r.latitude || 13.0827),
        longitude: Number(r.longitude || 80.2707),
        radius_meters: Number(r.radius_meters || 5000),
        is_serviceable: serviceStatus === "active" && (thulirvaEnabled || kcEnabled),
        is_active: serviceStatus === "active",
        service_status: serviceStatus,
        coverage_status: serviceStatus === "active" ? "active" : (serviceStatus === "suspended" ? "suspended" : "coming_soon"),
        suspension_reason: r.suspension_reason || "",
        thulirva_enabled: thulirvaEnabled,
        kc_enabled: kcEnabled,
        thulirva_delivery_charge: thulirvaCharge,
        kc_delivery_charge: kcCharge,
        thulirva_min_order: thulirvaMin,
        kc_min_order: kcMin,
        thulirva_eta: thulirvaEta,
        kc_eta: kcEta,
        delivery_charge: baseCharge,
        minimum_order_amount: baseMin,
        estimated_delivery_time: baseEta,
        delivery_slots: slots,
        available_categories: availCats,
        unavailable_product_ids: unavailProdIds,
        kc_preorder_enabled: r.kc_preorder_enabled !== false,
        assigned_hub: r.assigned_hub || "Padur Central Hub",
        zone_color: zoneColor,
        created_at: r.created_at,
        updated_at: r.updated_at
    };
}

function pointMatchesZone(lat, lng, zone) {
    if (!zone) return false;
    if (zone.boundary_type === "circle") {
        const dist = haversineDistanceMeters(lat, lng, Number(zone.latitude), Number(zone.longitude));
        return dist <= Number(zone.radius_meters || 5000);
    }
    if (Array.isArray(zone.boundary_coordinates) && zone.boundary_coordinates.length >= 3) {
        return pointInPolygon([lat, lng], zone.boundary_coordinates);
    }
    if (zone.latitude && zone.longitude) {
        const dist = haversineDistanceMeters(lat, lng, Number(zone.latitude), Number(zone.longitude));
        return dist <= Number(zone.radius_meters || 5000);
    }
    return false;
}

/**
 * Fetch all areas from database or memory
 */
async function getAllAreas({ includeInactive = true, service_type = null } = {}) {
    let all = [];
    try {
        const result = await pool.query("SELECT * FROM serviceable_areas ORDER BY area_name ASC");
        if (result.rows && result.rows.length > 0) {
            all = result.rows.map(normalizeZoneRecord);
            MEMORY_AREAS = all;
        }
    } catch (_) {}

    if (!all.length) {
        all = MEMORY_AREAS.map(normalizeZoneRecord);
    }

    const activeCount = all.filter(a => a.service_status === "active").length;
    const suspendedCount = all.filter(a => a.service_status === "suspended").length;
    const inactiveCount = all.length - activeCount - suspendedCount;

    let list = includeInactive ? all : all.filter(a => a.service_status === "active");
    if (service_type && service_type !== "all") {
        const svc = normalizeServiceType(service_type, DAILY_SERVICE, false);
        list = list.filter(a => svc === MEAT_SERVICE ? a.kc_enabled : a.thulirva_enabled);
    }

    return {
        total: all.length,
        active: activeCount,
        suspended: suspendedCount,
        inactive: inactiveCount,
        areas: list
    };
}

/**
 * Normalizes locality or text for case-insensitive matching
 */
function normalizeLocality(text) {
    if (!text) return "";
    return String(text)
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, " ")
        .replace(/\b(nagar|road|street|st|rd|salai|lane|bypass|highway|main|west|east|north|south|hub|chennai|kanchipuram|tamil\s*nadu|india|municipality|taluk)\b/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}

/**
 * Dual-Service Polygon/Circle Serviceability Checker
 * Evaluates Thulirva (daily_essentials) and Kari & Catch (meat_seafood) independently.
 * NEVER assumes a PIN code is serviceable when explicit coordinates fall outside all configured zones.
 */
async function checkServiceability({
    latitude,
    longitude,
    pincode,
    area_name,
    area,
    locality,
    address,
    zone,
    delivery_location,
    service_type,
    product_id,
    category,
    bypass_cache = false
} = {}) {
    const lat = latitude !== undefined && latitude !== null && latitude !== "" ? Number(latitude) : null;
    const lng = longitude !== undefined && longitude !== null && longitude !== "" ? Number(longitude) : null;
    const hasCoords = lat !== null && lng !== null && !Number.isNaN(lat) && !Number.isNaN(lng);

    const rawPin = pincode || "";
    const cleanPin = String(rawPin).trim().replace(/\D/g, "");
    const pin = cleanPin.length >= 6 ? cleanPin.slice(0, 6) : (cleanPin.length > 0 ? cleanPin : null);

    const inputName = (area_name || area || locality || zone || delivery_location || "").trim();
    const cleanInputName = normalizeLocality(inputName);
    const cleanAddress = (address || "").toLowerCase();
    const requestedSvc = service_type && String(service_type).toLowerCase() !== "all"
        ? normalizeServiceType(service_type, null, false)
        : null;

    if (!hasCoords && !pin && !cleanInputName && !cleanAddress) {
        return {
            success: true,
            serviceable: false,
            availability_mode: "none",
            services: {
                [DAILY_SERVICE]: { available: false, reason: "Location not selected" },
                [MEAT_SERVICE]: { available: false, reason: "Location not selected" }
            },
            message: "Please provide coordinates, address, or pincode to check delivery availability.",
            area: null
        };
    }

    const cacheKey = hasCoords && !product_id && !category
        ? `${lat.toFixed(4)}:${lng.toFixed(4)}:${requestedSvc || "both"}`
        : null;
    if (cacheKey && !bypass_cache) {
        const hit = getCachedCheck(cacheKey);
        if (hit) return hit;
    }

    const { areas } = await getAllAreas({ includeInactive: true });
    let matchedZones = [];
    let matchType = null;

    if (hasCoords) {
        // Strict common polygon/circle validation when coordinates are provided.
        // Do NOT fall back to PIN code or locality text if GPS/selected pin is outside every marked zone!
        for (const z of areas) {
            if (pointMatchesZone(lat, lng, z)) {
                const dist = haversineDistanceMeters(lat, lng, Number(z.latitude), Number(z.longitude));
                const pinExact = pin ? matchPincode(pin, z.pincode) : false;
                matchedZones.push({ zone: z, matchType: z.boundary_type === "circle" ? "circle" : "polygon", dist, pinExact });
            }
        }
        // Deterministically prefer: active zone > exact PIN match > closest polygon center
        matchedZones.sort((a, b) => {
            const aAct = a.zone.service_status === "active" ? 0 : 1;
            const bAct = b.zone.service_status === "active" ? 0 : 1;
            if (aAct !== bAct) return aAct - bAct;
            if (a.pinExact !== b.pinExact) return a.pinExact ? -1 : 1;
            return a.dist - b.dist;
        });
        if (matchedZones.length > 0) {
            matchType = matchedZones[0].matchType;
        }
    } else {
        // No coordinates supplied: lookup by PIN/locality explicitly flagged as pin_verified_only
        if (pin) {
            for (const z of areas) {
                if (matchPincode(pin, z.pincode)) matchedZones.push({ zone: z, matchType: "pincode" });
            }
        }
        if (!matchedZones.length && cleanInputName) {
            const rawIn = inputName.toLowerCase().trim();
            for (const z of areas) {
                const rawArea = String(z.area_name || "").toLowerCase().trim();
                if (rawArea === rawIn || normalizeLocality(rawArea) === cleanInputName) {
                    matchedZones.push({ zone: z, matchType: "locality_exact" });
                }
            }
        }
        if (!matchedZones.length && cleanAddress) {
            for (const z of areas) {
                if (z.pincode && matchPincode(cleanAddress, z.pincode)) {
                    matchedZones.push({ zone: z, matchType: "address_pincode" });
                }
            }
        }
        if (matchedZones.length > 0) matchType = matchedZones[0].matchType;
    }

    // ONE common company-wide geographical coverage zone evaluated identically for both services
    const activeCommonZone = matchedZones.find(m => m.zone.service_status === "active")?.zone || null;
    const suspendedCommonZone = !activeCommonZone ? matchedZones.find(m => m.zone.service_status === "suspended")?.zone || null : null;
    const inactiveCommonZone = !activeCommonZone && !suspendedCommonZone ? (matchedZones[0]?.zone || null) : null;
    const geographicallyCovered = Boolean(activeCommonZone);

    const buildServiceState = (svc) => {
        const isMeat = svc === MEAT_SERVICE;
        if (activeCommonZone) {
            const svcOpEnabled = isMeat ? activeCommonZone.kc_enabled : activeCommonZone.thulirva_enabled;
            const hasExplicitSuspension = !svcOpEnabled && Boolean(String(activeCommonZone.suspension_reason || "").trim());
            let itemBlocked = hasExplicitSuspension;
            let itemBlockReason = hasExplicitSuspension ? activeCommonZone.suspension_reason : "";
            if (!itemBlocked && product_id !== undefined && product_id !== null && activeCommonZone.unavailable_product_ids.includes(Number(product_id))) {
                itemBlocked = true;
                itemBlockReason = "This product is currently unavailable in your delivery zone.";
            }
            if (!itemBlocked && category && activeCommonZone.available_categories.length > 0) {
                const normCat = String(category).toLowerCase().trim();
                const allowed = activeCommonZone.available_categories.some(c => String(c).toLowerCase().trim() === normCat);
                if (!allowed) {
                    itemBlocked = true;
                    itemBlockReason = `Category '${category}' is not enabled in ${activeCommonZone.area_name}.`;
                }
            }
            const preorderOk = isMeat ? Boolean(activeCommonZone.kc_preorder_enabled) : false;
            return {
                available: !itemBlocked,
                geographically_covered: true,
                suspended: hasExplicitSuspension,
                zone_id: activeCommonZone.id,
                zone_name: activeCommonZone.area_name,
                city: activeCommonZone.city,
                pincode: activeCommonZone.pincode,
                delivery_charge: isMeat ? activeCommonZone.kc_delivery_charge : activeCommonZone.thulirva_delivery_charge,
                min_order: isMeat ? activeCommonZone.kc_min_order : activeCommonZone.thulirva_min_order,
                eta: isMeat ? activeCommonZone.kc_eta : activeCommonZone.thulirva_eta,
                slots: activeCommonZone.delivery_slots,
                preorder_enabled: preorderOk,
                assigned_hub: activeCommonZone.assigned_hub,
                reason: itemBlocked ? itemBlockReason : "Available for delivery"
            };
        }
        if (suspendedCommonZone) {
            return {
                available: false,
                geographically_covered: false,
                suspended: true,
                zone_id: suspendedCommonZone.id,
                zone_name: suspendedCommonZone.area_name,
                reason: suspendedCommonZone.suspension_reason || `Delivery temporarily suspended in ${suspendedCommonZone.area_name}.`
            };
        }
        return {
            available: false,
            geographically_covered: false,
            suspended: false,
            zone_id: inactiveCommonZone ? inactiveCommonZone.id : null,
            zone_name: inactiveCommonZone ? inactiveCommonZone.area_name : null,
            reason: inactiveCommonZone
                ? `Coming soon to ${inactiveCommonZone.area_name}.`
                : `Not available in this location yet.`
        };
    };

    const thulirvaState = buildServiceState(DAILY_SERVICE);
    const kcState = buildServiceState(MEAT_SERVICE);

    let availabilityMode = "none";
    if (thulirvaState.available && kcState.available) availabilityMode = "both";
    else if (thulirvaState.available) availabilityMode = "thulirva_only";
    else if (kcState.available) availabilityMode = "kc_only";

    const targetState = requestedSvc
        ? (requestedSvc === MEAT_SERVICE ? kcState : thulirvaState)
        : null;
    const isServiceable = targetState ? targetState.available : (availabilityMode !== "none");

    const primaryZone = matchedZones.find(m => m.zone.service_status === "active")?.zone
        || matchedZones[0]?.zone
        || null;

    let message = "Delivery not available in this location yet.";
    if (requestedSvc) {
        message = targetState.available
            ? `Available for ${requestedSvc === MEAT_SERVICE ? "Kari & Catch" : "Thulirva"} delivery in ${targetState.zone_name}.`
            : targetState.reason;
    } else if (availabilityMode === "both") {
        message = "Both Thulirva & Kari & Catch deliver to your location!";
    } else if (availabilityMode === "thulirva_only") {
        message = "Thulirva (Dairy & Agro) is available here. Kari & Catch is not yet available in this zone.";
    } else if (availabilityMode === "kc_only") {
        message = "Kari & Catch (Meat & Seafood) is available here. Thulirva Daily Essentials is not yet available in this zone.";
    } else if (thulirvaState.suspended || kcState.suspended) {
        message = thulirvaState.suspended ? thulirvaState.reason : kcState.reason;
    } else if (primaryZone) {
        message = `Coming soon to ${primaryZone.area_name}.`;
    }

    const response = {
        success: true,
        serviceable: isServiceable,
        geographically_covered: geographicallyCovered,
        availability_mode: availabilityMode,
        matchType,
        pin_verified_only: !hasCoords,
        cached: false,
        message,
        services: {
            [DAILY_SERVICE]: thulirvaState,
            [MEAT_SERVICE]: kcState
        },
        area: primaryZone ? {
            id: primaryZone.id,
            name: primaryZone.area_name,
            area_name: primaryZone.area_name,
            city: primaryZone.city,
            state: primaryZone.state,
            pincode: primaryZone.pincode,
            deliveryCharge: (requestedSvc === MEAT_SERVICE ? kcState.delivery_charge : thulirvaState.delivery_charge) ?? primaryZone.delivery_charge ?? 0,
            minimumOrderAmount: (requestedSvc === MEAT_SERVICE ? kcState.min_order : thulirvaState.min_order) ?? primaryZone.minimum_order_amount ?? 0,
            estimatedDeliveryTime: (requestedSvc === MEAT_SERVICE ? kcState.eta : thulirvaState.eta) ?? primaryZone.estimated_delivery_time,
            latitude: primaryZone.latitude,
            longitude: primaryZone.longitude,
            status: primaryZone.service_status,
            thulirva_enabled: primaryZone.thulirva_enabled,
            kc_enabled: primaryZone.kc_enabled,
            zone_color: primaryZone.zone_color
        } : null
    };

    if (cacheKey) setCachedCheck(cacheKey, response);
    return response;
}

/**
 * Create a new serviceable area (supports independent Thulirva & Kari & Catch config)
 */
async function createArea(data) {
    const {
        area_name,
        city = "Chennai",
        state = "Tamil Nadu",
        pincode,
        boundary_type = "polygon",
        boundary_coordinates,
        latitude,
        longitude,
        radius_meters = 5000,
        is_serviceable = true,
        is_active = true,
        service_status,
        suspension_reason = "",
        thulirva_enabled = true,
        kc_enabled = true,
        delivery_charge = 0,
        minimum_order_amount = 0,
        estimated_delivery_time = "30-45 minutes",
        thulirva_delivery_charge,
        kc_delivery_charge,
        thulirva_min_order,
        kc_min_order,
        thulirva_eta,
        kc_eta,
        delivery_slots,
        available_categories,
        unavailable_product_ids,
        kc_preorder_enabled = true,
        assigned_hub = "Padur Central Hub"
    } = data;

    if (!area_name || !pincode) {
        throw new Error("Area name and PIN code are required");
    }

    const lat = Number(latitude || 13.0827);
    const lng = Number(longitude || 80.2707);
    const bType = boundary_type === "circle" ? "circle" : "polygon";
    const coords = boundary_coordinates && Array.isArray(boundary_coordinates) && boundary_coordinates.length >= 3
        ? boundary_coordinates
        : generatePolygonForCenter(lat, lng);

    const status = ["active", "inactive", "suspended"].includes(String(service_status || "").toLowerCase())
        ? String(service_status).toLowerCase()
        : (is_active && is_serviceable ? "active" : "inactive");
    const activeBool = status === "active";
    const thCharge = thulirva_delivery_charge !== undefined ? Number(thulirva_delivery_charge) : Number(delivery_charge);
    const kCharge = kc_delivery_charge !== undefined ? Number(kc_delivery_charge) : Number(delivery_charge || 40);
    const thMin = thulirva_min_order !== undefined ? Number(thulirva_min_order) : Number(minimum_order_amount);
    const kMin = kc_min_order !== undefined ? Number(kc_min_order) : Number(minimum_order_amount || 299);
    const thEta = thulirva_eta || estimated_delivery_time;
    const kEta = kc_eta || "Pre-order slot delivery";
    const slotsArr = parseJsonArray(delivery_slots, ["6:00 AM - 8:00 AM", "8:00 AM - 10:00 AM", "5:00 PM - 7:00 PM"]);
    const catsArr = parseJsonArray(available_categories, []);
    const blockedProds = parseJsonArray(unavailable_product_ids, []).map(Number).filter(n => !isNaN(n));

    invalidateServiceabilityCache();

    try {
        const result = await pool.query(`
            INSERT INTO serviceable_areas (
                area_name, city, state, pincode, boundary_type, boundary_coordinates,
                latitude, longitude, radius_meters, is_serviceable, is_active,
                delivery_charge, minimum_order_amount, estimated_delivery_time,
                thulirva_enabled, kc_enabled, service_status, suspension_reason,
                thulirva_delivery_charge, kc_delivery_charge, thulirva_min_order, kc_min_order,
                thulirva_eta, kc_eta, delivery_slots, available_categories,
                unavailable_product_ids, kc_preorder_enabled, assigned_hub
            ) VALUES (
                $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,
                $15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29
            ) RETURNING *
        `, [
            area_name, city, state, pincode, bType, JSON.stringify(coords),
            lat, lng, Number(radius_meters) || 5000, activeBool, activeBool,
            Number(delivery_charge), Number(minimum_order_amount), estimated_delivery_time,
            Boolean(thulirva_enabled), Boolean(kc_enabled), status, suspension_reason || "",
            thCharge, kCharge, thMin, kMin, thEta, kEta,
            JSON.stringify(slotsArr), JSON.stringify(catsArr),
            JSON.stringify(blockedProds), Boolean(kc_preorder_enabled), assigned_hub
        ]);

        if (result.rows.length) {
            const newArea = normalizeZoneRecord(result.rows[0]);
            MEMORY_AREAS.push(newArea);
            saveAreasToDisk(MEMORY_AREAS);
            return newArea;
        }
    } catch (err) {
        console.warn("[SERVICEABILITY DB INSERT WARN]:", err.message);
    }

    const newId = MEMORY_AREAS.length ? Math.max(...MEMORY_AREAS.map(a => Number(a.id) || 0)) + 1 : 1;
    const newArea = normalizeZoneRecord({
        id: newId,
        area_name, city, state, pincode,
        boundary_type: bType,
        boundary_coordinates: coords,
        latitude: lat, longitude: lng,
        radius_meters: Number(radius_meters) || 5000,
        is_serviceable: activeBool, is_active: activeBool,
        service_status: status,
        suspension_reason: suspension_reason || "",
        thulirva_enabled: Boolean(thulirva_enabled),
        kc_enabled: Boolean(kc_enabled),
        delivery_charge: Number(delivery_charge),
        minimum_order_amount: Number(minimum_order_amount),
        estimated_delivery_time,
        thulirva_delivery_charge: thCharge,
        kc_delivery_charge: kCharge,
        thulirva_min_order: thMin,
        kc_min_order: kMin,
        thulirva_eta: thEta,
        kc_eta: kEta,
        delivery_slots: slotsArr,
        available_categories: catsArr,
        unavailable_product_ids: blockedProds,
        kc_preorder_enabled: Boolean(kc_preorder_enabled),
        assigned_hub,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
    });
    MEMORY_AREAS.push(newArea);
    saveAreasToDisk(MEMORY_AREAS);
    return newArea;
}

/**
 * Update existing area
 */
async function updateArea(id, data) {
    const numericId = parseInt(id, 10);
    const existing = MEMORY_AREAS.find(a => Number(a.id) === numericId);

    const lat = data.latitude !== undefined ? Number(data.latitude) : (existing ? Number(existing.latitude) : 13.0827);
    const lng = data.longitude !== undefined ? Number(data.longitude) : (existing ? Number(existing.longitude) : 80.2707);
    const coords = data.boundary_coordinates && Array.isArray(data.boundary_coordinates) && data.boundary_coordinates.length >= 3
        ? data.boundary_coordinates
        : (existing ? existing.boundary_coordinates : generatePolygonForCenter(lat, lng));

    const status = data.service_status !== undefined
        ? (["active", "inactive", "suspended"].includes(String(data.service_status).toLowerCase()) ? String(data.service_status).toLowerCase() : null)
        : (data.is_active !== undefined ? (data.is_active ? "active" : "inactive") : null);
    const activeBool = status !== null ? status === "active" : (data.is_active !== undefined ? Boolean(data.is_active) : null);

    invalidateServiceabilityCache();

    try {
        await pool.query(`
            UPDATE serviceable_areas
            SET area_name = COALESCE($1, area_name),
                city = COALESCE($2, city),
                state = COALESCE($3, state),
                pincode = COALESCE($4, pincode),
                boundary_type = COALESCE($5, boundary_type),
                boundary_coordinates = COALESCE($6, boundary_coordinates),
                latitude = COALESCE($7, latitude),
                longitude = COALESCE($8, longitude),
                radius_meters = COALESCE($9, radius_meters),
                is_serviceable = COALESCE($10, is_serviceable),
                is_active = COALESCE($11, is_active),
                delivery_charge = COALESCE($12, delivery_charge),
                minimum_order_amount = COALESCE($13, minimum_order_amount),
                estimated_delivery_time = COALESCE($14, estimated_delivery_time),
                thulirva_enabled = COALESCE($15, thulirva_enabled),
                kc_enabled = COALESCE($16, kc_enabled),
                service_status = COALESCE($17, service_status),
                suspension_reason = COALESCE($18, suspension_reason),
                thulirva_delivery_charge = COALESCE($19, thulirva_delivery_charge),
                kc_delivery_charge = COALESCE($20, kc_delivery_charge),
                thulirva_min_order = COALESCE($21, thulirva_min_order),
                kc_min_order = COALESCE($22, kc_min_order),
                thulirva_eta = COALESCE($23, thulirva_eta),
                kc_eta = COALESCE($24, kc_eta),
                delivery_slots = COALESCE($25, delivery_slots),
                available_categories = COALESCE($26, available_categories),
                unavailable_product_ids = COALESCE($27, unavailable_product_ids),
                kc_preorder_enabled = COALESCE($28, kc_preorder_enabled),
                assigned_hub = COALESCE($29, assigned_hub),
                updated_at = CURRENT_TIMESTAMP
            WHERE id = $30
        `, [
            data.area_name,
            data.city,
            data.state,
            data.pincode,
            data.boundary_type,
            coords ? JSON.stringify(coords) : null,
            data.latitude !== undefined ? Number(data.latitude) : null,
            data.longitude !== undefined ? Number(data.longitude) : null,
            data.radius_meters !== undefined ? Number(data.radius_meters) : null,
            activeBool,
            activeBool,
            data.delivery_charge !== undefined ? Number(data.delivery_charge) : null,
            data.minimum_order_amount !== undefined ? Number(data.minimum_order_amount) : null,
            data.estimated_delivery_time,
            data.thulirva_enabled !== undefined ? Boolean(data.thulirva_enabled) : null,
            data.kc_enabled !== undefined ? Boolean(data.kc_enabled) : null,
            status,
            data.suspension_reason !== undefined ? data.suspension_reason : null,
            data.thulirva_delivery_charge !== undefined ? Number(data.thulirva_delivery_charge) : null,
            data.kc_delivery_charge !== undefined ? Number(data.kc_delivery_charge) : null,
            data.thulirva_min_order !== undefined ? Number(data.thulirva_min_order) : null,
            data.kc_min_order !== undefined ? Number(data.kc_min_order) : null,
            data.thulirva_eta,
            data.kc_eta,
            data.delivery_slots !== undefined ? JSON.stringify(parseJsonArray(data.delivery_slots)) : null,
            data.available_categories !== undefined ? JSON.stringify(parseJsonArray(data.available_categories)) : null,
            data.unavailable_product_ids !== undefined ? JSON.stringify(parseJsonArray(data.unavailable_product_ids).map(Number).filter(n => !isNaN(n))) : null,
            data.kc_preorder_enabled !== undefined ? Boolean(data.kc_preorder_enabled) : null,
            data.assigned_hub,
            numericId
        ]);
    } catch (_) {}

    if (existing) {
        const merged = normalizeZoneRecord({
            ...existing,
            ...data,
            id: numericId,
            boundary_coordinates: coords,
            latitude: lat,
            longitude: lng,
            service_status: status || existing.service_status,
            is_active: activeBool !== null ? activeBool : existing.is_active,
            is_serviceable: activeBool !== null ? activeBool : existing.is_serviceable,
            updated_at: new Date().toISOString()
        });
        Object.assign(existing, merged);
        saveAreasToDisk(MEMORY_AREAS);
        return existing;
    }
    return null;
}

/**
 * Toggle active/inactive status
 */
async function toggleAreaStatus(id, isActive) {
    const numericId = parseInt(id, 10);
    const current = MEMORY_AREAS.find(a => Number(a.id) === numericId);
    const activeBool = isActive !== undefined ? Boolean(isActive) : !(current ? current.is_active : true);
    const status = activeBool ? "active" : "inactive";
    invalidateServiceabilityCache();

    try {
        await pool.query(`
            UPDATE serviceable_areas
            SET is_active = $1, is_serviceable = $1, service_status = $2, updated_at = CURRENT_TIMESTAMP
            WHERE id = $3
        `, [activeBool, status, numericId]);
    } catch (_) {}

    if (current) {
        current.is_active = activeBool;
        current.is_serviceable = activeBool;
        current.service_status = status;
        current.updated_at = new Date().toISOString();
        saveAreasToDisk(MEMORY_AREAS);
        return normalizeZoneRecord(current);
    }
    return null;
}

/**
 * Soft delete area (deactivate to preserve historical records)
 */
async function deleteArea(id) {
    const numericId = parseInt(id, 10);
    invalidateServiceabilityCache();
    try {
        await pool.query(`
            UPDATE serviceable_areas
            SET is_active = false, is_serviceable = false, service_status = 'inactive', updated_at = CURRENT_TIMESTAMP
            WHERE id = $1
        `, [numericId]);
    } catch (_) {}

    const idx = MEMORY_AREAS.findIndex(a => Number(a.id) === numericId);
    if (idx !== -1) {
        MEMORY_AREAS[idx].is_active = false;
        MEMORY_AREAS[idx].is_serviceable = false;
        MEMORY_AREAS[idx].service_status = "inactive";
        saveAreasToDisk(MEMORY_AREAS);
        return true;
    }
    return false;
}

/**
 * Get customer & order insights for a delivery zone (Thulirva vs KC breakdown)
 */
async function getZoneInsights(zoneId) {
    const id = parseInt(zoneId, 10);
    const { areas } = await getAllAreas({ includeInactive: true });
    const zone = areas.find(a => Number(a.id) === id);
    if (!zone) return null;

    let orders = [];
    let partners = [];
    try {
        const oRes = await pool.query(
            "SELECT id, order_number, customer_name, customer_phone, service_type, total, order_status, latitude, longitude, pincode, address, created_at FROM orders WHERE serviceable_area_id = $1 OR pincode = ANY(string_to_array(regexp_replace($2, '\\s+', '', 'g'), ',')) ORDER BY created_at DESC LIMIT 200",
            [id, zone.pincode || ""]
        );
        orders = oRes.rows || [];
    } catch (_) {
        try {
            const ordFile = path.join(DATA_DIR, "orders.json");
            if (fs.existsSync(ordFile)) {
                const raw = JSON.parse(fs.readFileSync(ordFile, "utf-8"));
                orders = (Array.isArray(raw) ? raw : []).filter(o =>
                    Number(o.serviceable_area_id) === id ||
                    (o.latitude && o.longitude && pointMatchesZone(Number(o.latitude), Number(o.longitude), zone)) ||
                    matchPincode(o.pincode, zone.pincode)
                );
            }
        } catch (_) {}
    }

    try {
        const pRes = await pool.query("SELECT id, name, phone, assigned_area, pincode, status, is_online, assigned_zone_ids, service_types FROM delivery_partners");
        partners = (pRes.rows || []).filter(p => {
            const zIds = parseJsonArray(p.assigned_zone_ids, []).map(Number);
            if (zIds.includes(id)) return true;
            if (p.pincode && matchPincode(p.pincode, zone.pincode)) return true;
            const areaTxt = String(p.assigned_area || "").toLowerCase();
            return areaTxt && areaTxt.includes(String(zone.area_name || "").toLowerCase());
        });
    } catch (_) {
        try {
            const pf = path.join(DATA_DIR, "delivery_partners.json");
            if (fs.existsSync(pf)) {
                const raw = JSON.parse(fs.readFileSync(pf, "utf-8"));
                partners = (Array.isArray(raw) ? raw : []).filter(p =>
                    (p.pincode && matchPincode(p.pincode, zone.pincode)) ||
                    String(p.assigned_area || "").toLowerCase().includes(String(zone.area_name || "").toLowerCase())
                );
            }
        } catch (_) {}
    }

    const thulirvaOrders = orders.filter(o => String(o.service_type || "daily_essentials").toLowerCase() !== "meat_seafood");
    const kcOrders = orders.filter(o => String(o.service_type || "").toLowerCase() === "meat_seafood");
    const uniqueCustomers = new Set(orders.map(o => o.customer_phone || o.customer_name).filter(Boolean)).size;

    return {
        zone: { id: zone.id, area_name: zone.area_name, city: zone.city, pincode: zone.pincode, service_status: zone.service_status },
        metrics: {
            total_orders: orders.length,
            thulirva_orders: thulirvaOrders.length,
            kc_orders: kcOrders.length,
            unique_customers: uniqueCustomers,
            assigned_partners: partners.length
        },
        orders: orders.slice(0, 50),
        partners
    };
}

module.exports = {
    getAllAreas,
    checkServiceability,
    createArea,
    updateArea,
    toggleAreaStatus,
    deleteArea,
    getZoneInsights,
    invalidateServiceabilityCache,
    normalizeZoneRecord,
    pointInPolygon,
    pointMatchesZone,
    haversineDistanceMeters
};

