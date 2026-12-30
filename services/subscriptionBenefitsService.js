const { pool, isDbOnline } = require("../config/database");
const rewardsService = require("./rewardsService");
const { sendNotification } = require("./notificationService");
const { DAILY_SERVICE, MEAT_SERVICE, normalizeServiceType } = require("../utils/serviceIsolation");

const OFFER_TYPES = new Set([
    "free_delivery",
    "wallet_points",
    "freebie",
    "exclusive_discount",
    "membership_gift"
]);

const SERVICE_SCOPES = new Set([DAILY_SERVICE, MEAT_SERVICE, "both"]);

const TARGET_TYPES = new Set([
    "all_active_subscribers",
    "individual",
    "specific_plans",
    "new_subscribers",
    "existing_subscribers",
    "approaching_renewal",
    "customer_group",
    "all_customers"
]);

const TRIGGER_EVENTS = new Set([
    "manual",
    "on_subscribe",
    "on_renew",
    "on_order_delivered",
    "on_anniversary",
    "festival"
]);

function normalizeScope(raw, fallback = DAILY_SERVICE) {
    if (raw === undefined || raw === null || String(raw).trim() === "") return fallback;
    const v = String(raw).toLowerCase().trim();
    if (v === "both" || v === "all") return "both";
    return normalizeServiceType(v, null, false) || fallback;
}

function isServiceEligible(scope, orderService) {
    const normOrder = normalizeServiceType(orderService, DAILY_SERVICE, false);
    const normScope = normalizeScope(scope, DAILY_SERVICE);
    if (normScope === "both") return true;
    return normScope === normOrder;
}

function safeJsonArray(val) {
    if (Array.isArray(val)) return val;
    if (typeof val === "string") {
        try {
            const p = JSON.parse(val);
            return Array.isArray(p) ? p : [];
        } catch (_) {
            return [];
        }
    }
    return [];
}

function round2(n) {
    return Math.round((Number(n) || 0) * 100) / 100;
}

function computeExpiryDate(days, fallback = null) {
    const d = Number(days || 0);
    if (d > 0) return new Date(Date.now() + d * 86400000).toISOString();
    return fallback || null;
}

/* =========================================================================
   1. EXPIRY SWEEPER
========================================================================= */
async function expireStaleRecords() {
    if (!isDbOnline()) return;
    try {
        await pool.query(`
            UPDATE benefit_offers
            SET status = 'expired', updated_at = CURRENT_TIMESTAMP
            WHERE status IN ('active', 'scheduled', 'paused')
              AND expires_at IS NOT NULL
              AND expires_at < CURRENT_TIMESTAMP
        `);
        await pool.query(`
            UPDATE benefit_entitlements
            SET status = 'expired', updated_at = CURRENT_TIMESTAMP
            WHERE status IN ('available', 'partially_used')
              AND expires_at IS NOT NULL
              AND expires_at < CURRENT_TIMESTAMP
        `);
        await pool.query(`
            UPDATE benefit_announcements
            SET status = 'expired', updated_at = CURRENT_TIMESTAMP
            WHERE status IN ('published', 'scheduled', 'paused')
              AND expires_at IS NOT NULL
              AND expires_at < CURRENT_TIMESTAMP
        `);
    } catch (err) {
        console.warn("[BENEFITS EXPIRE SWEEP WARN]", err.message);
    }
}

/* =========================================================================
   2. SUBSCRIPTION STATUS & TARGETING RESOLVER
========================================================================= */
async function getActiveSubscriptionForUser(userId, db = pool) {
    if (!userId) return null;
    try {
        const res = await db.query(
            `SELECT *
             FROM subscriptions
             WHERE user_id::text = $1
               AND LOWER(COALESCE(status, '')) IN ('active', 'confirmed', 'approved', 'running')
               AND (expiry_date IS NULL OR expiry_date >= CURRENT_DATE)
             ORDER BY expiry_date DESC NULLS LAST, id DESC
             LIMIT 1`,
            [String(userId)]
        );
        return res.rows[0] || null;
    } catch (_) {
        return null;
    }
}

async function resolveTargetUsers(offer, db = pool) {
    const targetType = offer.target_type || "all_active_subscribers";
    const planIds = safeJsonArray(offer.target_plan_ids).map(x => Number(x)).filter(n => !isNaN(n) && n > 0);
    const userIds = safeJsonArray(offer.target_user_ids).map(x => Number(x)).filter(n => !isNaN(n) && n > 0);

    try {
        if (targetType === "individual") {
            if (!userIds.length) return [];
            const r = await db.query("SELECT id, name, email, phone FROM users WHERE id = ANY($1::int[])", [userIds]);
            return r.rows.map(u => ({ ...u, subscription_id: null }));
        }

        if (targetType === "all_customers") {
            const r = await db.query("SELECT id, name, email, phone FROM users WHERE COALESCE(LOWER(role), 'customer') = 'customer'");
            return r.rows.map(u => ({ ...u, subscription_id: null }));
        }

        if (targetType === "customer_group") {
            const g = String(offer.target_group_key || "").toLowerCase();
            if (g === "high_value") {
                const r = await db.query(`
                    SELECT u.id, u.name, u.email, u.phone, NULL::text AS subscription_id
                    FROM users u
                    JOIN orders o ON o.user_id = u.id
                    WHERE LOWER(COALESCE(o.order_status, '')) = 'delivered'
                    GROUP BY u.id
                    HAVING COALESCE(SUM(o.total), 0) >= 2000
                `);
                return r.rows;
            }
            if (g === "kc_buyers") {
                const r = await db.query(`
                    SELECT DISTINCT u.id, u.name, u.email, u.phone, NULL::text AS subscription_id
                    FROM users u
                    JOIN orders o ON o.user_id = u.id
                    WHERE LOWER(COALESCE(o.service_type, '')) = 'meat_seafood'
                `);
                return r.rows;
            }
            if (g === "inactive_30d") {
                const r = await db.query(`
                    SELECT u.id, u.name, u.email, u.phone, NULL::text AS subscription_id
                    FROM users u
                    WHERE COALESCE(LOWER(u.role), 'customer') = 'customer'
                      AND NOT EXISTS (
                          SELECT 1 FROM orders o WHERE o.user_id = u.id AND o.created_at >= CURRENT_TIMESTAMP - INTERVAL '30 days'
                      )
                `);
                return r.rows;
            }
            return [];
        }

        // Subscription-based targets (Thulirva plans only — never invent KC subscriptions)
        let where = `LOWER(COALESCE(s.status, '')) IN ('active', 'confirmed', 'approved', 'running')
                     AND (s.expiry_date IS NULL OR s.expiry_date >= CURRENT_DATE)`;
        const params = [];

        if (targetType === "specific_plans") {
            if (!planIds.length) return [];
            params.push(planIds);
            where += ` AND s.plan_id = ANY($${params.length}::int[])`;
        } else if (targetType === "new_subscribers") {
            where += ` AND s.created_at >= CURRENT_TIMESTAMP - INTERVAL '30 days'`;
        } else if (targetType === "existing_subscribers") {
            where += ` AND s.created_at < CURRENT_TIMESTAMP - INTERVAL '30 days'`;
        } else if (targetType === "approaching_renewal") {
            where += ` AND s.expiry_date IS NOT NULL AND s.expiry_date BETWEEN CURRENT_DATE AND (CURRENT_DATE + INTERVAL '7 days')`;
        }

        const r = await db.query(
            `SELECT DISTINCT ON (s.user_id)
                u.id, u.name, u.email, u.phone, s.id::text AS subscription_id, s.plan_id, s.expiry_date
             FROM subscriptions s
             JOIN users u ON u.id::text = s.user_id::text
             WHERE ${where}
             ORDER BY s.user_id, s.expiry_date DESC NULLS LAST, s.id DESC`,
            params
        );
        return r.rows;
    } catch (err) {
        console.warn("[BENEFITS RESOLVE TARGETS WARN]", err.message);
        return [];
    }
}

/* =========================================================================
   3. VALIDATE & CREATE / UPDATE OFFERS
========================================================================= */
async function validateFreebieProduct(productId, serviceScope) {
    if (!productId) return null;
    const pid = parseInt(productId, 10);
    if (isNaN(pid) || pid <= 0) throw new Error("Invalid freebie product ID.");
    const pr = await pool.query(
        "SELECT id, name, service_type, stock, COALESCE(manual_out_of_stock, false) AS manual_oos, status FROM products WHERE id = $1 AND deleted_at IS NULL LIMIT 1",
        [pid]
    );
    if (!pr.rows[0]) throw new Error(`Freebie product #${pid} not found.`);
    const prod = pr.rows[0];
    const prodSvc = normalizeServiceType(prod.service_type, DAILY_SERVICE, false);
    if (serviceScope !== "both" && prodSvc !== serviceScope) {
        throw new Error(`Freebie product "${prod.name}" belongs to ${prodSvc}, which does not match offer service_scope ${serviceScope}.`);
    }
    return { id: prod.id, name: prod.name, service_type: prodSvc };
}

async function createOffer(body, admin) {
    const title = String(body.title || "").trim();
    if (!title) throw new Error("Offer title is required.");

    const offerType = String(body.offer_type || "").trim();
    if (!OFFER_TYPES.has(offerType)) {
        throw new Error(`Invalid offer_type '${offerType}'.`);
    }

    const serviceScope = normalizeScope(body.service_scope || body.service_type, DAILY_SERVICE);
    if (!SERVICE_SCOPES.has(serviceScope)) {
        throw new Error(`Invalid service_scope '${serviceScope}'.`);
    }

    const targetType = TARGET_TYPES.has(body.target_type) ? body.target_type : "all_active_subscribers";
    const triggerEvent = TRIGGER_EVENTS.has(body.trigger_event) ? body.trigger_event : "manual";

    // Prevent KC from requiring non-existent KC subscriptions
    if (serviceScope === MEAT_SERVICE && ["all_active_subscribers", "specific_plans", "new_subscribers", "existing_subscribers", "approaching_renewal"].includes(targetType) && body.requires_active_subscription !== false && body.allow_thulirva_subs_for_kc !== true) {
        // Admin can explicitly target KC customers via individual / all_customers / customer_group, OR explicitly check allow_thulirva_subs_for_kc
        if (targetType === "specific_plans") {
            throw new Error("KC (meat_seafood) does not have recurring subscription plans. Select 'individual', 'all_customers', or 'customer_group' targeting.");
        }
    }

    const freebieMeta = offerType === "freebie" && body.freebie_product_id
        ? await validateFreebieProduct(body.freebie_product_id, serviceScope)
        : null;

    if (offerType === "freebie" && !freebieMeta) {
        throw new Error("Please select a valid complimentary product for a Freebie offer.");
    }
    if (offerType === "wallet_points" && Number(body.bonus_points || 0) <= 0) {
        throw new Error("Bonus wallet points must be greater than 0.");
    }
    if (offerType === "exclusive_discount" && Number(body.discount_value || 0) <= 0) {
        throw new Error("Discount value must be greater than 0.");
    }

    const status = ["draft", "scheduled", "active", "paused"].includes(body.status) ? body.status : "active";
    const startsAt = body.starts_at ? new Date(body.starts_at).toISOString() : new Date().toISOString();
    const expiresAt = body.expires_at ? new Date(body.expires_at).toISOString() : null;
    if (expiresAt && new Date(expiresAt) <= new Date(startsAt)) {
        throw new Error("Expiry date must be after start date.");
    }

    const requiresSub = body.requires_active_subscription !== undefined
        ? Boolean(body.requires_active_subscription)
        : ["all_active_subscribers", "specific_plans", "new_subscribers", "existing_subscribers", "approaching_renewal"].includes(targetType);

    const res = await pool.query(
        `INSERT INTO benefit_offers (
            title, description, offer_type, service_scope, target_type,
            target_plan_ids, target_user_ids, target_group_key, requires_active_subscription,
            trigger_event, min_order_value, discount_type, discount_value, max_discount,
            coupon_code, free_delivery_limit, bonus_points, points_expiry_days,
            min_redemption_points, credit_points_to_wallet, freebie_product_id,
            freebie_product_name, freebie_qty, freebie_service_type, gift_label,
            per_customer_limit, total_usage_limit, banner_image, terms,
            starts_at, expires_at, status, created_by
        ) VALUES (
            $1,$2,$3,$4,$5,
            $6::jsonb,$7::jsonb,$8,$9,
            $10,$11,$12,$13,$14,
            $15,$16,$17,$18,
            $19,$20,$21,
            $22,$23,$24,$25,
            $26,$27,$28,$29,
            $30,$31,$32,$33
        ) RETURNING *`,
        [
            title,
            body.description || null,
            offerType,
            serviceScope,
            targetType,
            JSON.stringify(safeJsonArray(body.target_plan_ids).map(Number).filter(n => !isNaN(n) && n > 0)),
            JSON.stringify(safeJsonArray(body.target_user_ids).map(Number).filter(n => !isNaN(n) && n > 0)),
            body.target_group_key || null,
            requiresSub,
            triggerEvent,
            Math.max(0, Number(body.min_order_value || 0)),
            body.discount_type || (offerType === "exclusive_discount" ? "percentage" : null),
            Math.max(0, Number(body.discount_value || 0)),
            Math.max(0, Number(body.max_discount || 0)),
            body.coupon_code ? String(body.coupon_code).trim().toUpperCase() : null,
            Math.max(0, parseInt(body.free_delivery_limit || 0, 10) || 0),
            Math.max(0, parseInt(body.bonus_points || 0, 10) || 0),
            Math.max(0, parseInt(body.points_expiry_days || 90, 10) || 90),
            Math.max(0, parseInt(body.min_redemption_points || 0, 10) || 0),
            Boolean(body.credit_points_to_wallet),
            freebieMeta ? freebieMeta.id : null,
            freebieMeta ? freebieMeta.name : null,
            Math.max(1, parseInt(body.freebie_qty || 1, 10) || 1),
            freebieMeta ? freebieMeta.service_type : null,
            body.gift_label || null,
            Math.max(1, parseInt(body.per_customer_limit || 1, 10) || 1),
            Math.max(0, parseInt(body.total_usage_limit || 0, 10) || 0),
            body.banner_image || null,
            body.terms || null,
            startsAt,
            expiresAt,
            status,
            admin?.email || String(admin?.id || "admin")
        ]
    );

    const created = res.rows[0];
    await rewardsService.recordAuditLog({
        adminId: admin?.id,
        adminEmail: admin?.email,
        module: "subscription_benefits",
        action: "create_offer",
        reason: `Created ${offerType} offer "${title}" (${serviceScope})`,
        afterState: created
    }).catch(() => {});

    let assignment = null;
    if (status === "active" && body.assign_immediately !== false && triggerEvent === "manual") {
        assignment = await assignOfferToEligibleUsers(created.id, { admin, sendAlerts: body.send_notification === true });
    }
    return { offer: created, assignment };
}

/* =========================================================================
   4. GRANT / ASSIGN ENTITLEMENTS (IDEMPOTENT)
========================================================================= */
async function grantEntitlementForUser({ offer, userId, subscriptionId = null, sourceEvent = "manual", idempotencySuffix = "init", sendAlerts = false }) {
    if (!offer || !userId) return { granted: false, reason: "missing_params" };
    if (offer.status !== "active") return { granted: false, reason: "offer_inactive" };
    if (offer.expires_at && new Date(offer.expires_at) < new Date()) return { granted: false, reason: "offer_expired" };

    const targetService = offer.service_scope === "both" ? DAILY_SERVICE : offer.service_scope;
    const idempKey = `ENT_O${offer.id}_U${userId}_${sourceEvent}_${idempotencySuffix}`;
    const maxUses = offer.offer_type === "free_delivery"
        ? (Number(offer.free_delivery_limit) > 0 ? Number(offer.free_delivery_limit) : 999)
        : Math.max(1, Number(offer.per_customer_limit || 1));

    const expiresAt = offer.expires_at || (offer.points_expiry_days ? computeExpiryDate(offer.points_expiry_days) : null);

    const ins = await pool.query(
        `INSERT INTO benefit_entitlements (
            offer_id, user_id, subscription_id, service_type, offer_type,
            title, description, status, max_uses, remaining_uses,
            points_amount, min_order_value, discount_type, discount_value, max_discount,
            coupon_code, freebie_product_id, freebie_product_name, freebie_qty, freebie_service_type,
            gift_label, requires_active_subscription, source_event, idempotency_key,
            terms, expires_at, metadata
        ) VALUES (
            $1,$2,$3,$4,$5,
            $6,$7,'available',$8,$8,
            $9,$10,$11,$12,$13,
            $14,$15,$16,$17,$18,
            $19,$20,$21,$22,
            $23,$24,$25::jsonb
        )
        ON CONFLICT (idempotency_key) DO NOTHING
        RETURNING *`,
        [
            offer.id,
            Number(userId),
            subscriptionId ? String(subscriptionId) : null,
            offer.service_scope, // preserves 'both' explicitly when admin chose both
            offer.offer_type,
            offer.title,
            offer.description,
            maxUses,
            Number(offer.bonus_points || 0),
            Number(offer.min_order_value || 0),
            offer.discount_type || null,
            Number(offer.discount_value || 0),
            Number(offer.max_discount || 0),
            offer.coupon_code || null,
            offer.freebie_product_id || null,
            offer.freebie_product_name || null,
            Number(offer.freebie_qty || 0),
            offer.freebie_service_type || null,
            offer.gift_label || null,
            Boolean(offer.requires_active_subscription),
            sourceEvent,
            idempKey,
            offer.terms || null,
            expiresAt,
            JSON.stringify({ service_scope: offer.service_scope, min_redemption_points: Number(offer.min_redemption_points || 0) })
        ]
    );

    if (!ins.rows[0]) return { granted: false, duplicate: true };
    const ent = ins.rows[0];

    // If wallet_points offer -> credit immediately (idempotently via existing rewardsService!)
    if (offer.offer_type === "wallet_points" && Number(offer.bonus_points || 0) > 0) {
        const pts = Number(offer.bonus_points);
        const creditKey = `BENEFIT_PTS_O${offer.id}_U${userId}_${sourceEvent}_${idempotencySuffix}`;
        try {
            if (offer.credit_points_to_wallet) {
                await rewardsService.creditWallet({
                    userId: Number(userId),
                    amount: pts,
                    sourceType: "subscription_benefit",
                    referenceId: `OFFER_${offer.id}`,
                    idempotencyKey: creditKey,
                    description: `Membership reward: ${offer.title}`
                });
                await pool.query("UPDATE wallet_transactions SET service_type = $1 WHERE idempotency_key = $2", [targetService, creditKey]).catch(() => {});
            } else {
                const lp = await rewardsService.getLoyaltyConfig();
                const resAcc = await pool.query(
                    `INSERT INTO loyalty_accounts (user_id, available_points, total_earned, updated_at)
                     VALUES ($1, $2, $2, CURRENT_TIMESTAMP)
                     ON CONFLICT (user_id) DO UPDATE SET
                        available_points = loyalty_accounts.available_points + $2,
                        total_earned = loyalty_accounts.total_earned + $2,
                        updated_at = CURRENT_TIMESTAMP
                     RETURNING available_points`,
                    [Number(userId), pts]
                );
                await pool.query(
                    `INSERT INTO loyalty_transactions (user_id, type, points, balance_after, order_id, idempotency_key, description, expires_at, service_type)
                     VALUES ($1, 'earn', $2, $3, NULL, $4, $5, $6, $7)
                     ON CONFLICT (idempotency_key) DO NOTHING`,
                    [Number(userId), pts, resAcc.rows[0].available_points, creditKey, `Membership reward: ${offer.title}`, expiresAt, targetService]
                );
                void lp;
            }
            await pool.query(
                "UPDATE benefit_entitlements SET status = 'redeemed', remaining_uses = 0, claimed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = $1",
                [ent.id]
            );
            await pool.query(
                `INSERT INTO benefit_redemptions (entitlement_id, offer_id, user_id, service_type, redemption_type, value_amount, points_amount, status, idempotency_key, notes)
                 VALUES ($1,$2,$3,$4,'wallet_points',$5,$6,'applied',$7,$8)
                 ON CONFLICT (idempotency_key) DO NOTHING`,
                [ent.id, offer.id, Number(userId), targetService, offer.credit_points_to_wallet ? pts : 0, pts, `RED_${creditKey}`, `Auto-credited: ${offer.title}`]
            );
            await pool.query("UPDATE benefit_offers SET total_used = total_used + 1 WHERE id = $1", [offer.id]);
        } catch (ptsErr) {
            console.warn("[BENEFIT PTS GRANT WARN]", ptsErr.message);
        }
    }

    if (sendAlerts) {
        const alertKey = `NOTIF_ENT_${ent.id}_in_app`;
        let sentStatus = "sent";
        let errMsg = null;
        try {
            const notifRes = await sendNotification({
                userId: Number(userId),
                title: offer.offer_type === "wallet_points"
                    ? `MEMBERSHIP REWARD — ${offer.bonus_points} points credited!`
                    : offer.offer_type === "freebie"
                        ? `YOUR FREE GIFT — ${offer.freebie_product_name} unlocked!`
                        : `EXCLUSIVE BENEFIT — ${offer.title}`,
                message: offer.description || `Open My Membership Benefits to view and use "${offer.title}".`,
                type: "benefit_reward",
                serviceType: targetService,
                targetId: String(ent.id),
                forAdmin: false
            });
            if (notifRes && notifRes.success === false) {
                sentStatus = "failed";
                errMsg = notifRes.message || "Delivery not confirmed";
            }
        } catch (nErr) {
            sentStatus = "failed";
            errMsg = nErr.message;
        }
        await pool.query(
            `INSERT INTO benefit_notification_logs (offer_id, user_id, channel, delivery_status, error_message, idempotency_key)
             VALUES ($1,$2,'in_app',$3,$4,$5)
             ON CONFLICT (idempotency_key) DO NOTHING`,
            [offer.id, Number(userId), sentStatus, errMsg, alertKey]
        ).catch(() => {});
    }

    return { granted: true, entitlement: ent };
}

async function assignOfferToEligibleUsers(offerId, { userIdsOverride = null, admin = null, sendAlerts = false, suffix = "manual" } = {}) {
    await expireStaleRecords();
    const oRes = await pool.query("SELECT * FROM benefit_offers WHERE id = $1 LIMIT 1", [Number(offerId)]);
    const offer = oRes.rows[0];
    if (!offer) throw new Error("Offer not found.");

    let users;
    if (Array.isArray(userIdsOverride) && userIdsOverride.length > 0) {
        const cleanIds = userIdsOverride.map(Number).filter(n => !isNaN(n) && n > 0);
        const r = await pool.query("SELECT id, name, email, phone FROM users WHERE id = ANY($1::int[])", [cleanIds]);
        users = r.rows.map(u => ({ ...u, subscription_id: null }));
    } else {
        users = await resolveTargetUsers(offer);
    }

    let grantedCount = 0;
    let duplicateCount = 0;
    for (const u of users) {
        const res = await grantEntitlementForUser({
            offer,
            userId: u.id,
            subscriptionId: u.subscription_id || null,
            sourceEvent: offer.trigger_event || "manual",
            idempotencySuffix: suffix,
            sendAlerts
        });
        if (res.granted) grantedCount++;
        else if (res.duplicate) duplicateCount++;
    }

    await pool.query(
        "UPDATE benefit_offers SET targeted_count = targeted_count + $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2",
        [grantedCount, offer.id]
    );

    if (admin) {
        await rewardsService.recordAuditLog({
            adminId: admin.id,
            adminEmail: admin.email,
            module: "subscription_benefits",
            action: "assign_offer",
            reason: `Assigned offer #${offer.id} to ${grantedCount} users (${duplicateCount} already assigned)`,
            afterState: { offer_id: offer.id, grantedCount, duplicateCount }
        }).catch(() => {});
    }

    return { targeted: users.length, granted: grantedCount, duplicates: duplicateCount };
}

/* =========================================================================
   5. SUBSCRIPTION LIFECYCLE INTEGRATION
========================================================================= */
async function handleSubscriptionEvent({ event, subscription, userId }) {
    if (!isDbOnline() || !userId) return;
    await expireStaleRecords();
    const uid = Number(userId);
    const subId = subscription?.id ? String(subscription.id) : null;

    try {
        if (event === "created" || event === "renewed" || event === "reactivated") {
            const trigger = event === "created" ? "on_subscribe" : (event === "renewed" ? "on_renew" : "manual");
            const offers = await pool.query(
                `SELECT * FROM benefit_offers
                 WHERE status = 'active'
                   AND (expires_at IS NULL OR expires_at >= CURRENT_TIMESTAMP)
                   AND trigger_event = $1
                   AND service_scope IN ('daily_essentials', 'both')`,
                [trigger]
            );
            const suffix = event === "renewed"
                ? `renew_${subscription?.expiry_date || Date.now().toString().slice(0, 8)}`
                : (subId || "sub");
            for (const offer of offers.rows) {
                const plans = safeJsonArray(offer.target_plan_ids).map(Number);
                if (offer.target_type === "specific_plans" && plans.length && !plans.includes(Number(subscription?.plan_id))) {
                    continue;
                }
                await grantEntitlementForUser({
                    offer,
                    userId: uid,
                    subscriptionId: subId,
                    sourceEvent: trigger,
                    idempotencySuffix: suffix,
                    sendAlerts: true
                });
            }
            if (event === "reactivated" && subId) {
                await pool.query(
                    `UPDATE benefit_entitlements
                     SET status = 'available', updated_at = CURRENT_TIMESTAMP
                     WHERE user_id = $1 AND subscription_id = $2
                       AND status = 'revoked'
                       AND (expires_at IS NULL OR expires_at >= CURRENT_TIMESTAMP)`,
                    [uid, subId]
                );
            }
        } else if (event === "expired") {
            await pool.query(
                `UPDATE benefit_entitlements
                 SET status = 'expired', updated_at = CURRENT_TIMESTAMP
                 WHERE user_id = $1
                   AND ($2::text IS NULL OR subscription_id = $2 OR subscription_id IS NULL)
                   AND requires_active_subscription = true
                   AND offer_type <> 'wallet_points'
                   AND status IN ('available', 'partially_used')`,
                [uid, subId]
            );
        } else if (event === "cancelled") {
            await pool.query(
                `UPDATE benefit_entitlements
                 SET status = 'revoked', updated_at = CURRENT_TIMESTAMP
                 WHERE user_id = $1
                   AND ($2::text IS NULL OR subscription_id = $2)
                   AND requires_active_subscription = true
                   AND offer_type <> 'wallet_points'
                   AND status IN ('available', 'partially_used')`,
                [uid, subId]
            );
        }
    } catch (err) {
        console.warn(`[BENEFITS SUB EVENT ${event}]`, err.message);
    }
}

/* =========================================================================
   6. ORDER CHECKOUT EVALUATION, APPLICATION, DELIVERY REWARD & REVERSAL
========================================================================= */
async function evaluateBenefitsForCart({ userId, serviceType = DAILY_SERVICE, subtotal = 0, deliveryFee = 0 }) {
    if (!isDbOnline() || !userId) {
        return { is_subscriber: false, free_delivery: [], freebies: [], discounts: [], gifts: [] };
    }
    await expireStaleRecords();
    const svc = normalizeServiceType(serviceType, DAILY_SERVICE, false);
    const activeSub = await getActiveSubscriptionForUser(userId);
    const isSub = Boolean(activeSub);

    const res = await pool.query(
        `SELECT *
         FROM benefit_entitlements
         WHERE user_id = $1
           AND status IN ('available', 'partially_used')
           AND remaining_uses > 0
           AND (expires_at IS NULL OR expires_at >= CURRENT_TIMESTAMP)
           AND (service_type = $2 OR service_type = 'both')
         ORDER BY expires_at ASC NULLS LAST, id ASC`,
        [Number(userId), svc]
    );

    const free_delivery = [];
    const freebies = [];
    const discounts = [];
    const gifts = [];

    for (const e of res.rows) {
        if (e.requires_active_subscription && !isSub) continue;
        const minOk = Number(subtotal) >= Number(e.min_order_value || 0);
        let computedSaving = 0;
        if (e.offer_type === "free_delivery") computedSaving = minOk ? Number(deliveryFee || 0) : 0;
        if (e.offer_type === "exclusive_discount" && minOk) {
            computedSaving = e.discount_type === "fixed"
                ? Number(e.discount_value || 0)
                : round2((Number(subtotal) * Number(e.discount_value || 0)) / 100);
            if (Number(e.max_discount || 0) > 0) computedSaving = Math.min(computedSaving, Number(e.max_discount));
            computedSaving = Math.min(computedSaving, Number(subtotal));
        }
        const entry = { ...e, eligible_now: minOk, computed_saving: computedSaving };
        if (e.offer_type === "free_delivery") free_delivery.push(entry);
        else if (e.offer_type === "freebie") freebies.push(entry);
        else if (e.offer_type === "exclusive_discount") discounts.push(entry);
        else if (e.offer_type === "membership_gift") gifts.push(entry);
    }

    return {
        service_type: svc,
        is_subscriber: isSub,
        subscription: activeSub,
        free_delivery,
        freebies,
        discounts,
        gifts
    };
}

async function applyEntitlementsToOrder({ client, userId, orderId, serviceType, subtotal, deliveryFee, entitlementIds = [] }) {
    const cleanIds = [...new Set((entitlementIds || []).map(Number).filter(n => !isNaN(n) && n > 0))];
    if (!userId || !cleanIds.length) {
        return { freeDeliveryApplied: false, freeDeliveryEntitlementId: null, deliveryFee, discountAmount: 0, freebieItems: [], redemptionIds: [] };
    }
    const svc = normalizeServiceType(serviceType, DAILY_SERVICE, false);
    const activeSub = await getActiveSubscriptionForUser(userId, client);

    let freeDeliveryApplied = false;
    let freeDeliveryEntitlementId = null;
    let nextDeliveryFee = Number(deliveryFee || 0);
    let discountAmount = 0;
    const freebieItems = [];
    const redemptionIds = [];

    for (const entId of cleanIds) {
        const lockRes = await client.query(
            "SELECT * FROM benefit_entitlements WHERE id = $1 AND user_id = $2 FOR UPDATE",
            [entId, Number(userId)]
        );
        const ent = lockRes.rows[0];
        if (!ent) continue;
        if (!["available", "partially_used"].includes(ent.status) || Number(ent.remaining_uses) <= 0) continue;
        if (ent.expires_at && new Date(ent.expires_at) < new Date()) continue;
        if (!isServiceEligible(ent.service_type, svc)) {
            const err = new Error(`Benefit "${ent.title}" is not eligible for ${svc}.`);
            err.statusCode = 400;
            throw err;
        }
        if (ent.requires_active_subscription && !activeSub) {
            const err = new Error(`Active subscription required to redeem "${ent.title}".`);
            err.statusCode = 403;
            throw err;
        }
        if (Number(subtotal) < Number(ent.min_order_value || 0)) {
            const err = new Error(`Minimum order value of ₹${ent.min_order_value} required for "${ent.title}".`);
            err.statusCode = 400;
            throw err;
        }

        let valueAmt = 0;
        if (ent.offer_type === "free_delivery" && !freeDeliveryApplied) {
            valueAmt = nextDeliveryFee;
            nextDeliveryFee = 0;
            freeDeliveryApplied = true;
            freeDeliveryEntitlementId = ent.id;
        } else if (ent.offer_type === "exclusive_discount") {
            let d = ent.discount_type === "fixed"
                ? Number(ent.discount_value || 0)
                : round2((Number(subtotal) * Number(ent.discount_value || 0)) / 100);
            if (Number(ent.max_discount || 0) > 0) d = Math.min(d, Number(ent.max_discount));
            d = Math.min(d, Math.max(0, Number(subtotal) - discountAmount));
            valueAmt = d;
            discountAmount = round2(discountAmount + d);
        } else if (ent.offer_type === "freebie" || ent.offer_type === "membership_gift") {
            freebieItems.push({
                entitlement_id: ent.id,
                product_id: ent.freebie_product_id,
                name: ent.freebie_product_name || ent.gift_label || ent.title,
                quantity: Math.max(1, Number(ent.freebie_qty || 1)),
                is_freebie: true,
                price: 0
            });
        } else {
            continue;
        }

        const redKey = `ORD_BEN_${orderId}_E${ent.id}`;
        const redIns = await client.query(
            `INSERT INTO benefit_redemptions (
                entitlement_id, offer_id, user_id, order_id, service_type,
                redemption_type, value_amount, freebie_product_id, freebie_product_name, freebie_qty,
                status, idempotency_key, notes
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'applied',$11,$12)
            ON CONFLICT (idempotency_key) DO NOTHING
            RETURNING id`,
            [
                ent.id, ent.offer_id, Number(userId), String(orderId), svc,
                ent.offer_type, valueAmt, ent.freebie_product_id || null,
                ent.freebie_product_name || ent.gift_label || null,
                Number(ent.freebie_qty || 0), redKey,
                `Applied to order #${orderId}`
            ]
        );
        if (!redIns.rows[0]) continue;
        redemptionIds.push(redIns.rows[0].id);

        const nextRemaining = Math.max(0, Number(ent.remaining_uses) - 1);
        const nextStatus = nextRemaining === 0 ? "redeemed" : "partially_used";
        await client.query(
            `UPDATE benefit_entitlements
             SET remaining_uses = $1, status = $2, claimed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
             WHERE id = $3`,
            [nextRemaining, nextStatus, ent.id]
        );
        if (ent.offer_id) {
            await client.query("UPDATE benefit_offers SET total_used = total_used + 1 WHERE id = $1", [ent.offer_id]);
        }
    }

    return {
        freeDeliveryApplied,
        freeDeliveryEntitlementId,
        deliveryFee: nextDeliveryFee,
        discountAmount,
        freebieItems,
        redemptionIds
    };
}

async function processOrderDeliveredRewards(order) {
    if (!isDbOnline() || !order?.user_id || !order?.id) return;
    await expireStaleRecords();
    const svc = normalizeServiceType(order.service_type, DAILY_SERVICE, false);
    const activeSub = await getActiveSubscriptionForUser(order.user_id);
    const orderSubtotal = Number(order.subtotal || order.total || 0);

    try {
        const offers = await pool.query(
            `SELECT * FROM benefit_offers
             WHERE status = 'active'
               AND trigger_event = 'on_order_delivered'
               AND (expires_at IS NULL OR expires_at >= CURRENT_TIMESTAMP)
               AND (service_scope = $1 OR service_scope = 'both')`,
            [svc]
        );
        for (const offer of offers.rows) {
            if (offer.requires_active_subscription && !activeSub) continue;
            if (orderSubtotal < Number(offer.min_order_value || 0)) continue;
            await grantEntitlementForUser({
                offer,
                userId: order.user_id,
                subscriptionId: activeSub?.id || null,
                sourceEvent: "on_order_delivered",
                idempotencySuffix: `ord_${order.id}`,
                sendAlerts: true
            });
        }
    } catch (err) {
        console.warn("[BENEFITS ORDER DELIVERED WARN]", err.message);
    }
}

async function reverseBenefitsForOrder(orderId, reason = "order_cancelled") {
    if (!isDbOnline() || !orderId) return { reversed: 0 };
    try {
        const reds = await pool.query(
            "SELECT * FROM benefit_redemptions WHERE order_id = $1 AND status = 'applied'",
            [String(orderId)]
        );
        let reversed = 0;
        for (const r of reds.rows) {
            await pool.query(
                `UPDATE benefit_redemptions
                 SET status = 'reversed', reversed_at = CURRENT_TIMESTAMP, reversal_reason = $1
                 WHERE id = $2 AND status = 'applied'`,
                [String(reason), r.id]
            );
            if (r.entitlement_id) {
                await pool.query(
                    `UPDATE benefit_entitlements
                     SET remaining_uses = LEAST(max_uses, remaining_uses + 1),
                         status = CASE WHEN expires_at IS NOT NULL AND expires_at < CURRENT_TIMESTAMP THEN 'expired' ELSE 'available' END,
                         updated_at = CURRENT_TIMESTAMP
                     WHERE id = $1`,
                    [r.entitlement_id]
                );
            }
            if (r.offer_id) {
                await pool.query("UPDATE benefit_offers SET total_used = GREATEST(0, total_used - 1) WHERE id = $1", [r.offer_id]);
            }
            reversed++;
        }
        return { reversed };
    } catch (err) {
        console.warn("[BENEFITS REVERSE WARN]", err.message);
        return { reversed: 0 };
    }
}

/* =========================================================================
   7. ANNOUNCEMENTS & DELIVERY TRACKING
========================================================================= */
async function publishAnnouncement(id, admin, io = null) {
    await expireStaleRecords();
    const res = await pool.query("SELECT * FROM benefit_announcements WHERE id = $1 LIMIT 1", [Number(id)]);
    const ann = res.rows[0];
    if (!ann) throw new Error("Announcement not found.");
    if (ann.expires_at && new Date(ann.expires_at) < new Date()) {
        throw new Error("Cannot publish an expired announcement.");
    }

    const targets = await resolveTargetUsers(ann);
    const svc = ann.service_scope === "both" ? DAILY_SERVICE : ann.service_scope;
    let sent = 0;
    let failed = 0;

    for (const u of targets) {
        const key = `BANN_${ann.id}_U${u.id}_in_app`;
        const dup = await pool.query("SELECT 1 FROM benefit_notification_logs WHERE idempotency_key = $1", [key]);
        if (dup.rows.length > 0) continue;

        let deliveryStatus = "sent";
        let errMsg = null;
        try {
            const nRes = await sendNotification({
                userId: u.id,
                title: ann.title,
                message: ann.description || "",
                type: "benefit_announcement",
                serviceType: svc,
                targetId: String(ann.offer_id || ann.id),
                forAdmin: false
            });
            if (nRes && nRes.success === false) {
                deliveryStatus = "failed";
                errMsg = nRes.message || "Delivery failed";
            }
        } catch (err) {
            deliveryStatus = "failed";
            errMsg = err.message;
        }
        await pool.query(
            `INSERT INTO benefit_notification_logs (announcement_id, offer_id, user_id, channel, delivery_status, error_message, idempotency_key)
             VALUES ($1,$2,$3,'in_app',$4,$5,$6)
             ON CONFLICT (idempotency_key) DO NOTHING`,
            [ann.id, ann.offer_id || null, u.id, deliveryStatus, errMsg, key]
        );
        if (deliveryStatus === "sent") sent++;
        else failed++;
    }

    const upd = await pool.query(
        `UPDATE benefit_announcements
         SET status = 'published',
             published_at = COALESCE(published_at, CURRENT_TIMESTAMP),
             notification_sent_count = notification_sent_count + $1,
             notification_failed_count = notification_failed_count + $2,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $3
         RETURNING *`,
        [sent, failed, ann.id]
    );

    if (io) {
        io.emit("benefit:announcement", { service_scope: ann.service_scope, announcement: upd.rows[0] });
    }
    if (admin) {
        await rewardsService.recordAuditLog({
            adminId: admin.id,
            adminEmail: admin.email,
            module: "subscription_benefits",
            action: "publish_announcement",
            reason: `Published announcement #${ann.id} (sent=${sent}, failed=${failed})`,
            afterState: upd.rows[0]
        }).catch(() => {});
    }
    return { announcement: upd.rows[0], sent, failed, targeted: targets.length };
}

/* =========================================================================
   8. CUSTOMER "MY MEMBERSHIP BENEFITS" PAYLOAD
========================================================================= */
async function getCustomerMembershipBenefits(userId, serviceType = DAILY_SERVICE) {
    await expireStaleRecords();
    const svc = normalizeServiceType(serviceType, DAILY_SERVICE, false);
    const activeSub = svc === DAILY_SERVICE ? await getActiveSubscriptionForUser(userId) : null;
    const isSub = Boolean(activeSub);

    const [entsRes, redsRes, annsRes, loyaltyRes, walletRes] = await Promise.all([
        pool.query(
            `SELECT * FROM benefit_entitlements
             WHERE user_id = $1
               AND (service_type = $2 OR service_type = 'both')
             ORDER BY created_at DESC
             LIMIT 100`,
            [Number(userId), svc]
        ),
        pool.query(
            `SELECT * FROM benefit_redemptions
             WHERE user_id = $1 AND service_type = $2
             ORDER BY created_at DESC
             LIMIT 50`,
            [Number(userId), svc]
        ),
        pool.query(
            `SELECT * FROM benefit_announcements
             WHERE status = 'published'
               AND (expires_at IS NULL OR expires_at >= CURRENT_TIMESTAMP)
               AND (scheduled_at IS NULL OR scheduled_at <= CURRENT_TIMESTAMP)
               AND (service_scope = $1 OR service_scope = 'both')
             ORDER BY published_at DESC NULLS LAST, id DESC
             LIMIT 20`,
            [svc]
        ),
        pool.query("SELECT available_points, total_earned, total_redeemed FROM loyalty_accounts WHERE user_id = $1", [Number(userId)]).catch(() => ({ rows: [] })),
        pool.query("SELECT available_balance FROM wallet_accounts WHERE user_id = $1", [Number(userId)]).catch(() => ({ rows: [] }))
    ]);

    const ents = entsRes.rows;
    const activeBenefits = ents.filter(e =>
        ["available", "partially_used"].includes(e.status) &&
        (!e.requires_active_subscription || isSub)
    );
    const upcomingRewards = ents.filter(e => e.status === "available" && e.requires_active_subscription && !isSub);
    const freeDeliveriesRemaining = activeBenefits
        .filter(e => e.offer_type === "free_delivery")
        .reduce((s, e) => s + Number(e.remaining_uses || 0), 0);

    return {
        service_type: svc,
        is_subscriber: isSub,
        subscription: activeSub,
        wallet_balance: Number(walletRes.rows[0]?.available_balance || 0),
        wallet_points: Number(loyaltyRes.rows[0]?.available_points || 0),
        free_deliveries_remaining: freeDeliveriesRemaining,
        active_benefits: activeBenefits,
        freebies: activeBenefits.filter(e => e.offer_type === "freebie"),
        exclusive_discounts: activeBenefits.filter(e => e.offer_type === "exclusive_discount"),
        special_gifts: activeBenefits.filter(e => e.offer_type === "membership_gift"),
        upcoming_rewards: upcomingRewards,
        announcements: annsRes.rows,
        redemption_history: redsRes.rows,
        has_new_benefits: activeBenefits.some(e => Date.now() - Date.parse(e.created_at) < 7 * 86400000) || annsRes.rows.some(a => Date.now() - Date.parse(a.published_at || a.created_at) < 7 * 86400000)
    };
}

/* =========================================================================
   9. ADMIN ANALYTICS
========================================================================= */
async function getAnalytics({ from = null, to = null, offerType = null, planId = null, serviceType = null } = {}) {
    await expireStaleRecords();
    const conds = ["1=1"];
    const params = [];

    if (from) { params.push(from); conds.push(`created_at >= $${params.length}::timestamp`); }
    if (to) { params.push(to); conds.push(`created_at <= $${params.length}::timestamp`); }
    if (offerType && OFFER_TYPES.has(offerType)) { params.push(offerType); conds.push(`offer_type = $${params.length}`); }
    if (serviceType && serviceType !== "all") {
        const norm = normalizeScope(serviceType, null);
        if (norm) { params.push(norm); conds.push(`service_scope = $${params.length}`); }
    }
    if (planId) {
        params.push(JSON.stringify([Number(planId)]));
        conds.push(`target_plan_ids @> $${params.length}::jsonb`);
    }

    const whereOffer = conds.join(" AND ");
    const [subsRes, offersRes, entRes, redRes] = await Promise.all([
        pool.query(`SELECT COUNT(*)::int AS cnt FROM subscriptions WHERE LOWER(COALESCE(status, '')) IN ('active','confirmed','approved','running') AND (expiry_date IS NULL OR expiry_date >= CURRENT_DATE)`).catch(() => ({ rows: [{ cnt: 0 }] })),
        pool.query(`SELECT COUNT(*)::int AS total_offers, COALESCE(SUM(targeted_count),0)::int AS total_targeted FROM benefit_offers WHERE ${whereOffer}`, params),
        pool.query(`SELECT
            COUNT(*)::int AS total_entitlements,
            COUNT(*) FILTER (WHERE status = 'expired' OR (status = 'available' AND expires_at < CURRENT_TIMESTAMP))::int AS expired_unused,
            COUNT(*) FILTER (WHERE status = 'redeemed')::int AS redeemed_entitlements
            FROM benefit_entitlements`),
        pool.query(`SELECT
            COUNT(*) FILTER (WHERE status = 'applied')::int AS total_claimed,
            COALESCE(SUM(points_amount) FILTER (WHERE status = 'applied'), 0)::int AS wallet_points_distributed,
            COUNT(*) FILTER (WHERE status = 'applied' AND redemption_type = 'free_delivery')::int AS free_deliveries_redeemed,
            COALESCE(SUM(freebie_qty) FILTER (WHERE status = 'applied' AND redemption_type IN ('freebie','membership_gift')), 0)::int AS free_products_distributed
            FROM benefit_redemptions`)
    ]);

    const totalEnt = Number(entRes.rows[0]?.total_entitlements || 0);
    const totalClaimed = Number(redRes.rows[0]?.total_claimed || 0);
    return {
        total_active_subscribers: Number(subsRes.rows[0]?.cnt || 0),
        total_offers_published: Number(offersRes.rows[0]?.total_offers || 0),
        total_customers_targeted: Number(offersRes.rows[0]?.total_targeted || 0),
        wallet_points_distributed: Number(redRes.rows[0]?.wallet_points_distributed || 0),
        free_deliveries_redeemed: Number(redRes.rows[0]?.free_deliveries_redeemed || 0),
        free_products_distributed: Number(redRes.rows[0]?.free_products_distributed || 0),
        total_rewards_claimed: totalClaimed,
        redemption_rate_percent: totalEnt > 0 ? round2((Number(entRes.rows[0]?.redeemed_entitlements || 0) / totalEnt) * 100) : 0,
        expired_unused_rewards: Number(entRes.rows[0]?.expired_unused || 0)
    };
}

module.exports = {
    OFFER_TYPES,
    SERVICE_SCOPES,
    TARGET_TYPES,
    normalizeScope,
    isServiceEligible,
    expireStaleRecords,
    getActiveSubscriptionForUser,
    resolveTargetUsers,
    createOffer,
    grantEntitlementForUser,
    assignOfferToEligibleUsers,
    handleSubscriptionEvent,
    evaluateBenefitsForCart,
    applyEntitlementsToOrder,
    processOrderDeliveredRewards,
    reverseBenefitsForOrder,
    publishAnnouncement,
    getCustomerMembershipBenefits,
    getAnalytics
};
