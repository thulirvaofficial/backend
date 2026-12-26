const { pool } = require("../config/database");
const { normalizeServiceType } = require("../utils/serviceIsolation");

function getIO() {
    try {
        const socketService = require("./socketService");
        if (socketService && typeof socketService.getIO === "function") {
            return socketService.getIO();
        }
    } catch (_) {}
    return null;
}

/**
 * Increment monotonic catalog version in PostgreSQL and broadcast real-time sync event.
 */
async function bumpCatalogVersion(serviceType, entity = "product", action = "updated", entityId = null, extra = {}) {
    const svc = normalizeServiceType(serviceType, "daily_essentials", false);
    const isCat = entity === "category";
    let version = Date.now();
    try {
        const col = isCat ? "categories_version" : "products_version";
        const res = await pool.query(
            `INSERT INTO catalog_sync_versions (service_type, catalog_version, products_version, categories_version, last_entity, last_entity_id, last_action, updated_at)
             VALUES ($1, 2, $2, $3, $4, $5, $6, CURRENT_TIMESTAMP)
             ON CONFLICT (service_type) DO UPDATE SET
               catalog_version = catalog_sync_versions.catalog_version + 1,
               ${col} = catalog_sync_versions.${col} + 1,
               last_entity = EXCLUDED.last_entity,
               last_entity_id = EXCLUDED.last_entity_id,
               last_action = EXCLUDED.last_action,
               updated_at = CURRENT_TIMESTAMP
             RETURNING catalog_version, products_version, categories_version, updated_at`,
            [svc, isCat ? 1 : 2, isCat ? 2 : 1, entity, entityId ? String(entityId) : null, action]
        );
        if (res.rows && res.rows[0]) {
            version = Number(res.rows[0].catalog_version);
        }
    } catch (_) {}

    const io = getIO();
    if (io) {
        const payload = {
            service_type: svc,
            entity,
            action,
            entity_id: entityId ? String(entityId) : null,
            catalog_version: version,
            timestamp: new Date().toISOString(),
            ...extra
        };
        io.emit("catalog:updated", payload);
        if (entity === "product" || entity === "variant") {
            io.emit("product:updated", payload);
        } else if (entity === "category") {
            io.emit("category:updated", payload);
        } else if (entity === "inventory") {
            io.emit("inventory:updated", payload);
        }
    }
    return version;
}

async function getCatalogVersions(serviceType) {
    const reqSvc = serviceType ? normalizeServiceType(serviceType, null, true) : "all";
    const rowsMap = {
        daily_essentials: { service_type: "daily_essentials", catalog_version: 1, products_version: 1, categories_version: 1, updated_at: null },
        meat_seafood: { service_type: "meat_seafood", catalog_version: 1, products_version: 1, categories_version: 1, updated_at: null }
    };
    try {
        const q = reqSvc === "all"
            ? await pool.query("SELECT * FROM catalog_sync_versions")
            : await pool.query("SELECT * FROM catalog_sync_versions WHERE service_type = $1", [reqSvc]);
        for (const r of q.rows || []) {
            rowsMap[r.service_type] = {
                service_type: r.service_type,
                catalog_version: Number(r.catalog_version || 1),
                products_version: Number(r.products_version || 1),
                categories_version: Number(r.categories_version || 1),
                last_entity: r.last_entity,
                last_action: r.last_action,
                updated_at: r.updated_at
            };
        }
    } catch (_) {}
    if (reqSvc !== "all") return rowsMap[reqSvc];
    return rowsMap;
}

/**
 * Append immutable inventory movement record inside an optional transaction client.
 */
async function logInventoryMovement(entry, client = null) {
    const runner = client || pool;
    try {
        await runner.query(
            `INSERT INTO inventory_movements
             (product_id, variant_id, service_type, change_qty, balance_before, balance_after, reason, notes, reference_type, reference_id, actor_id, actor_name)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
            [
                entry.product_id || null,
                entry.variant_id || null,
                normalizeServiceType(entry.service_type, "daily_essentials", false),
                Number(entry.change_qty || 0),
                entry.balance_before !== undefined && entry.balance_before !== null ? Number(entry.balance_before) : null,
                entry.balance_after !== undefined && entry.balance_after !== null ? Number(entry.balance_after) : null,
                String(entry.reason || "adjustment").slice(0, 80),
                entry.notes ? String(entry.notes).slice(0, 500) : null,
                entry.reference_type ? String(entry.reference_type).slice(0, 60) : null,
                entry.reference_id ? String(entry.reference_id).slice(0, 100) : null,
                entry.actor_id ? String(entry.actor_id).slice(0, 100) : null,
                entry.actor_name ? String(entry.actor_name).slice(0, 150) : "System"
            ]
        );
    } catch (e) {
        console.warn("[InventoryMovement] Log warn:", e.message);
    }
}

module.exports = {
    bumpCatalogVersion,
    getCatalogVersions,
    logInventoryMovement
};

