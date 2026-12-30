const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { pool, isDbOnline } = require("../config/database");
const { sendNotification } = require("./notificationService");
const { getIO } = require("./socketService");
const rewardsService = require("./rewardsService");

const VALID_APP_KEYS = ["thulirva", "kc", "delivery", "admin"];
const APP_PACKAGE_NAMES = {
    thulirva: "com.thulirva.thulirva_app",
    kc: "com.thulirva.thulirva_app",
    delivery: "com.thulirva.thulirva_delivery_app",
    admin: "com.thulirva.thulirva_admin"
};

function normalizeAppKey(raw, fallback = "thulirva") {
    const k = String(raw || "").toLowerCase().trim();
    if (["kc", "kari_catch", "kari_and_catch", "meat_seafood"].includes(k)) return "kc";
    if (["delivery", "driver", "partner", "delivery_partner"].includes(k)) return "delivery";
    if (["admin", "thulirva_admin"].includes(k)) return "admin";
    if (["thulirva", "customer", "daily_essentials"].includes(k)) return "thulirva";
    return VALID_APP_KEYS.includes(fallback) ? fallback : "thulirva";
}

function resolveAppBaseDir() {
    const vpsBase = process.env.APP_RELEASES_DIR ? path.resolve(process.env.APP_RELEASES_DIR) : null;
    if (vpsBase && fs.existsSync(vpsBase)) {
        return vpsBase;
    }
    const defaultVps = "/var/www/app-releases";
    if (process.platform !== "win32" && fs.existsSync(defaultVps)) {
        return defaultVps;
    }
    const localBase = path.resolve(__dirname, "..", "public", "uploads", "apks");
    if (!fs.existsSync(localBase)) fs.mkdirSync(localBase, { recursive: true });
    return localBase;
}

function resolveAppStorageDir(appKey) {
    const safeKey = String(appKey || "").toLowerCase().trim() === ".tmp"
        ? ".tmp"
        : (String(appKey || "").toLowerCase().trim() === "backups" ? "backups" : normalizeAppKey(appKey));
    const base = resolveAppBaseDir();
    const sub = path.join(base, safeKey);
    if (!fs.existsSync(sub)) fs.mkdirSync(sub, { recursive: true });
    return sub;
}

function resolveBackupStorageDir() {
    return resolveAppStorageDir("backups");
}

function findExistingApkPath(release) {
    if (!release) return null;
    const rawName = release.apk_filename || (release.apk_path ? path.basename(String(release.apk_path).replace(/\\/g, "/")) : "");
    const filename = rawName ? path.basename(rawName) : "";
    if (!filename || filename.includes("..")) return null;

    const safeApp = normalizeAppKey(release.app_key || "thulirva");
    const legacyBase = path.resolve(__dirname, "..", "public", "uploads", "apks");
    const candidates = [];

    if (process.env.APP_RELEASES_DIR) {
        const envDir = path.resolve(process.env.APP_RELEASES_DIR);
        candidates.push(
            path.join(envDir, safeApp, filename),
            path.join(envDir, "backups", filename),
            path.join(envDir, filename)
        );
    }
    if (process.platform !== "win32") {
        candidates.push(
            path.join("/var/www/app-releases", safeApp, filename),
            path.join("/var/www/app-releases", "backups", filename)
        );
    }
    candidates.push(
        path.join(legacyBase, safeApp, filename),
        path.join(legacyBase, filename),
        path.join(legacyBase, "backups", filename)
    );

    for (const c of candidates) {
        if (fs.existsSync(c)) return c;
    }
    if (release.apk_path && fs.existsSync(release.apk_path)) {
        return release.apk_path;
    }
    return null;
}

/**
 * Validate APK binary integrity before accepting/publishing:
 * - Reject debug filenames
 * - Require ZIP magic header (PK\x03\x04)
 * - Verify AndroidManifest.xml marker exists
 * - Verify APK signing evidence (APK Sig Block 42 for v2/v3 OR META-INF/ for v1)
 */
function validateApkFile(filePath, originalFilename = "") {
    if (!filePath || !fs.existsSync(filePath)) {
        return { valid: false, reason: "APK file is missing on server disk." };
    }
    const base = path.basename(String(originalFilename || filePath)).toLowerCase();
    if (!base.endsWith(".apk")) {
        return { valid: false, reason: "Only .apk files are permitted." };
    }
    if (/(^|[-_.\s])debug([-_.\s]|$)/i.test(base)) {
        return { valid: false, reason: "Debug APK builds cannot be published to customers. Upload a signed release APK." };
    }
    const stat = fs.statSync(filePath);
    if (stat.size < 102400) {
        return { valid: false, reason: "File is too small to be a valid Android release APK (< 100 KB)." };
    }
    const fd = fs.openSync(filePath, "r");
    try {
        const magic = Buffer.alloc(4);
        fs.readSync(fd, magic, 0, 4, 0);
        if (!(magic[0] === 0x50 && magic[1] === 0x4b && magic[2] === 0x03 && magic[3] === 0x04)) {
            return { valid: false, reason: "Invalid APK structure (not a valid ZIP/APK archive)." };
        }
        // Scan central directory tail + sample head for AndroidManifest.xml & signing block
        const scanLen = Math.min(stat.size, 2 * 1024 * 1024);
        const tailBuf = Buffer.alloc(scanLen);
        fs.readSync(fd, tailBuf, 0, scanLen, Math.max(0, stat.size - scanLen));
        const hasManifest = tailBuf.includes(Buffer.from("AndroidManifest.xml"));
        const hasV2Sig = tailBuf.includes(Buffer.from("APK Sig Block 42"));
        const hasV1Sig = tailBuf.includes(Buffer.from("META-INF/")) && (tailBuf.includes(Buffer.from(".RSA")) || tailBuf.includes(Buffer.from(".DSA")) || tailBuf.includes(Buffer.from(".EC")) || tailBuf.includes(Buffer.from(".SF")));
        if (!hasManifest) {
            // Check first 512KB too for large APKs where AndroidManifest is stored early
            const headLen = Math.min(stat.size, 512 * 1024);
            const headBuf = Buffer.alloc(headLen);
            fs.readSync(fd, headBuf, 0, headLen, 0);
            if (!headBuf.includes(Buffer.from("AndroidManifest.xml"))) {
                return { valid: false, reason: "Archive does not contain AndroidManifest.xml." };
            }
        }
        return {
            valid: true,
            signatureVerified: Boolean(hasV2Sig || hasV1Sig),
            scheme: hasV2Sig ? "v2/v3" : (hasV1Sig ? "v1" : "unverified")
        };
    } finally {
        fs.closeSync(fd);
    }
}

async function auditRelease(action, adminUser, release, reason) {
    try {
        await rewardsService.recordAuditLog({
            adminId: adminUser || "admin",
            adminEmail: adminUser || "admin@thulirva.com",
            module: "app_releases",
            action,
            reason: reason || action,
            afterState: release ? {
                id: release.id,
                app_key: release.app_key || "thulirva",
                version: release.version,
                version_code: release.version_code,
                status: release.status,
                checksum_sha256: release.checksum_sha256
            } : null
        });
    } catch (_) {}
}

const JSON_STORE_PATH = path.resolve(__dirname, "..", "data", "app_releases.json");

// Ensure data directory and fallback store exist
function ensureJsonStore() {
    try {
        const dir = path.dirname(JSON_STORE_PATH);
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }
        if (!fs.existsSync(JSON_STORE_PATH)) {
            fs.writeFileSync(JSON_STORE_PATH, JSON.stringify([], null, 2), "utf8");
        }
    } catch (err) {
        console.error("[APP RELEASE SERVICE] Failed to initialize JSON store:", err.message);
    }
}

ensureJsonStore();

function readJsonReleases() {
    try {
        if (fs.existsSync(JSON_STORE_PATH)) {
            const raw = fs.readFileSync(JSON_STORE_PATH, "utf8");
            return JSON.parse(raw);
        }
    } catch (err) {
        console.error("[APP RELEASE SERVICE] Error reading JSON store:", err.message);
    }
    return [];
}

function writeJsonReleases(releases) {
    try {
        fs.writeFileSync(JSON_STORE_PATH, JSON.stringify(releases, null, 2), "utf8");
    } catch (err) {
        console.error("[APP RELEASE SERVICE] Error writing JSON store:", err.message);
    }
}

/**
 * Format bytes to readable string (e.g. 24.50 MB)
 */
function formatBytes(bytes, decimals = 2) {
    if (!+bytes || bytes <= 0) return "0 Bytes";
    const k = 1024;
    const dm = decimals < 0 ? 0 : decimals;
    const sizes = ["Bytes", "KB", "MB", "GB", "TB"];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return `${parseFloat((bytes / Math.pow(k, i)).toFixed(dm))} ${sizes[i]}`;
}

/**
 * Calculate SHA-256 checksum of a file
 */
function calculateSha256(filePath) {
    return new Promise((resolve, reject) => {
        const hash = crypto.createHash("sha256");
        const stream = fs.createReadStream(filePath);
        stream.on("data", (data) => hash.update(data));
        stream.on("end", () => resolve(hash.digest("hex")));
        stream.on("error", (err) => reject(err));
    });
}

/**
 * Semantic version comparator:
 * Returns -1 if v1 < v2, 0 if v1 == v2, 1 if v1 > v2
 */
function compareSemver(v1, v2) {
    if (!v1) return -1;
    if (!v2) return 1;
    const clean1 = (v1 + "").replace(/^v/i, "").trim();
    const clean2 = (v2 + "").replace(/^v/i, "").trim();

    const parts1 = clean1.split(".").map((n) => parseInt(n, 10) || 0);
    const parts2 = clean2.split(".").map((n) => parseInt(n, 10) || 0);

    const len = Math.max(parts1.length, parts2.length);
    for (let i = 0; i < len; i++) {
        const p1 = parts1[i] || 0;
        const p2 = parts2[i] || 0;
        if (p1 > p2) return 1;
        if (p1 < p2) return -1;
    }
    return 0;
}

/**
 * Get latest published release
 */
async function getLatestPublishedRelease(appKey = "thulirva") {
    const safeApp = normalizeAppKey(appKey);
    if (isDbOnline()) {
        try {
            const res = await pool.query(
                `SELECT * FROM app_releases 
                 WHERE status = 'published' AND COALESCE(NULLIF(app_key, ''), 'thulirva') = $1
                 ORDER BY version_code DESC, id DESC 
                 LIMIT 1`,
                [safeApp]
            );
            if (res.rows.length > 0) {
                return res.rows[0];
            }
        } catch (err) {
            console.error("[APP RELEASE SERVICE] DB error in getLatestPublishedRelease:", err.message);
        }
    }

    // Fallback to JSON
    const releases = readJsonReleases();
    const published = releases.filter((r) => r.status === "published" && normalizeAppKey(r.app_key) === safeApp);
    if (published.length === 0) return null;
    published.sort((a, b) => (Number(b.version_code) || 0) - (Number(a.version_code) || 0));
    return published[0];
}

/**
 * Check if update is available for given client version and code
 */
async function checkUpdate({ clientVersion, clientVersionCode, appKey = "thulirva" }) {
    const safeApp = normalizeAppKey(appKey);
    const latest = await getLatestPublishedRelease(safeApp);
    if (!latest) {
        return {
            appKey: safeApp,
            updateAvailable: false,
            message: "No published app release available"
        };
    }

    const cCode = parseInt(clientVersionCode, 10) || 0;
    const lCode = parseInt(latest.version_code, 10) || 0;

    let updateAvailable = false;
    if (cCode > 0 && lCode > 0) {
        updateAvailable = cCode < lCode;
    } else {
        updateAvailable = compareSemver(clientVersion, latest.version) < 0;
    }

    // Check if mandatory
    let isMandatory = !!latest.is_mandatory;
    if (!isMandatory && latest.min_supported_version && clientVersion) {
        if (compareSemver(clientVersion, latest.min_supported_version) < 0) {
            isMandatory = true;
        }
    }

    return {
        appKey: safeApp,
        packageName: latest.package_name || APP_PACKAGE_NAMES[safeApp],
        updateAvailable,
        isMandatory,
        currentVersion: clientVersion || "unknown",
        currentVersionCode: cCode,
        latestVersion: latest.version,
        latestVersionCode: latest.version_code,
        releaseTitle: latest.release_title,
        releaseNotes: latest.release_notes || "",
        releaseDate: latest.release_date || latest.published_at,
        downloadUrl: `/api/app/releases/download?app=${encodeURIComponent(safeApp)}`,
        fileSize: latest.file_size_formatted,
        fileSizeBytes: Number(latest.file_size_bytes) || 0,
        checksumSha256: latest.checksum_sha256,
        signatureVerified: latest.signature_verified === true,
        minSupportedVersion: latest.min_supported_version || "1.0.0"
    };
}

/**
 * Get all releases (admin list)
 */
async function getAllReleases({ page = 1, limit = 50, status = null, search = "", appKey = null } = {}) {
    const offset = (Math.max(1, parseInt(page, 10)) - 1) * parseInt(limit, 10);
    const parsedLimit = parseInt(limit, 10);
    const filterApp = appKey && appKey !== "all" ? normalizeAppKey(appKey) : null;

    if (isDbOnline()) {
        try {
            let whereClauses = [];
            let params = [];

            if (filterApp) {
                params.push(filterApp);
                whereClauses.push(`COALESCE(NULLIF(app_key, ''), 'thulirva') = $${params.length}`);
            }

            if (status && status !== "all") {
                params.push(status);
                whereClauses.push(`status = $${params.length}`);
            }

            if (search && search.trim()) {
                params.push(`%${search.trim()}%`);
                whereClauses.push(`(version ILIKE $${params.length} OR release_title ILIKE $${params.length} OR release_notes ILIKE $${params.length})`);
            }

            const whereStr = whereClauses.length > 0 ? `WHERE ${whereClauses.join(" AND ")}` : "";

            const countRes = await pool.query(`SELECT COUNT(*) FROM app_releases ${whereStr}`, params);
            const total = parseInt(countRes.rows[0].count, 10);

            params.push(parsedLimit);
            const limitParam = `$${params.length}`;
            params.push(offset);
            const offsetParam = `$${params.length}`;

            const listRes = await pool.query(
                `SELECT * FROM app_releases 
                 ${whereStr} 
                 ORDER BY created_at DESC 
                 LIMIT ${limitParam} OFFSET ${offsetParam}`,
                params
            );

            return {
                releases: listRes.rows,
                total,
                page: parseInt(page, 10),
                limit: parsedLimit,
                totalPages: Math.ceil(total / parsedLimit) || 1
            };
        } catch (err) {
            console.error("[APP RELEASE SERVICE] DB error in getAllReleases:", err.message);
        }
    }

    // JSON fallback
    let list = readJsonReleases();
    if (status && status !== "all") {
        list = list.filter((r) => r.status === status);
    }
    if (search && search.trim()) {
        const q = search.trim().toLowerCase();
        list = list.filter((r) => 
            (r.version && r.version.toLowerCase().includes(q)) ||
            (r.release_title && r.release_title.toLowerCase().includes(q))
        );
    }
    list.sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));
    const total = list.length;
    const sliced = list.slice(offset, offset + parsedLimit);
    return {
        releases: sliced,
        total,
        page: parseInt(page, 10),
        limit: parsedLimit,
        totalPages: Math.ceil(total / parsedLimit) || 1
    };
}

/**
 * Get single release by ID or release_id
 */
async function getReleaseById(id) {
    if (isDbOnline()) {
        try {
            const res = await pool.query(
                `SELECT * FROM app_releases WHERE id::text = $1 OR release_id = $1 LIMIT 1`,
                [String(id)]
            );
            if (res.rows.length > 0) return res.rows[0];
        } catch (err) {
            console.error("[APP RELEASE SERVICE] DB error in getReleaseById:", err.message);
        }
    }

    const list = readJsonReleases();
    return list.find((r) => String(r.id) === String(id) || r.release_id === String(id)) || null;
}

/**
 * Create a new release
 */
async function createRelease({
    appKey = "thulirva",
    version,
    versionCode,
    releaseTitle,
    releaseNotes,
    minSupportedVersion = "1.0.0",
    isMandatory = false,
    status = "draft",
    apkPath,
    apkFilename,
    fileSizeBytes,
    signatureVerified = false,
    uploadedBy = "admin"
}) {
    if (!version || !versionCode || !releaseTitle || !apkPath) {
        throw new Error("Missing required release fields: version, versionCode, releaseTitle, and APK file are required.");
    }
    const safeApp = normalizeAppKey(appKey);
    const pkgName = APP_PACKAGE_NAMES[safeApp] || APP_PACKAGE_NAMES.thulirva;

    // Create a durable backup copy outside git repo so previous versions are always preserved for rollback
    try {
        const backupsDir = resolveBackupStorageDir();
        const bkpFile = path.join(backupsDir, apkFilename || path.basename(apkPath));
        if (fs.existsSync(apkPath) && !fs.existsSync(bkpFile)) {
            fs.copyFileSync(apkPath, bkpFile);
        }
    } catch (bkpErr) {
        console.warn("[APP RELEASE SERVICE] Backup copy warn:", bkpErr.message);
    }

    // Calculate SHA-256
    let checksumSha256 = "";
    if (fs.existsSync(apkPath)) {
        checksumSha256 = await calculateSha256(apkPath);
    } else {
        throw new Error(`APK file not found on disk at path: ${apkPath}`);
    }

    const formattedSize = formatBytes(fileSizeBytes);
    const releaseId = `rel_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
    const now = new Date();

    const releaseData = {
        release_id: releaseId,
        app_key: safeApp,
        package_name: pkgName,
        signature_verified: Boolean(signatureVerified),
        version: version.trim(),
        version_code: parseInt(versionCode, 10),
        release_title: releaseTitle.trim(),
        release_notes: releaseNotes || "",
        release_date: now,
        apk_path: apkPath,
        apk_filename: apkFilename,
        file_size_bytes: fileSizeBytes,
        file_size_formatted: formattedSize,
        checksum_sha256: checksumSha256,
        min_supported_version: minSupportedVersion || "1.0.0",
        is_mandatory: !!isMandatory,
        status: status || "draft",
        download_count: 0,
        uploaded_by: uploadedBy,
        published_at: status === "published" ? now : null,
        created_at: now,
        updated_at: now
    };

    if (isDbOnline()) {
        try {
            // Atomic pointer update: archive ONLY previous published releases for the SAME app_key
            const client = await pool.connect();
            let created = null;
            try {
                await client.query("BEGIN");
                if (status === "published") {
                    await client.query(
                        `UPDATE app_releases
                         SET status = 'archived', updated_at = NOW()
                         WHERE status = 'published' AND COALESCE(NULLIF(app_key, ''), 'thulirva') = $1`,
                        [safeApp]
                    );
                }

                const insertRes = await client.query(
                    `INSERT INTO app_releases (
                        release_id, app_key, package_name, signature_verified,
                        version, version_code, release_title, release_notes,
                        release_date, apk_path, apk_filename, file_size_bytes, file_size_formatted,
                        checksum_sha256, min_supported_version, is_mandatory, status, download_count,
                        uploaded_by, published_at, created_at, updated_at
                    ) VALUES (
                        $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22
                    ) RETURNING *`,
                    [
                        releaseData.release_id,
                        releaseData.app_key,
                        releaseData.package_name,
                        releaseData.signature_verified,
                        releaseData.version,
                        releaseData.version_code,
                        releaseData.release_title,
                        releaseData.release_notes,
                        releaseData.release_date,
                        releaseData.apk_path,
                        releaseData.apk_filename,
                        releaseData.file_size_bytes,
                        releaseData.file_size_formatted,
                        releaseData.checksum_sha256,
                        releaseData.min_supported_version,
                        releaseData.is_mandatory,
                        releaseData.status,
                        releaseData.download_count,
                        releaseData.uploaded_by,
                        releaseData.published_at,
                        releaseData.created_at,
                        releaseData.updated_at
                    ]
                );
                await client.query("COMMIT");
                created = insertRes.rows[0];
            } catch (txErr) {
                await client.query("ROLLBACK");
                throw txErr;
            } finally {
                client.release();
            }

            // Sync with JSON fallback
            const jsonList = readJsonReleases();
            if (status === "published") {
                jsonList.forEach((r) => {
                    if (r.status === "published" && normalizeAppKey(r.app_key) === safeApp) r.status = "archived";
                });
            }
            jsonList.unshift(created);
            writeJsonReleases(jsonList);

            if (status === "published") {
                dispatchPublishBroadcast(created);
            }

            return created;
        } catch (err) {
            console.error("[APP RELEASE SERVICE] DB error creating release:", err.message);
        }
    }

    // Fallback JSON creation
    const jsonList = readJsonReleases();
    if (status === "published") {
        jsonList.forEach((r) => {
            if (r.status === "published" && normalizeAppKey(r.app_key) === safeApp) r.status = "archived";
        });
    }
    releaseData.id = Date.now();
    jsonList.unshift(releaseData);
    writeJsonReleases(jsonList);

    if (status === "published") {
        dispatchPublishBroadcast(releaseData);
    }

    return releaseData;
}

/**
 * Publish release and broadcast notification to all customer apps
 */
async function publishRelease(id, adminUser = "admin") {
    const existing = await getReleaseById(id);
    if (!existing) {
        throw new Error("Release not found");
    }

    // Prevent publishing a release whose APK binary is missing on disk
    if (!findExistingApkPath(existing)) {
        throw new Error(`Cannot publish v${existing.version}: APK binary is missing on server disk.`);
    }

    const safeApp = normalizeAppKey(existing.app_key || "thulirva");
    const now = new Date();

    if (isDbOnline()) {
        try {
            const client = await pool.connect();
            let updated = null;
            try {
                await client.query("BEGIN");
                // Unpublish ONLY current active releases for this same app_key
                await client.query(
                    `UPDATE app_releases
                     SET status = 'archived', updated_at = NOW()
                     WHERE status = 'published' AND id != $1 AND COALESCE(NULLIF(app_key, ''), 'thulirva') = $2`,
                    [existing.id, safeApp]
                );

                // Set this one as published
                const res = await client.query(
                    `UPDATE app_releases
                     SET status = 'published', published_at = NOW(), updated_at = NOW()
                     WHERE id = $1 RETURNING *`,
                    [existing.id]
                );
                await client.query("COMMIT");
                updated = res.rows[0];
            } catch (txErr) {
                await client.query("ROLLBACK");
                throw txErr;
            } finally {
                client.release();
            }

            // JSON sync
            const jsonList = readJsonReleases();
            jsonList.forEach((r) => {
                if (String(r.id) === String(existing.id)) {
                    r.status = "published";
                    r.published_at = now;
                    r.updated_at = now;
                } else if (r.status === "published" && normalizeAppKey(r.app_key) === safeApp) {
                    r.status = "archived";
                }
            });
            writeJsonReleases(jsonList);

            dispatchPublishBroadcast(updated);
            return updated;
        } catch (err) {
            console.error("[APP RELEASE SERVICE] DB error publishing release:", err.message);
        }
    }

    // JSON fallback
    const jsonList = readJsonReleases();
    let publishedItem = null;
    jsonList.forEach((r) => {
        if (String(r.id) === String(id) || r.release_id === String(id)) {
            r.status = "published";
            r.published_at = now;
            r.updated_at = now;
            publishedItem = r;
        } else if (r.status === "published" && normalizeAppKey(r.app_key) === safeApp) {
            r.status = "archived";
        }
    });
    writeJsonReleases(jsonList);

    if (publishedItem) {
        dispatchPublishBroadcast(publishedItem);
    }
    return publishedItem;
}

/**
 * Disable an active or draft release
 */
async function disableRelease(id) {
    const existing = await getReleaseById(id);
    if (!existing) {
        throw new Error("Release not found");
    }

    const now = new Date();

    if (isDbOnline()) {
        try {
            const res = await pool.query(
                `UPDATE app_releases 
                 SET status = 'disabled', updated_at = NOW() 
                 WHERE id = $1 RETURNING *`,
                [existing.id]
            );
            const updated = res.rows[0];

            // JSON sync
            const jsonList = readJsonReleases();
            jsonList.forEach((r) => {
                if (String(r.id) === String(existing.id)) {
                    r.status = "disabled";
                    r.updated_at = now;
                }
            });
            writeJsonReleases(jsonList);

            return updated;
        } catch (err) {
            console.error("[APP RELEASE SERVICE] DB error disabling release:", err.message);
        }
    }

    const jsonList = readJsonReleases();
    let updatedItem = null;
    jsonList.forEach((r) => {
        if (String(r.id) === String(id) || r.release_id === String(id)) {
            r.status = "disabled";
            r.updated_at = now;
            updatedItem = r;
        }
    });
    writeJsonReleases(jsonList);
    return updatedItem;
}

/**
 * Rollback to a previous release version
 */
async function rollbackRelease(id, adminUser = "admin") {
    const target = await getReleaseById(id);
    if (!target) {
        throw new Error("Target rollback release not found");
    }

    if (!findExistingApkPath(target)) {
        throw new Error(`Cannot rollback: APK binary for version ${target.version} is missing on server disk.`);
    }

    return await publishRelease(target.id, adminUser);
}

/**
 * Delete a release (only allowed if not currently published; preserves backup APK on disk)
 */
async function deleteRelease(id) {
    const existing = await getReleaseById(id);
    if (!existing) {
        throw new Error("Release not found");
    }

    if (existing.status === "published") {
        throw new Error("Cannot delete currently published release. Please publish another release or disable it first.");
    }

    if (isDbOnline()) {
        try {
            await pool.query(`DELETE FROM app_releases WHERE id = $1`, [existing.id]);
        } catch (err) {
            console.error("[APP RELEASE SERVICE] DB error deleting release:", err.message);
        }
    }

    // JSON sync
    const jsonList = readJsonReleases().filter(
        (r) => String(r.id) !== String(existing.id) && r.release_id !== existing.release_id
    );
    writeJsonReleases(jsonList);

    return { success: true, message: `Release ${existing.version} deleted successfully.` };
}

/**
 * Increment download counter for analytics
 */
async function incrementDownloadCount(id) {
    if (!id) return;
    if (isDbOnline()) {
        try {
            await pool.query(
                `UPDATE app_releases 
                 SET download_count = download_count + 1 
                 WHERE id = $1 OR release_id = $1::text`,
                [id]
            );
        } catch (err) {
            console.error("[APP RELEASE SERVICE] DB error incrementing download count:", err.message);
        }
    }

    const jsonList = readJsonReleases();
    jsonList.forEach((r) => {
        if (String(r.id) === String(id) || r.release_id === String(id)) {
            r.download_count = (r.download_count || 0) + 1;
        }
    });
    writeJsonReleases(jsonList);
}

/**
 * Get comprehensive statistics for admin dashboard
 */
async function getStatistics() {
    let totalDownloads = 0;
    let totalReleases = 0;
    let mandatoryCount = 0;
    let activeRelease = null;
    let latestUpload = null;

    if (isDbOnline()) {
        try {
            const statsRes = await pool.query(`
                SELECT 
                    COUNT(*) as total_releases,
                    COALESCE(SUM(download_count), 0) as total_downloads,
                    COUNT(*) FILTER (WHERE is_mandatory = true) as mandatory_count
                FROM app_releases
            `);
            if (statsRes.rows.length > 0) {
                totalReleases = parseInt(statsRes.rows[0].total_releases, 10) || 0;
                totalDownloads = parseInt(statsRes.rows[0].total_downloads, 10) || 0;
                mandatoryCount = parseInt(statsRes.rows[0].mandatory_count, 10) || 0;
            }

            const activeRes = await pool.query(
                `SELECT * FROM app_releases WHERE status = 'published' ORDER BY version_code DESC, id DESC LIMIT 1`
            );
            if (activeRes.rows.length > 0) activeRelease = activeRes.rows[0];

            const latestRes = await pool.query(
                `SELECT * FROM app_releases ORDER BY created_at DESC LIMIT 1`
            );
            if (latestRes.rows.length > 0) latestUpload = latestRes.rows[0];

            return {
                totalDownloads,
                totalReleases,
                mandatoryCount,
                activeRelease,
                latestUpload
            };
        } catch (err) {
            console.error("[APP RELEASE SERVICE] DB error getting statistics:", err.message);
        }
    }

    // JSON fallback
    const list = readJsonReleases();
    totalReleases = list.length;
    totalDownloads = list.reduce((acc, r) => acc + (parseInt(r.download_count, 10) || 0), 0);
    mandatoryCount = list.filter((r) => r.is_mandatory).length;
    activeRelease = list.find((r) => r.status === "published") || null;
    latestUpload = list[0] || null;

    return {
        totalDownloads,
        totalReleases,
        mandatoryCount,
        activeRelease,
        latestUpload
    };
}

/**
 * Broadcast notification & socket event on publish
 */
function dispatchPublishBroadcast(release) {
    try {
        const io = getIO();
        if (io) {
            io.emit("app:update_published", {
                version: release.version,
                versionCode: release.version_code,
                releaseTitle: release.release_title,
                releaseNotes: release.release_notes,
                isMandatory: release.is_mandatory,
                fileSize: release.file_size_formatted,
                publishedAt: release.published_at || new Date().toISOString()
            });
            console.log(`[APP RELEASE SERVICE] Broadcasted socket event 'app:update_published' for v${release.version}`);
        }
    } catch (err) {
        console.error("[APP RELEASE SERVICE] Socket broadcast error:", err.message);
    }

    try {
        sendNotification({
            userId: null,
            title: `🌱 New Thulirva App Update: v${release.version}`,
            message: release.release_notes 
                ? `Update now: ${release.release_notes.substring(0, 100)}...`
                : `A new version (v${release.version}) of the Thulirva Customer App is now live! Download now for the best experience.`,
            type: "app_update",
            targetId: release.id,
            data: {
                version: release.version,
                versionCode: String(release.version_code),
                isMandatory: String(release.is_mandatory)
            }
        }).catch((e) => console.error("[APP RELEASE SERVICE] FCM broadcast error:", e.message));
    } catch (err) {
        console.error("[APP RELEASE SERVICE] Notification dispatch error:", err.message);
    }
}

module.exports = {
    VALID_APP_KEYS,
    APP_PACKAGE_NAMES,
    normalizeAppKey,
    resolveAppBaseDir,
    resolveAppStorageDir,
    resolveBackupStorageDir,
    findExistingApkPath,
    validateApkFile,
    auditRelease,
    getLatestPublishedRelease,
    checkUpdate,
    getAllReleases,
    getReleaseById,
    createRelease,
    publishRelease,
    disableRelease,
    rollbackRelease,
    deleteRelease,
    incrementDownloadCount,
    getStatistics,
    calculateSha256,
    formatBytes,
    compareSemver
};

