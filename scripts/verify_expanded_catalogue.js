/**
 * THULIRVA - Comprehensive Catalogue & Mixed-Cart Integration Test
 */

const fs = require("fs");
const path = require("path");

const DATA_DIR = path.resolve(__dirname, "..", "data");
const ASSETS_DIR = path.resolve(__dirname, "..", "..", "website", "website", "assets", "images", "products");

function runTests() {
    console.log("=================================================================");
    console.log("RUNNING THULIRVA CATALOGUE & MIXED-CART INTEGRATION TEST SUITE");
    console.log("=================================================================\n");

    let totalPassed = 0;
    let totalFailed = 0;

    function assert(condition, testName, details = "") {
        if (condition) {
            console.log(`  ✓ PASS: ${testName}`);
            totalPassed++;
        } else {
            console.error(`  ✗ FAIL: ${testName} ${details ? "(" + details + ")" : ""}`);
            totalFailed++;
        }
    }

    // 1. Categories Validation
    console.log("[TEST GROUP 1: CATEGORIES]");
    const catFile = path.join(DATA_DIR, "categories.json");
    assert(fs.existsSync(catFile), "categories.json exists on disk");
    const categories = JSON.parse(fs.readFileSync(catFile, "utf-8"));
    const activeCats = categories.filter(c => c.is_active !== false);
    assert(activeCats.length === 7, `Expected 7 active categories, got ${activeCats.length}`);

    const expectedCatNames = [
        "Milk",
        "Ghee",
        "Vegetables",
        "Leafy Greens",
        "Fresh Fruits",
        "Groceries",
        "Daily Essentials"
    ];
    for (const name of expectedCatNames) {
        const found = activeCats.find(c => c.name.toLowerCase() === name.toLowerCase());
        assert(Boolean(found), `Active category exists: "${name}"`);
    }

    // 2. Products Validation
    console.log("\n[TEST GROUP 2: PRODUCTS]");
    const prodFile = path.join(DATA_DIR, "products.json");
    assert(fs.existsSync(prodFile), "products.json exists on disk");
    const products = JSON.parse(fs.readFileSync(prodFile, "utf-8"));
    const activeProds = products.filter(p => p.status === "active");
    assert(activeProds.length === 105, `Expected 105 active products, got ${activeProds.length}`);

    // Category product counts
    const counts = {};
    for (const p of activeProds) {
        counts[p.category] = (counts[p.category] || 0) + 1;
    }
    console.log("  Active product counts per category:", counts);
    assert(counts["Milk"] === 2, "Milk has 2 active products (500ml, 1L)");
    assert(counts["Ghee"] === 1, "Ghee has 1 active product (1L)");
    assert(counts["Vegetables"] === 35, "Vegetables has 35 active products");
    assert(counts["Leafy Greens"] === 14, "Leafy Greens has 14 active products");
    assert(counts["Fresh Fruits"] === 18, "Fresh Fruits has 18 active products");
    assert(counts["Groceries"] === 25, "Groceries has 25 active products");
    assert(counts["Daily Essentials"] === 10, "Daily Essentials has 10 active products");

    // 3. Unique SKUs
    console.log("\n[TEST GROUP 3: UNIQUE SKUS]");
    const skus = new Set();
    let duplicateSkus = [];
    for (const p of activeProds) {
        if (p.sku) {
            if (skus.has(p.sku)) {
                duplicateSkus.push(p.sku);
            }
            skus.add(p.sku);
        }
    }
    assert(duplicateSkus.length === 0, "All product SKUs are unique", `Duplicates: ${duplicateSkus.join(", ")}`);
    assert(skus.size >= 102, `At least 102 unique SKUs registered, found: ${skus.size}`);

    // 4. Visual Image Assets Integrity
    console.log("\n[TEST GROUP 4: IMAGE ASSETS ACCESSIBILITY]");
    let missingImages = [];
    let emptyImages = [];
    for (const p of activeProds) {
        if (!p.image) {
            missingImages.push(`${p.name} (no image field)`);
            continue;
        }
        const relPath = p.image.replace(/^\/+/, "");
        const filePath = path.resolve(__dirname, "..", "..", "website", "website", relPath);
        if (!fs.existsSync(filePath)) {
            missingImages.push(`${p.name} -> ${p.image}`);
        } else {
            const stat = fs.statSync(filePath);
            if (stat.size === 0) {
                emptyImages.push(`${p.name} -> ${p.image} (0 bytes)`);
            }
        }
    }
    assert(missingImages.length === 0, "All active product images exist on disk", missingImages.slice(0, 3).join("; "));
    assert(emptyImages.length === 0, "All active product image files are non-empty", emptyImages.slice(0, 3).join("; "));

    // 5. Mixed-Cart Calculation & Pricing Validation
    console.log("\n[TEST GROUP 5: MIXED-CART CHECKOUT TEST]");
    // Build a realistic cart combining items across categories
    const testCart = [
        { id: 2, quantity: 2, expectedUnitPrice: 82 },     // Milk (1 Litre) x 2 = ₹164
        { id: 3, quantity: 1, expectedUnitPrice: 1200 },   // Ghee (1 Litre) x 1 = ₹1200
        { id: 13, quantity: 3, expectedUnitPrice: 40 },    // Tomato (1 kg) x 3 = ₹120
        { id: 48, quantity: 2, expectedUnitPrice: 15 },    // Arai Keerai (1 bunch) x 2 = ₹30
        { id: 62, quantity: 2, expectedUnitPrice: 50 },    // Banana (1 kg) x 2 = ₹100
        { id: 63, quantity: 1, expectedUnitPrice: 180 },   // Apple (1 kg) x 1 = ₹180
        { id: 80, quantity: 1, expectedUnitPrice: 70 },    // Rice (1 kg) x 1 = ₹70
        { id: 105, quantity: 2, expectedUnitPrice: 40 }    // Bread (1 pack) x 2 = ₹80
    ];

    let calculatedSubtotal = 0;
    let priceMatches = true;

    for (const cartItem of testCart) {
        const prod = activeProds.find(p => p.id === cartItem.id);
        if (!prod) {
            console.error(`Product ID ${cartItem.id} not found in active products!`);
            priceMatches = false;
            break;
        }
        if (Number(prod.price) !== cartItem.expectedUnitPrice) {
            console.error(`Price mismatch for ${prod.name}: expected ₹${cartItem.expectedUnitPrice}, got ₹${prod.price}`);
            priceMatches = false;
        }
        calculatedSubtotal += Number(prod.price) * cartItem.quantity;
    }

    const expectedSubtotal = (82 * 2) + (1200 * 1) + (40 * 3) + (15 * 2) + (50 * 2) + (180 * 1) + (70 * 1) + (40 * 2);
    // 164 + 1200 + 120 + 30 + 100 + 180 + 70 + 80 = 1944
    assert(priceMatches, "Cart items authoritative pricing matches specifications");
    assert(calculatedSubtotal === expectedSubtotal, `Mixed cart subtotal ₹${calculatedSubtotal} matches expected ₹${expectedSubtotal}`);

    console.log("\n=================================================================");
    console.log(`TEST SUMMARY: ${totalPassed} PASSED, ${totalFailed} FAILED`);
    console.log("=================================================================\n");

    if (totalFailed > 0) {
        process.exit(1);
    }
}

runTests();
