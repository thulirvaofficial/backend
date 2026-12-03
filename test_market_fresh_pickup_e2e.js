const assert = require("assert");
const http = require("http");
const jwt = require("jsonwebtoken");
const app = require("./server");

function req(port, method, path, body = null, token = null) {
    return new Promise((resolve, reject) => {
        const data = body ? JSON.stringify(body) : null;
        const headers = { "Content-Type": "application/json" };
        if (token) headers["Authorization"] = `Bearer ${token}`;
        if (data) headers["Content-Length"] = Buffer.byteLength(data);
        const r = http.request({ hostname: "127.0.0.1", port, path, method, headers }, (res) => {
            let raw = "";
            res.on("data", c => (raw += c));
            res.on("end", () => {
                try { resolve({ status: res.statusCode, body: JSON.parse(raw) }); }
                catch { resolve({ status: res.statusCode, body: raw }); }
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
    const adminToken = jwt.sign({ id: 999999, email: "admin@thulirva.com", role: "admin" }, secret, { expiresIn: "1h" });

    let createdProdId = null;
    try {
        // 1. Admin enables Market Fresh -> visible in /api/categories
        const on1 = await req(port, "PUT", "/api/pickup/market-fresh/toggle", { is_active: true }, adminToken);
        assert.strictEqual(on1.status, 200);
        const catsOn = await req(port, "GET", "/api/categories");
        assert(catsOn.body.categories.some(c => c.name === "Market Fresh"), "Market Fresh must be visible when ON");

        // 2 & 3. Admin adds dynamic Market Fresh vegetable
        const addProd = await req(port, "POST", "/api/products", {
            name: "E2E Organic Tomato",
            category: "Market Fresh",
            category_id: 13,
            price: 40,
            weight: "1 kg",
            stock: 25,
            status: "active",
            description: "Fresh farm tomatoes"
        }, adminToken);
        assert.strictEqual(addProd.status, 200, "Add product failed: " + JSON.stringify(addProd.body));
        createdProdId = addProd.body.product.id;

        const mfProds = await req(port, "GET", "/api/products?category=Market%20Fresh");
        assert(mfProds.body.products.some(p => p.id === createdProdId), "Added vegetable must appear dynamically");

        // 4. Admin updates price -> reflected dynamically
        const updProd = await req(port, "PUT", `/api/products/${createdProdId}`, { price: 48 }, adminToken);
        assert.strictEqual(updProd.status, 200);
        const mfProds2 = await req(port, "GET", "/api/products?category=Market%20Fresh");
        const found = mfProds2.body.products.find(p => p.id === createdProdId);
        assert.strictEqual(Number(found.price), 48, "Updated price must reflect immediately");

        // 2b. Admin disables Market Fresh -> hidden from categories, hidden from products, blocked in new orders
        const off1 = await req(port, "PUT", "/api/pickup/market-fresh/toggle", { is_active: false }, adminToken);
        assert.strictEqual(off1.status, 200);
        const catsOff = await req(port, "GET", "/api/categories");
        assert(!catsOff.body.categories.some(c => c.name === "Market Fresh"), "Market Fresh must be hidden when OFF");
        const prodsOff = await req(port, "GET", "/api/products");
        assert(!prodsOff.body.products.some(p => p.id === createdProdId), "Market Fresh products must be hidden when OFF");

        const blockedOrd = await req(port, "POST", "/api/orders", {
            customer_name: "Test Buyer",
            customer_phone: "9876543210",
            order_type: "pickup",
            is_pickup: true,
            is_prepaid_pickup: true,
            payment_method: "UPI QR",
            transaction_id: `TXN_BLK_${Date.now()}`,
            items: [{ id: createdProdId, product_id: createdProdId, name: "E2E Organic Tomato", price: 48, quantity: 1 }]
        });
        assert.strictEqual(blockedOrd.status, 400, "Order for disabled Market Fresh must be rejected");

        // Re-enable Market Fresh for pickup order flow
        await req(port, "PUT", "/api/pickup/market-fresh/toggle", { is_active: true }, adminToken);

        // 5. COD rejected for prepaid pickup; prepaid UPI succeeds
        const codBlocked = await req(port, "POST", "/api/orders", {
            customer_name: "Test Buyer",
            customer_phone: "9876543210",
            order_type: "pickup",
            is_pickup: true,
            is_prepaid_pickup: true,
            payment_method: "Cash on Delivery (COD)",
            items: [{ id: createdProdId, product_id: createdProdId, name: "E2E Organic Tomato", price: 48, quantity: 1 }]
        });
        assert.strictEqual(codBlocked.status, 400, "COD must be rejected for prepaid pickup");

        const ord1 = await req(port, "POST", "/api/orders", {
            customer_name: "Test Buyer",
            customer_phone: "9876543210",
            customer_email: "buyer@thulirva.com",
            order_type: "pickup",
            is_pickup: true,
            is_prepaid_pickup: true,
            payment_method: "UPI QR",
            transaction_id: `UPI_MF_${Date.now()}`,
            items: [{ id: createdProdId, product_id: createdProdId, name: "E2E Organic Tomato", price: 48, quantity: 2 }]
        });
        assert.strictEqual(ord1.status, 200, "Prepaid pickup order failed: " + JSON.stringify(ord1.body));
        const ordId = ord1.body.order.id;

        // 10. Unpaid order collection rejected
        const colUnpaid = await req(port, "POST", "/api/pickup/collect", { order_id: ordId }, adminToken);
        assert.strictEqual(colUnpaid.status, 400, "Unpaid order collection must be rejected");

        // 6. Verify payment -> unique Pickup ID generated
        const verPay = await req(port, "PUT", `/api/orders/${ordId}/verify-payment`, {}, adminToken);
        assert.strictEqual(verPay.status, 200);
        const pickupId = verPay.body.order.pickup_id;
        assert(pickupId && pickupId.startsWith("PKP-"), "Unique PKP- pickup_id must be generated");

        // 7. Staff verifies Pickup ID
        const verPkp = await req(port, "GET", `/api/pickup/verify/${pickupId}`, null, adminToken);
        assert.strictEqual(verPkp.status, 200);
        assert.strictEqual(verPkp.body.can_collect, true);

        // 8. Staff confirms collection -> Collected
        const col1 = await req(port, "POST", "/api/pickup/collect", { pickup_id: pickupId }, adminToken);
        assert.strictEqual(col1.status, 200);
        assert.strictEqual(col1.body.order.order_status, "collected");
        assert(col1.body.order.pickup_collected_staff_id, "Staff ID must be recorded");

        // 9. Duplicate collection rejected
        const colDup = await req(port, "POST", "/api/pickup/collect", { pickup_id: pickupId }, adminToken);
        assert.strictEqual(colDup.status, 409, "Duplicate collection must be rejected");

        // 11. Cancelled pickup order collection rejected
        const ord2 = await req(port, "POST", "/api/orders", {
            customer_name: "Cancel Buyer",
            customer_phone: "9876543211",
            order_type: "pickup",
            is_pickup: true,
            is_prepaid_pickup: true,
            payment_method: "UPI QR",
            transaction_id: `UPI_CAN_${Date.now()}`,
            items: [{ id: createdProdId, product_id: createdProdId, name: "E2E Organic Tomato", price: 48, quantity: 1 }]
        });
        const ord2Id = ord2.body.order.id;
        await req(port, "PUT", `/api/orders/${ord2Id}/verify-payment`, {}, adminToken);
        await req(port, "PUT", `/api/orders/${ord2Id}/cancel`, { reason: "Customer cancelled" }, adminToken);
        const colCan = await req(port, "POST", "/api/pickup/collect", { order_id: ord2Id }, adminToken);
        assert.strictEqual(colCan.status, 400, "Cancelled order collection must be rejected");

        // 12. Existing dairy products continue working
        const allProds = await req(port, "GET", "/api/products");
        assert(allProds.body.products.some(p => (p.category || "").toLowerCase() === "milk"), "Existing dairy products must remain active");

        console.log("ALL 12 MARKET FRESH & PREPAID PICKUP E2E SCENARIOS PASSED!");
    } finally {
        if (createdProdId) {
            await req(port, "DELETE", `/api/products/${createdProdId}`, null, adminToken).catch(() => {});
        }
        server.close();
    }
})().catch(err => {
    console.error("E2E TEST FAILED:", err);
    process.exit(1);
});

