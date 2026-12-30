const express = require("express");
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const {
    VALID_APP_KEYS,
    normalizeAppKey,
    resolveAppBaseDir,
    resolveAppStorageDir,
    findExistingApkPath,
    validateApkFile,
    auditRelease,
    APP_PACKAGE_NAMES,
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
    getStatistics
} = require("../services/appReleaseService");

const publicRouter = express.Router();
const adminRouter = express.Router();

// Setup Multer staging storage OUTSIDE git working tree when APP_RELEASES_DIR exists
const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        try {
            cb(null, resolveAppStorageDir(".tmp"));
        } catch (err) {
            cb(err);
        }
    },
    filename: (req, file, cb) => {
        const ext = path.extname(file.originalname) || ".apk";
        const uniqueSuffix = Date.now() + "_" + Math.round(Math.random() * 1e5);
        cb(null, `upload_${uniqueSuffix}${ext}.part`);
    }
});

const upload = multer({
    storage,
    limits: {
        fileSize: 150 * 1024 * 1024 // 150 MB limit
    },
    fileFilter: (req, file, cb) => {
        const ext = path.extname(file.originalname).toLowerCase();
        if (ext === ".apk" || file.mimetype === "application/vnd.android.package-archive" || file.mimetype === "application/octet-stream") {
            cb(null, true);
        } else {
            cb(new Error("Only Android APK files (.apk) are allowed"));
        }
    }
});

/* ============================================================
   PUBLIC APP RELEASE ENDPOINTS (/api/app/releases)
============================================================ */

/**
 * GET /api/app/releases/latest
 * Returns details of the currently published customer app release
 */
publicRouter.get("/latest", async (req, res) => {
    try {
        const appKey = normalizeAppKey(req.query.app || req.query.app_key);
        const latest = await getLatestPublishedRelease(appKey);
        if (!latest) {
            return res.status(404).json({
                success: false,
                app_key: appKey,
                message: `No published ${appKey} app release found`
            });
        }

        res.json({
            success: true,
            app_key: appKey,
            release: {
                app_key: appKey,
                package_name: latest.package_name || APP_PACKAGE_NAMES[appKey],
                version: latest.version,
                version_code: latest.version_code,
                release_title: latest.release_title,
                release_notes: latest.release_notes,
                release_date: latest.release_date || latest.published_at,
                download_url: `/api/app/releases/download?app=${encodeURIComponent(appKey)}`,
                file_size: latest.file_size_formatted,
                file_size_bytes: Number(latest.file_size_bytes) || 0,
                checksum_sha256: latest.checksum_sha256,
                signature_verified: latest.signature_verified === true,
                min_supported_version: latest.min_supported_version,
                is_mandatory: latest.is_mandatory,
                status: latest.status
            }
        });
    } catch (err) {
        console.error("[PUBLIC RELEASE ERROR] /latest:", err);
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * GET /api/app/releases/checksum
 * Explicit SHA-256 checksum verification API
 */
publicRouter.get("/checksum", async (req, res) => {
    try {
        const appKey = normalizeAppKey(req.query.app || req.query.app_key);
        const latest = await getLatestPublishedRelease(appKey);
        if (!latest) {
            return res.status(404).json({ success: false, message: "No published release found" });
        }
        res.json({
            success: true,
            app_key: appKey,
            package_name: latest.package_name || APP_PACKAGE_NAMES[appKey],
            version: latest.version,
            version_code: latest.version_code,
            file_size_bytes: Number(latest.file_size_bytes) || 0,
            file_size: latest.file_size_formatted,
            checksum_sha256: latest.checksum_sha256,
            signature_verified: latest.signature_verified === true,
            algorithm: "SHA-256"
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * GET /api/app/releases/check
 * Query params: version (e.g. 1.0.0), version_code (e.g. 1), app (thulirva|kc|delivery|admin)
 */
publicRouter.get("/check", async (req, res) => {
    try {
        const clientVersion = req.query.version || req.query.v || "1.0.0";
        const clientVersionCode = req.query.version_code || req.query.code || req.query.vc || 0;
        const appKey = normalizeAppKey(req.query.app || req.query.app_key);

        const result = await checkUpdate({ clientVersion, clientVersionCode, appKey });
        res.json({
            success: true,
            ...result
        });
    } catch (err) {
        console.error("[PUBLIC RELEASE ERROR] /check:", err);
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * GET /api/app/releases/health
 * Verifies durable APK storage health & whether each app's published binary exists on disk
 */
publicRouter.get("/health", async (req, res) => {
    try {
        const baseDir = resolveAppBaseDir();
        const apps = {};
        for (const k of VALID_APP_KEYS) {
            const latest = await getLatestPublishedRelease(k);
            const resolved = latest ? findExistingApkPath(latest) : null;
            apps[k] = {
                published: Boolean(latest),
                version: latest?.version || null,
                version_code: latest?.version_code || null,
                binary_present: Boolean(resolved),
                filename: latest?.apk_filename || null
            };
        }
        res.json({
            success: true,
            storage_mode: baseDir.includes("/var/www/app-releases") ? "persistent_external" : "local_uploads",
            apps
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * Helper to resolve actual APK file path across durable VPS storage & legacy paths
 */
function resolveApkFilePath(release) {
    return findExistingApkPath(release);
}

/**
 * GET /api/app/releases/download
 * Streams the currently published APK directly over HTTPS
 */
publicRouter.get("/download", async (req, res) => {
    try {
        const appKey = normalizeAppKey(req.query.app || req.query.app_key);
        const latest = await getLatestPublishedRelease(appKey);
        if (!latest) {
            return res.status(404).send(`No active published ${appKey} APK available for download.`);
        }

        const filePath = resolveApkFilePath(latest);
        if (!filePath) {
            console.error(`[DOWNLOAD ERROR] APK file not found for ${appKey}: ${latest.apk_filename}`);
            if (String(req.headers.accept || "").includes("application/json")) {
                return res.status(404).json({
                    success: false,
                    error: "APK_BINARY_MISSING",
                    app_key: appKey,
                    version: latest.version,
                    message: "APK binary file not found on server disk. Please re-upload the signed APK via Admin Panel -> App Releases."
                });
            }
            return res.status(404).send("APK binary file not found on server disk. Please upload the APK via the Admin Panel.");
        }

        incrementDownloadCount(latest.id).catch((e) => console.error(e));

        const stat = fs.statSync(filePath);
        const prefix = appKey === "kc" ? "KariAndCatch" : (appKey === "delivery" ? "ThulirvaDelivery" : (appKey === "admin" ? "ThulirvaAdmin" : "Thulirva"));
        const filename = `${prefix}-v${latest.version}.apk`;

        res.writeHead(200, {
            "Content-Type": "application/vnd.android.package-archive",
            "Content-Disposition": `attachment; filename="${filename}"`,
            "Content-Length": stat.size,
            "Cache-Control": "public, max-age=3600",
            "X-Content-Type-Options": "nosniff",
            "X-App-Key": appKey,
            "X-App-Version": latest.version,
            "X-App-Version-Code": String(latest.version_code),
            "X-App-Checksum-Sha256": latest.checksum_sha256
        });

        fs.createReadStream(filePath).pipe(res);
    } catch (err) {
        console.error("[DOWNLOAD ERROR] /download:", err);
        res.status(500).send("Server error processing APK download.");
    }
});

/**
 * GET /api/app/releases/download/:id
 * Streams specific release APK
 */
publicRouter.get("/download/:id", async (req, res) => {
    try {
        const release = await getReleaseById(req.params.id);
        if (!release) {
            return res.status(404).send("Release record not found.");
        }

        const filePath = resolveApkFilePath(release);
        if (!filePath) {
            return res.status(404).send("APK binary file not found on server disk.");
        }

        incrementDownloadCount(release.id).catch((e) => console.error(e));

        const stat = fs.statSync(filePath);
        const filename = `Thulirva-v${release.version}.apk`;

        res.writeHead(200, {
            "Content-Type": "application/vnd.android.package-archive",
            "Content-Disposition": `attachment; filename="${filename}"`,
            "Content-Length": stat.size,
            "Cache-Control": "public, max-age=3600",
            "X-App-Version": release.version,
            "X-App-Checksum-Sha256": release.checksum_sha256
        });

        const readStream = fs.createReadStream(filePath);
        readStream.pipe(res);
    } catch (err) {
        console.error("[DOWNLOAD ERROR] /download/:id:", err);
        res.status(500).send("Server error processing APK download.");
    }
});

/* ============================================================
   ADMIN APP RELEASE MANAGEMENT ENDPOINTS (/api/admin/app/releases)
============================================================ */

/**
 * GET /api/admin/app/releases
 * List releases with pagination & filters
 */
adminRouter.get("/", async (req, res) => {
    try {
        const { page = 1, limit = 20, status = "all", search = "", app_key = "all", app = null } = req.query;
        const data = await getAllReleases({ page, limit, status, search, appKey: app || app_key });
        res.json({ success: true, ...data });
    } catch (err) {
        console.error("[ADMIN RELEASE ERROR] GET /:", err);
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * GET /api/admin/app/releases/statistics
 * Download and adoption metrics
 */
adminRouter.get("/statistics", async (req, res) => {
    try {
        const stats = await getStatistics();
        res.json({ success: true, statistics: stats });
    } catch (err) {
        console.error("[ADMIN RELEASE ERROR] GET /statistics:", err);
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * GET /api/admin/app/releases/:id
 * Single release details
 */
adminRouter.get("/:id", async (req, res) => {
    try {
        const release = await getReleaseById(req.params.id);
        if (!release) {
            return res.status(404).json({ success: false, message: "Release not found" });
        }
        res.json({ success: true, release });
    } catch (err) {
        console.error("[ADMIN RELEASE ERROR] GET /:id:", err);
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * POST /api/admin/app/releases
 * Upload new customer APK & create release record
 */
adminRouter.post("/", upload.single("apk_file"), async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ success: false, error: "Please upload an APK file (.apk)." });
        }

        const {
            version,
            version_code,
            release_title,
            release_notes,
            app_key = "thulirva",
            min_supported_version = "1.0.0",
            is_mandatory = false,
            status = "draft"
        } = req.body;

        if (!version || !version_code || !release_title) {
            try { fs.unlinkSync(req.file.path); } catch (e) {}
            return res.status(400).json({
                success: false,
                error: "Version number, version code, and release title are required."
            });
        }

        const validation = validateApkFile(req.file.path, req.file.originalname);
        if (!validation.valid) {
            try { fs.unlinkSync(req.file.path); } catch (e) {}
            return res.status(400).json({
                success: false,
                error: validation.reason
            });
        }

        const safeApp = normalizeAppKey(app_key);
        const targetDir = resolveAppStorageDir(safeApp);
        const adminUser = req.user ? (req.user.name || req.user.email || "Admin") : "Admin";

        // Atomic publish move into durable app-specific release dir with immutable versioned filename
        const cleanVer = String(version).trim().replace(/[^a-zA-Z0-9._-]/g, "_");
        const cleanCode = String(version_code).trim().replace(/[^0-9]/g, "") || "1";
        let versionedFilename = `${safeApp}-v${cleanVer}-b${cleanCode}.apk`;
        let versionedPath = path.join(targetDir, versionedFilename);
        if (fs.existsSync(versionedPath)) {
            versionedFilename = `${safeApp}-v${cleanVer}-b${cleanCode}-${Date.now()}.apk`;
            versionedPath = path.join(targetDir, versionedFilename);
        }
        try {
            fs.renameSync(req.file.path, versionedPath);
        } catch (renameErr) {
            // Cross-device fallback
            fs.copyFileSync(req.file.path, versionedPath);
            try { fs.unlinkSync(req.file.path); } catch (_) {}
        }
        try { fs.chmodSync(versionedPath, 0o644); } catch (_) {}
        req.file.path = versionedPath;
        req.file.filename = versionedFilename;

        const newRelease = await createRelease({
            appKey: safeApp,
            version,
            versionCode: version_code,
            releaseTitle: release_title,
            releaseNotes: release_notes,
            minSupportedVersion: min_supported_version,
            isMandatory: is_mandatory === "true" || is_mandatory === true,
            status: status || "draft",
            apkPath: req.file.path,
            apkFilename: req.file.filename,
            fileSizeBytes: req.file.size,
            signatureVerified: Boolean(validation.signatureVerified),
            uploadedBy: adminUser
        });
        auditRelease("upload_release", adminUser, newRelease, `Uploaded ${safeApp} v${newRelease.version} (sig=${validation.scheme})`);

        res.status(201).json({
            success: true,
            message: `Release v${newRelease.version} created successfully.`,
            release: newRelease
        });
    } catch (err) {
        console.error("[ADMIN RELEASE ERROR] POST /:", err);
        // If file was uploaded before error, delete it
        if (req.file && req.file.path && fs.existsSync(req.file.path)) {
            try { fs.unlinkSync(req.file.path); } catch (e) {}
        }
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * POST /api/admin/app/releases/:id/publish
 * Publish release and notify customers
 */
adminRouter.post("/:id/publish", async (req, res) => {
    try {
        const adminUser = req.user ? (req.user.name || req.user.email || "Admin") : "Admin";
        const published = await publishRelease(req.params.id, adminUser);
        res.json({
            success: true,
            message: `Release v${published.version} is now LIVE in production!`,
            release: published
        });
    } catch (err) {
        console.error("[ADMIN RELEASE ERROR] POST /:id/publish:", err);
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * POST /api/admin/app/releases/:id/disable
 * Disable a release
 */
adminRouter.post("/:id/disable", async (req, res) => {
    try {
        const disabled = await disableRelease(req.params.id);
        res.json({
            success: true,
            message: `Release v${disabled.version} has been disabled.`,
            release: disabled
        });
    } catch (err) {
        console.error("[ADMIN RELEASE ERROR] POST /:id/disable:", err);
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * POST /api/admin/app/releases/:id/rollback
 * Roll back to a previous stable release
 */
adminRouter.post("/:id/rollback", async (req, res) => {
    try {
        const adminUser = req.user ? (req.user.name || req.user.email || "Admin") : "Admin";
        const rolledBack = await rollbackRelease(req.params.id, adminUser);
        res.json({
            success: true,
            message: `Successfully rolled back to v${rolledBack.version}! It is now the live published version.`,
            release: rolledBack
        });
    } catch (err) {
        console.error("[ADMIN RELEASE ERROR] POST /:id/rollback:", err);
        res.status(500).json({ success: false, error: err.message });
    }
});

/**
 * DELETE /api/admin/app/releases/:id
 * Delete release and APK file (if not currently published)
 */
adminRouter.delete("/:id", async (req, res) => {
    try {
        const result = await deleteRelease(req.params.id);
        res.json({ success: true, ...result });
    } catch (err) {
        console.error("[ADMIN RELEASE ERROR] DELETE /:id:", err);
        res.status(400).json({ success: false, error: err.message });
    }
});

module.exports = {
    publicRouter,
    adminRouter
};

