const assert = require("assert");
const vegPosService = require("./services/vegPosService");

async function runTests() {
    console.log("=== STARTING VEGETABLE POS BACKEND TESTS ===");

    // Test 1: Smart Weight Calculation
    console.log("\n[TEST 1] Testing Smart Weight Interpretation Rules...");
    const testCases = [
        { input: 100, expectedUnit: "g", expectedKg: 0.1, expectedGrams: 100 },
        { input: 250, expectedUnit: "g", expectedKg: 0.25, expectedGrams: 250 },
        { input: 300, expectedUnit: "g", expectedKg: 0.3, expectedGrams: 300 },
        { input: 500, expectedUnit: "g", expectedKg: 0.5, expectedGrams: 500 },
        { input: 750, expectedUnit: "g", expectedKg: 0.75, expectedGrams: 750 },
        { input: 999, expectedUnit: "g", expectedKg: 0.999, expectedGrams: 999 },
        { input: 1, expectedUnit: "kg", expectedKg: 1.0, expectedGrams: 1000 },
        { input: 2, expectedUnit: "kg", expectedKg: 2.0, expectedGrams: 2000 },
        { input: 5, expectedUnit: "kg", expectedKg: 5.0, expectedGrams: 5000 },
        { input: 10, expectedUnit: "kg", expectedKg: 10.0, expectedGrams: 10000 },
        { input: 25, expectedUnit: "kg", expectedKg: 25.0, expectedGrams: 25000 },
        { input: "1.5", expectedUnit: "kg", expectedKg: 1.5, expectedGrams: 1500 },
        { input: "1.25", expectedUnit: "kg", expectedKg: 1.25, expectedGrams: 1250 },
        { input: "1.700", expectedUnit: "kg", expectedKg: 1.7, expectedGrams: 1700 },
        { input: "2.250", expectedUnit: "kg", expectedKg: 2.25, expectedGrams: 2250 },
        { input: "3.5", expectedUnit: "kg", expectedKg: 3.5, expectedGrams: 3500 },
        { input: "10.5", expectedUnit: "kg", expectedKg: 10.5, expectedGrams: 10500 }
    ];

    for (const tc of testCases) {
        const res = vegPosService.interpretSmartWeight(tc.input, "weight");
        assert.strictEqual(res.isValid, true, `Input ${tc.input} should be valid`);
        assert.strictEqual(res.detectedUnit, tc.expectedUnit, `Input ${tc.input} detected unit mismatch`);
        assert.strictEqual(res.normalizedKg, tc.expectedKg, `Input ${tc.input} normalizedKg mismatch`);
        assert.strictEqual(res.weightInGrams, tc.expectedGrams, `Input ${tc.input} weightInGrams mismatch`);
        console.log(`  ✓ Input ${tc.input} -> ${res.displayString} (${res.normalizedKg} kg)`);
    }

    // Test 2: Pricing Calculations
    console.log("\n[TEST 2] Testing Pricing Calculations...");
    // Tomato ₹40/kg × 300g = ₹12.00
    const amt1 = vegPosService.calculateItemAmount(40.0, 0.3);
    assert.strictEqual(amt1, 12.0, "Tomato 300g @ 40/kg must equal 12.00");
    console.log(`  ✓ Tomato: 40 * 0.300 = ₹${amt1.toFixed(2)}`);

    // Carrot ₹60/kg × 1.5kg = ₹90.00
    const amt2 = vegPosService.calculateItemAmount(60.0, 1.5);
    assert.strictEqual(amt2, 90.0, "Carrot 1.5kg @ 60/kg must equal 90.00");
    console.log(`  ✓ Carrot: 60 * 1.500 = ₹${amt2.toFixed(2)}`);

    // Small Onion ₹85/kg × 250g = ₹21.25
    const amt3 = vegPosService.calculateItemAmount(85.0, 0.25);
    assert.strictEqual(amt3, 21.25, "Small Onion 250g @ 85/kg must equal 21.25");
    console.log(`  ✓ Small Onion: 85 * 0.250 = ₹${amt3.toFixed(2)}`);

    // Test 3: Categories & Products Retrieval
    console.log("\n[TEST 3] Testing Categories & Products...");
    const categories = await vegPosService.getCategories();
    assert.ok(categories.length >= 5, "Must have at least 5 categories");
    console.log(`  ✓ Loaded ${categories.length} categories`);

    const products = await vegPosService.getProducts();
    assert.ok(products.length >= 20, "Must have at least 20 default vegetables");
    console.log(`  ✓ Loaded ${products.length} vegetables with English & Tamil names`);

    // Search by Tamil name
    const thakkali = await vegPosService.getProducts({ search: "தக்காளி" });
    assert.ok(thakkali.length > 0, "Should find tomato using Tamil name");
    console.log(`  ✓ Search 'தக்காளி' found: ${thakkali[0].name_en} (${thakkali[0].name_ta})`);

    // Test 4: Bill Creation & Snapshots
    console.log("\n[TEST 4] Testing Bill Creation & Stock Deduction...");
    const initialTomato = await vegPosService.getProductById("veg_tom_01");
    const initialStock = initialTomato.stock_qty;

    const sampleBillData = {
        device_id: "POS-TEST-1",
        cashier_name: "Test Cashier",
        payment_method: "cash",
        amount_received: 100.0,
        items: [
            {
                product_id: "veg_tom_01",
                name_en: "Tomato",
                name_ta: "தக்காளி",
                input_value: "300", // 300g
                unit: "kg",
                unit_type: "weight",
                price_per_unit: 40.0
            },
            {
                product_id: "veg_oni_01",
                name_en: "Onion",
                name_ta: "வெங்காயம்",
                input_value: "1.5", // 1.5kg
                unit: "kg",
                unit_type: "weight",
                price_per_unit: 45.0
            }
        ]
    };

    // Expected:
    // Tomato: 40 * 0.3 = 12.0
    // Onion: 45 * 1.5 = 67.5
    // Subtotal: 79.5
    // Received: 100.0 -> Change: 20.5
    const billRes = await vegPosService.createBill(sampleBillData);
    assert.strictEqual(billRes.success, true, "Bill creation must succeed");
    const bill = billRes.bill;
    assert.strictEqual(bill.subtotal, 79.5, "Subtotal must be 79.5");
    assert.strictEqual(bill.grand_total, 79.5, "Grand total must be 79.5");
    assert.strictEqual(bill.change_returned, 20.5, "Change returned must be 20.5");
    assert.ok(bill.bill_number.startsWith("VEG-"), "Bill number format must start with VEG-");
    console.log(`  ✓ Bill Created: ${bill.bill_number} | Total: ₹${bill.grand_total} | Change: ₹${bill.change_returned}`);

    // Verify stock deduction
    const updatedTomato = await vegPosService.getProductById("veg_tom_01");
    assert.strictEqual(
        Math.round((initialStock - updatedTomato.stock_qty) * 1000) / 1000,
        0.3,
        "Stock should decrease by 0.3 kg"
    );
    console.log(`  ✓ Stock verified: Tomato was ${initialStock} kg -> now ${updatedTomato.stock_qty} kg`);

    // Test 5: Bill Cancellation & Stock Restoration
    console.log("\n[TEST 5] Testing Bill Cancellation & Stock Restoration...");
    const cancelRes = await vegPosService.cancelBill(bill.id, "Customer returned items", "admin_tester");
    assert.strictEqual(cancelRes.status, "cancelled", "Bill status must be cancelled");
    const restoredTomato = await vegPosService.getProductById("veg_tom_01");
    assert.strictEqual(restoredTomato.stock_qty, initialStock, "Stock must be fully restored upon cancellation");
    console.log(`  ✓ Bill cancelled: Stock restored to ${restoredTomato.stock_qty} kg`);

    // Test 6: Offline Batch Sync
    console.log("\n[TEST 6] Testing Offline Batch Sync & Deduplication...");
    const offlineBatch = [
        {
            offline_id: "OFFLINE_001",
            device_id: "DEV-TAB-1",
            cashier_name: "Counter 2",
            payment_method: "upi",
            items: [
                {
                    product_id: "veg_pot_01",
                    input_value: "2",
                    unit: "kg",
                    price_per_unit: 38.0
                }
            ]
        }
    ];

    const syncRes1 = await vegPosService.syncOfflineBills(offlineBatch, "DEV-TAB-1");
    assert.strictEqual(syncRes1.synced, 1, "Should sync 1 bill");
    console.log(`  ✓ First sync uploaded: ${syncRes1.synced} bill`);

    // Re-sync same batch (should be skipped as duplicate)
    const syncRes2 = await vegPosService.syncOfflineBills(offlineBatch, "DEV-TAB-1");
    assert.strictEqual(syncRes2.skipped, 1, "Duplicate offline bill should be skipped");
    console.log(`  ✓ Second sync skipped duplicate: ${syncRes2.skipped} bill`);

    // Test 7: Reports & Dashboard Summary
    console.log("\n[TEST 7] Testing Dashboard Summary & Sales Reports...");
    const summary = await vegPosService.getDashboardSummary();
    assert.ok(summary.total_bills >= 1, "Must have recorded bills");
    console.log(`  ✓ Dashboard: ${summary.total_bills} bills today, ₹${summary.total_revenue} revenue, UPI: ₹${summary.upi_sales}`);

    // Test 8: Admin Authentication & PIN Verification
    console.log("\n[TEST 8] Testing Admin PIN & POS Authentication...");
    const isPinOk = await vegPosService.verifyAdminPin("1412");
    assert.strictEqual(isPinOk, true, "PIN 1412 must verify as valid admin");
    const isBadPin = await vegPosService.verifyAdminPin("9999");
    assert.strictEqual(isBadPin, false, "PIN 9999 must fail");

    const authRes = await vegPosService.authenticatePosUser({ pin: "1412" });
    assert.strictEqual(authRes.success, true, "PIN login must succeed");
    assert.strictEqual(authRes.user.role, "super_admin", "Role should be super_admin");
    console.log(`  ✓ Admin PIN verified: ${authRes.user.full_name} (${authRes.user.role})`);

    console.log("\n=== ALL VEGETABLE POS BACKEND TESTS PASSED SUCCESSFULLY! ===");
}

runTests().catch(err => {
    console.error("TEST FAILED:", err);
    process.exit(1);
});

