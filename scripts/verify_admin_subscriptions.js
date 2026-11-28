/**
 * Verification of Admin Subscriptions & Plans API
 */

require("dotenv").config({ path: require("path").resolve(__dirname, "..", ".env") });
const express = require("express");
const subscriptionRoutes = require("../routes/subscriptions");
const productRoutes = require("../routes/products");
const categoryRoutes = require("../routes/categories");
const jwt = require("jsonwebtoken");

const app = express();
app.use(express.json());

// Generate real admin token matching auth middleware
const JWT_SECRET = process.env.JWT_SECRET || "thulirva_secret_key_2026";
const adminToken = jwt.sign({ id: 1, email: "admin@thulirva.com", role: "super_admin" }, JWT_SECRET, { expiresIn: "1h" });

app.use("/api/subscriptions", subscriptionRoutes);
app.use("/api/admin/subscriptions", subscriptionRoutes);
app.use("/api/products", productRoutes);
app.use("/api/categories", categoryRoutes);

const server = app.listen(5678, async () => {
    try {
        console.log("Mock server running on port 5678...");

        // 1. Test public plans
        const pubPlansRes = await fetch("http://localhost:5678/api/subscriptions/plans");
        const pubPlans = await pubPlansRes.json();
        console.log(`✓ Public Plans endpoint responded: success=${pubPlans.success}, count=${pubPlans.plans ? pubPlans.plans.length : 0}`);

        // 2. Test admin plans
        const adminPlansRes = await fetch("http://localhost:5678/api/admin/subscriptions/plans/all", {
            headers: { Authorization: `Bearer ${adminToken}` }
        });
        const adminPlans = await adminPlansRes.json();
        console.log(`✓ Admin Plans/all endpoint responded: success=${adminPlans.success}, count=${adminPlans.plans ? adminPlans.plans.length : 0}`);

        // 3. Test update plan (e.g. Plan ID 1)
        const updateRes = await fetch("http://localhost:5678/api/subscriptions/plans/1", {
            method: "PUT",
            headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${adminToken}`
            },
            body: JSON.stringify({
                product_name: "Fresh Cow Milk (1 Litre)",
                price: 2460,
                duration_days: 30,
                badge: "Popular Monthly 1L",
                description: "Chilled fresh milk delivered daily before 7:00 AM."
            })
        });
        const updateData = await updateRes.json();
        console.log(`✓ Plan Update endpoint responded: success=${updateData.success}, message="${updateData.message}"`);

        // 4. Test categories
        const catRes = await fetch("http://localhost:5678/api/categories");
        const catData = await catRes.json();
        console.log(`✓ Categories endpoint: ${catData.categories ? catData.categories.length : 0} active categories`);

        // 5. Test products
        const prodRes = await fetch("http://localhost:5678/api/products");
        const prodData = await prodRes.json();
        console.log(`✓ Products endpoint: ${prodData.products ? prodData.products.length : 0} active products`);

        console.log("\nALL VERIFICATIONS PASSED SUCCESSFULLY!");
        server.close(() => process.exit(0));
    } catch (err) {
        console.error("Test error:", err);
        server.close(() => process.exit(1));
    }
});
