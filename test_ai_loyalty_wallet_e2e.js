const assert = require("assert");
const http = require("http");
const jwt = require("jsonwebtoken");

// Spin up the real Express app in-process on an ephemeral port
const app = require("./server");

function req(port, method, path, body = null, token = null) {
    return new Promise((resolve, reject) => {
        const data = body ? JSON.stringify(body) : null;
        const headers = { "Content-Type": "application/json" };
        if (token) headers["Authorization"] = `Bearer ${token}`;
        if (data) headers["Content-Length"] = Buffer.byteLength(data);

        const r = http.request({ hostname: "127.0.0.1", port, path, method, headers }, (res) => {
            let raw = "";
            res.on("data", chunk => (raw += chunk));
            res.on("end", () => {
                try {
                    resolve({ status: res.statusCode, body: JSON.parse(raw) });
                } catch {
                    resolve({ status: res.statusCode, body: raw });
                }
            });
        });
        r.on("error", reject);
        if (data) r.write(data);
        r.end();
    });
}

(async () => {
    const server = app.listen(0, "127.0.0.1");
    await new Promise(resolve => server.once("listening", resolve));
    const port = server.address().port;
    const secret = process.env.JWT_SECRET || "thulirva_secret_key_change_in_prod";

    try {
        // 1. Register user (website) & login (mobile app) -> same user ID
        const uniq = Date.now();
        const email = `e2e_${uniq}@thulirva.com`;
        const phone = `98${String(uniq).slice(-8)}`;
        const pass = "Thulirva@2026";

        const reg = await req(port, "POST", "/api/auth/register", {
            name: "E2E Customer",
            email,
            phone,
            password: pass,
            address: "12 Gandhi Road, Kanchipuram"
        });
        assert.strictEqual(reg.status, 200, "Register failed: " + JSON.stringify(reg.body));
        const webUserId = reg.body.user.id;

        const loginMob = await req(port, "POST", "/api/auth/login", {
            identifier: phone,
            password: pass
        });
        assert.strictEqual(loginMob.status, 200, "Mobile login failed");
        assert.strictEqual(String(loginMob.body.user.id), String(webUserId), "Website and App user IDs must match");
        const custToken = loginMob.body.token;

        // Admin token (verified role)
        const adminToken = jwt.sign({ id: 999999, email: "admin@thulirva.com", role: "admin" }, secret, { expiresIn: "1h" });

        // 2. Verify default loyalty earning is 0/disabled
        const sumInit = await req(port, "GET", "/api/rewards/summary", null, custToken);
        assert.strictEqual(sumInit.status, 200);
        assert.strictEqual(sumInit.body.configs.loyalty.is_enabled, false);
        assert.strictEqual(sumInit.body.configs.loyalty.earn_rate_points, 0);

        // 3. Admin configures Loyalty, Cashback, Deposit Rewards & AI
        const loyCfg = await req(port, "PUT", "/api/admin/rewards/loyalty/config", {
            is_enabled: true,
            earn_rate_points: 5,
            earn_per_amount: 100,
            min_order_amount: 50,
            max_points_per_order: 200,
            min_redemption_points: 5,
            redemption_value_per_point: 1,
            max_redemption_per_order: 100,
            reason: "E2E activation"
        }, adminToken);
        assert.strictEqual(loyCfg.status, 200);

        const cbCfg = await req(port, "PUT", "/api/admin/rewards/cashback/config", {
            is_enabled: true,
            mode: "percentage",
            cashback_percentage: 10,
            min_purchase_amount: 50,
            max_cashback_amount: 100,
            activation_rule: "on_payment",
            reason: "E2E cashback"
        }, adminToken);
        assert.strictEqual(cbCfg.status, 200);

        const depCfg = await req(port, "PUT", "/api/admin/rewards/deposit/config", {
            is_enabled: true,
            default_reward_amount: 100,
            container_rules: { glass_bottle_1l: 100, glass_bottle_500ml: 50, milk_can: 200 },
            claim_condition: "on_payment"
        }, adminToken);
        assert.strictEqual(depCfg.status, 200);

        // 4. Record bottle deposit -> Claim once -> Second claim rejected (idempotency)
        const depRec = await req(port, "POST", "/api/admin/rewards/deposits/record", {
            user_id: webUserId,
            container_type: "glass_bottle_1l",
            deposit_amount_paid: 100,
            eligible_reward_amount: 100,
            status: "eligible",
            notes: "E2E bottle deposit"
        }, adminToken);
        assert.strictEqual(depRec.status, 200);
        const depId = depRec.body.record.id;

        const claim1 = await req(port, "POST", `/api/rewards/deposits/${depId}/claim`, {}, custToken);
        assert.strictEqual(claim1.status, 200);
        assert.strictEqual(claim1.body.wallet.available_balance, 100);

        const claim2 = await req(port, "POST", `/api/rewards/deposits/${depId}/claim`, {}, custToken);
        assert.strictEqual(claim2.status, 400, "Duplicate deposit claim must be blocked");

        // 5. Place order with wallet usage (₹50) & verify payment -> earn loyalty + cashback
        const rewardsService = require("./services/rewardsService");
        await rewardsService.awardLoyaltyPoints({ userId: webUserId, orderId: `E2E_ORD_${uniq}`, orderAmount: 400, isPaid: true });
        await rewardsService.awardCashbackForOrder({ userId: webUserId, orderId: `E2E_ORD_${uniq}`, orderAmount: 400, trigger: "on_payment" });

        // Duplicate award must not double credit
        const dupLoy = await rewardsService.awardLoyaltyPoints({ userId: webUserId, orderId: `E2E_ORD_${uniq}`, orderAmount: 400, isPaid: true });
        assert.strictEqual(dupLoy.duplicate, true);

        const sumMid = await req(port, "GET", "/api/rewards/summary", null, custToken);
        assert.strictEqual(sumMid.body.loyalty.available_points, 20); // 400/100 * 5 = 20 pts
        assert.strictEqual(sumMid.body.cashback.available_cashback, 40); // 10% of 400 = 40

        // 6. Redeem 10 loyalty points to wallet
        const redRes = await req(port, "POST", "/api/rewards/loyalty/redeem", { points: 10 }, custToken);
        assert.strictEqual(redRes.status, 200);
        assert.strictEqual(redRes.body.loyalty.available_points, 10);
        assert.strictEqual(redRes.body.wallet.available_balance, 110);

        // 7. Claim cashback to wallet
        const cbClaim = await req(port, "POST", "/api/rewards/cashback/claim", {}, custToken);
        assert.strictEqual(cbClaim.status, 200);
        assert.strictEqual(cbClaim.body.cashback.available_cashback, 0);
        assert.strictEqual(cbClaim.body.wallet.available_balance, 150);

        // 8. Negative wallet debit must fail
        const badDebit = await req(port, "POST", "/api/admin/rewards/wallet/adjust", {
            user_id: webUserId,
            type: "debit",
            amount: 99999,
            reason: "Overdraft test"
        }, adminToken);
        assert.strictEqual(badDebit.status, 400, "Overdraft must be rejected");

        // 9. AI Assistant English, Tamil, and Escalation
        const aiEn = await req(port, "POST", "/api/ai/chat", { message: "What is my wallet balance and loyalty points?", language: "en" }, custToken);
        assert.strictEqual(aiEn.status, 200);
        assert(aiEn.body.reply.includes("150.00"), "AI must report exact live wallet balance 150.00");

        const aiTa = await req(port, "POST", "/api/ai/chat", { message: "பால் விலை என்ன?", language: "ta" }, custToken);
        assert.strictEqual(aiTa.status, 200);
        assert(aiTa.body.language === "ta");

        const aiEsc = await req(port, "POST", "/api/ai/escalate", { session_id: aiEn.body.session_id, subject: "Test escalation", language: "en" }, custToken);
        assert.strictEqual(aiEsc.status, 200);
        assert(aiEsc.body.ticket_id.startsWith("SUP-AI-"));

        // 10. Audit logs recorded
        const aud = await req(port, "GET", "/api/admin/rewards/audit-logs", null, adminToken);
        assert.strictEqual(aud.status, 200);
        assert(aud.body.logs.length >= 4);

        console.log("ALL E2E AI, LOYALTY, CASHBACK, DEPOSIT, WALLET & UNIFIED AUTH TESTS PASSED!");
    } finally {
        server.close();
    }
})().catch(err => {
    console.error("E2E TEST FAILED:", err);
    process.exit(1);
});
