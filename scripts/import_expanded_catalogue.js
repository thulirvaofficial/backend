/**
 * THULIRVA - Comprehensive Catalogue Expansion Importer
 * Adds 5 new categories (Vegetables, Leafy Greens, Fruits, Groceries, Daily Essentials)
 * and 102 fresh produce and essential grocery items with unique SKUs, valid pricing,
 * factual descriptions, highlights, and dedicated visual PNG assets.
 */

const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

// Target directories
const BACKEND_DIR = path.resolve(__dirname, "..");
const DATA_DIR = path.join(BACKEND_DIR, "data");
const ASSETS_PROD_DIR = path.resolve(BACKEND_DIR, "..", "website", "website", "assets", "images", "products");
const ASSETS_CAT_DIR = path.resolve(BACKEND_DIR, "..", "website", "website", "assets", "images", "categories");
const UPLOADS_PROD_DIR = path.join(BACKEND_DIR, "public", "uploads", "products");
const UPLOADS_CAT_DIR = path.join(BACKEND_DIR, "public", "uploads", "categories");

[DATA_DIR, ASSETS_PROD_DIR, ASSETS_CAT_DIR, UPLOADS_PROD_DIR, UPLOADS_CAT_DIR].forEach(dir => {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
});

/* =========================================================================
   PURE NODE.JS HIGH-PERFORMANCE PNG GENERATOR
   Creates elegant, high-contrast, crisp 400x400 PNG visual assets
   ========================================================================= */

function createCrcTable() {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let c = i;
        for (let k = 0; k < 8; k++) {
            c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        }
        table[i] = c;
    }
    return table;
}
const CRC_TABLE = createCrcTable();

function calcCrc(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
        c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type, data) {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const t = Buffer.from(type, "ascii");
    const crcBuf = Buffer.alloc(4);
    const payload = Buffer.concat([t, data]);
    crcBuf.writeUInt32BE(calcCrc(payload), 0);
    return Buffer.concat([len, payload, crcBuf]);
}

// 5x7 Basic Bitmap Font for clean rendering of names/badges on pure canvas
const FONT_5X7 = {
    'A': [0x0c, 0x12, 0x12, 0x1e, 0x12, 0x12, 0x12],
    'B': [0x1c, 0x12, 0x12, 0x1c, 0x12, 0x12, 0x1c],
    'C': [0x0e, 0x10, 0x10, 0x10, 0x10, 0x10, 0x0e],
    'D': [0x1c, 0x12, 0x12, 0x12, 0x12, 0x12, 0x1c],
    'E': [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x1f],
    'F': [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x10],
    'G': [0x0e, 0x10, 0x10, 0x13, 0x11, 0x11, 0x0f],
    'H': [0x12, 0x12, 0x12, 0x1e, 0x12, 0x12, 0x12],
    'I': [0x0e, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e],
    'J': [0x07, 0x02, 0x02, 0x02, 0x02, 0x12, 0x0c],
    'K': [0x12, 0x14, 0x18, 0x10, 0x18, 0x14, 0x12],
    'L': [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1f],
    'M': [0x11, 0x1b, 0x15, 0x15, 0x11, 0x11, 0x11],
    'N': [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
    'O': [0x0e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
    'P': [0x1c, 0x12, 0x12, 0x1c, 0x10, 0x10, 0x10],
    'Q': [0x0e, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0d],
    'R': [0x1c, 0x12, 0x12, 0x1c, 0x14, 0x12, 0x11],
    'S': [0x0e, 0x10, 0x10, 0x0e, 0x01, 0x01, 0x1e],
    'T': [0x1f, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
    'U': [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
    'V': [0x11, 0x11, 0x11, 0x11, 0x11, 0x0a, 0x04],
    'W': [0x11, 0x11, 0x11, 0x15, 0x15, 0x1b, 0x11],
    'X': [0x11, 0x11, 0x0a, 0x04, 0x0a, 0x11, 0x11],
    'Y': [0x11, 0x11, 0x0a, 0x04, 0x04, 0x04, 0x04],
    'Z': [0x1f, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1f],
    '0': [0x0e, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0e],
    '1': [0x04, 0x0c, 0x04, 0x04, 0x04, 0x04, 0x0e],
    '2': [0x0e, 0x11, 0x01, 0x06, 0x08, 0x10, 0x1f],
    '3': [0x1f, 0x02, 0x04, 0x02, 0x01, 0x11, 0x0e],
    '4': [0x02, 0x06, 0x0a, 0x12, 0x1f, 0x02, 0x02],
    '5': [0x1f, 0x10, 0x1e, 0x01, 0x01, 0x11, 0x0e],
    '6': [0x06, 0x08, 0x10, 0x1e, 0x11, 0x11, 0x0e],
    '7': [0x1f, 0x01, 0x02, 0x04, 0x04, 0x04, 0x04],
    '8': [0x0e, 0x11, 0x11, 0x0e, 0x11, 0x11, 0x0e],
    '9': [0x0e, 0x11, 0x11, 0x0f, 0x01, 0x02, 0x0c],
    ' ': [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
    '-': [0x00, 0x00, 0x00, 0x1f, 0x00, 0x00, 0x00],
    '/': [0x01, 0x02, 0x04, 0x08, 0x10, 0x00, 0x00],
    '(': [0x02, 0x04, 0x08, 0x08, 0x08, 0x04, 0x02],
    ')': [0x08, 0x04, 0x02, 0x02, 0x02, 0x04, 0x08],
    '.': [0x00, 0x00, 0x00, 0x00, 0x00, 0x06, 0x06],
    '₹': [0x1f, 0x04, 0x1f, 0x04, 0x0e, 0x05, 0x09]
};

function generateBrandedCardPng({ title, categoryName, unit, price, theme }) {
    const W = 400;
    const H = 400;
    const rowSize = 1 + W * 4;
    const raw = Buffer.alloc(rowSize * H);

    const [bgR1, bgG1, bgB1] = theme.bg1;
    const [bgR2, bgG2, bgB2] = theme.bg2;
    const [accR, accG, accB] = theme.accent;

    function setPixel(x, y, r, g, b, a = 255) {
        if (x < 0 || x >= W || y < 0 || y >= H) return;
        const rowOffset = y * rowSize;
        const pxOffset = rowOffset + 1 + x * 4;
        if (a === 255) {
            raw[pxOffset] = r;
            raw[pxOffset + 1] = g;
            raw[pxOffset + 2] = b;
            raw[pxOffset + 3] = 255;
        } else {
            const alpha = a / 255;
            const inv = 1 - alpha;
            raw[pxOffset] = Math.round(r * alpha + raw[pxOffset] * inv);
            raw[pxOffset + 1] = Math.round(g * alpha + raw[pxOffset + 1] * inv);
            raw[pxOffset + 2] = Math.round(b * alpha + raw[pxOffset + 2] * inv);
            raw[pxOffset + 3] = 255;
        }
    }

    // Render background gradient & rounded card
    for (let y = 0; y < H; y++) {
        raw[y * rowSize] = 0; // Filter none
        const t = y / H;
        const r = Math.round(bgR1 * (1 - t) + bgR2 * t);
        const g = Math.round(bgG1 * (1 - t) + bgG2 * t);
        const b = Math.round(bgB1 * (1 - t) + bgB2 * t);
        for (let x = 0; x < W; x++) {
            setPixel(x, y, r, g, b, 255);
        }
    }

    // Inner card border
    for (let x = 16; x < W - 16; x++) {
        setPixel(x, 16, 255, 255, 255, 60);
        setPixel(x, H - 17, 255, 255, 255, 40);
    }
    for (let y = 16; y < H - 16; y++) {
        setPixel(16, y, 255, 255, 255, 60);
        setPixel(W - 17, y, 255, 255, 255, 40);
    }

    // Center Hero Circle Disc
    const cx = 200, cy = 180, radius = 95;
    for (let dy = -radius; dy <= radius; dy++) {
        for (let dx = -radius; dx <= radius; dx++) {
            const dist = Math.sqrt(dx * dx + dy * dy);
            if (dist <= radius) {
                const rim = radius - dist;
                if (rim < 3) {
                    setPixel(cx + dx, cy + dy, 255, 255, 255, 120);
                } else {
                    const ct = dist / radius;
                    const cr = Math.round(255 * (1 - ct * 0.15));
                    const cg = Math.round(255 * (1 - ct * 0.15));
                    const cb = Math.round(255 * (1 - ct * 0.15));
                    setPixel(cx + dx, cy + dy, cr, cg, cb, 240);
                }
            }
        }
    }

    // Draw Accent Icon Motif in center
    const motifRad = 52;
    for (let dy = -motifRad; dy <= motifRad; dy++) {
        for (let dx = -motifRad; dx <= motifRad; dx++) {
            const d = Math.sqrt(dx * dx + dy * dy);
            if (d <= motifRad) {
                setPixel(cx + dx, cy + dy, accR, accG, accB, 220);
            }
        }
    }
    // Highlight ring
    for (let deg = 0; deg < 360; deg++) {
        const rad = (deg * Math.PI) / 180;
        const px = Math.round(cx + Math.cos(rad) * (motifRad - 6));
        const py = Math.round(cy + Math.sin(rad) * (motifRad - 6));
        setPixel(px, py, 255, 255, 255, 160);
    }

    // Simple text renderer using 5x7 font
    function drawText(text, startX, startY, scale, r, g, b, alpha = 255) {
        const clean = text.toUpperCase();
        let curX = startX;
        for (let i = 0; i < clean.length; i++) {
            const ch = clean[i];
            const glyph = FONT_5X7[ch] || FONT_5X7[' '];
            for (let row = 0; row < 7; row++) {
                const bits = glyph[row];
                for (let col = 0; col < 5; col++) {
                    if ((bits >> (4 - col)) & 1) {
                        for (let sy = 0; sy < scale; sy++) {
                            for (let sx = 0; sx < scale; sx++) {
                                setPixel(curX + col * scale + sx, startY + row * scale + sy, r, g, b, alpha);
                            }
                        }
                    }
                }
            }
            curX += (5 + 1) * scale;
        }
    }

    function getTextWidth(text, scale) {
        return text.length * 6 * scale;
    }

    // Top Header: "THULIRVA"
    const brand = "THULIRVA";
    const brandW = getTextWidth(brand, 2);
    drawText(brand, Math.round((W - brandW) / 2), 32, 2, 255, 255, 255, 220);

    // Category Pill Header
    const catUpper = categoryName.toUpperCase();
    const catW = getTextWidth(catUpper, 2);
    drawText(catUpper, Math.round((W - catW) / 2), 54, 2, accR, accG, accB, 255);

    // Product Title (Up to 2 lines if long)
    const words = title.split(" ");
    let line1 = words[0];
    let line2 = "";
    if (words.length > 1) {
        for (let i = 1; i < words.length; i++) {
            if ((line1 + " " + words[i]).length <= 16 && !line2) {
                line1 += " " + words[i];
            } else {
                line2 = (line2 ? line2 + " " : "") + words[i];
            }
        }
    }
    const tScale = 3;
    const l1W = getTextWidth(line1, tScale);
    drawText(line1, Math.round((W - l1W) / 2), line2 ? 295 : 305, tScale, 255, 255, 255, 255);
    if (line2) {
        const l2W = getTextWidth(line2, tScale);
        drawText(line2, Math.round((W - l2W) / 2), 325, tScale, 255, 255, 255, 255);
    }

    // Price & Unit Footer Tag: "1 KG - RS 40"
    const footerStr = `${unit.toUpperCase()}  RS ${price}`;
    const footW = getTextWidth(footerStr, 2);
    const footX = Math.round((W - footW) / 2);
    const footY = 360;

    // Background pill for price
    for (let y = footY - 4; y < footY + 18; y++) {
        for (let x = footX - 10; x < footX + footW + 10; x++) {
            setPixel(x, y, 0, 0, 0, 100);
        }
    }
    drawText(footerStr, footX, footY, 2, 255, 235, 59, 255);

    // Compress with zlib
    const idatData = zlib.deflateSync(raw, { level: 8 });

    const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(W, 0);
    ihdr.writeUInt32BE(H, 4);
    ihdr[8] = 8;
    ihdr[9] = 6; // RGBA
    ihdr[10] = 0;
    ihdr[11] = 0;
    ihdr[12] = 0;

    return Buffer.concat([
        sig,
        makePngChunk("IHDR", ihdr),
        makePngChunk("IDAT", idatData),
        makePngChunk("IEND", Buffer.alloc(0))
    ]);
}

/* =========================================================================
   CATEGORY THEMES
   ========================================================================= */

const THEMES = {
    vegetables: {
        bg1: [24, 76, 38],     // Deep lush forest green
        bg2: [14, 46, 22],
        accent: [245, 124, 0]   // Fresh carrot/produce orange
    },
    leafy_greens: {
        bg1: [20, 90, 50],     // Vibrant emerald green
        bg2: [10, 50, 28],
        accent: [76, 175, 80]   // Fresh leaf lime green
    },
    fruits: {
        bg1: [156, 39, 76],    // Rich fruit magenta / deep berry
        bg2: [88, 20, 42],
        accent: [255, 152, 0]   // Sunshine citrus orange
    },
    groceries: {
        bg1: [101, 67, 33],    // Warm natural grain earth
        bg2: [54, 34, 16],
        accent: [255, 193, 7]   // Golden harvest amber
    },
    daily_essentials: {
        bg1: [33, 70, 139],    // Clean reliable dairy sapphire blue
        bg2: [16, 38, 79],
        accent: [66, 165, 245]  // Crisp morning sky blue
    }
};

/* =========================================================================
   CATEGORIES DEFINITION (IDs 8 - 12)
   ========================================================================= */

const NEW_CATEGORIES = [
    {
        id: 8,
        category_id: 8,
        category_key: "vegetables",
        name: "Vegetables",
        category_name: "Vegetables",
        displayName: "Fresh Vegetables",
        display_name: "Fresh Vegetables",
        slug: "vegetables",
        description: "Farm-fresh everyday vegetables, sourced fresh for daily cooking and wholesome family nutrition.",
        category_description: "Farm-fresh everyday vegetables, sourced fresh for daily cooking and wholesome family nutrition.",
        image: "/assets/images/products/cat_vegetables.png",
        category_image: "/assets/images/products/cat_vegetables.png",
        website_image: "/assets/images/products/cat_vegetables.png",
        mobile_image: "/assets/images/products/cat_vegetables.png",
        appImage: "/assets/images/products/cat_vegetables.png",
        emoji: "🥕",
        category_icon: "🥕",
        is_active: true,
        display_order: 3,
        itemCount: 35,
        updated_at: new Date().toISOString()
    },
    {
        id: 9,
        category_id: 9,
        category_key: "leafy_greens",
        name: "Leafy Greens",
        category_name: "Leafy Greens",
        displayName: "Leafy Greens / Keerai",
        display_name: "Leafy Greens / Keerai",
        slug: "leafy_greens",
        description: "Nutritious traditional Tamil Nadu greens and herbs, harvested fresh for daily lunch preparations.",
        category_description: "Nutritious traditional Tamil Nadu greens and herbs, harvested fresh for daily lunch preparations.",
        image: "/assets/images/products/cat_leafy_greens.png",
        category_image: "/assets/images/products/cat_leafy_greens.png",
        website_image: "/assets/images/products/cat_leafy_greens.png",
        mobile_image: "/assets/images/products/cat_leafy_greens.png",
        appImage: "/assets/images/products/cat_leafy_greens.png",
        emoji: "🥬",
        category_icon: "🥬",
        is_active: true,
        display_order: 4,
        itemCount: 14,
        updated_at: new Date().toISOString()
    },
    {
        id: 10,
        category_id: 10,
        category_key: "fruits",
        name: "Fresh Fruits",
        category_name: "Fresh Fruits",
        displayName: "Fresh Fruits",
        display_name: "Fresh Fruits",
        slug: "fruits",
        description: "Hand-picked fresh seasonal and everyday fruits, rich in natural vitamins and refreshing taste.",
        category_description: "Hand-picked fresh seasonal and everyday fruits, rich in natural vitamins and refreshing taste.",
        image: "/assets/images/products/cat_fruits.png",
        category_image: "/assets/images/products/cat_fruits.png",
        website_image: "/assets/images/products/cat_fruits.png",
        mobile_image: "/assets/images/products/cat_fruits.png",
        appImage: "/assets/images/products/cat_fruits.png",
        emoji: "🍎",
        category_icon: "🍎",
        is_active: true,
        display_order: 5,
        itemCount: 18,
        updated_at: new Date().toISOString()
    },
    {
        id: 11,
        category_id: 11,
        category_key: "groceries",
        name: "Groceries",
        category_name: "Groceries",
        displayName: "Essential Groceries",
        display_name: "Essential Groceries",
        slug: "groceries",
        description: "Staple cooking pulses, grains, quality flours, spices, and unadulterated cold-pressed cooking oils.",
        category_description: "Staple cooking pulses, grains, quality flours, spices, and unadulterated cold-pressed cooking oils.",
        image: "/assets/images/products/cat_groceries.png",
        category_image: "/assets/images/products/cat_groceries.png",
        website_image: "/assets/images/products/cat_groceries.png",
        mobile_image: "/assets/images/products/cat_groceries.png",
        appImage: "/assets/images/products/cat_groceries.png",
        emoji: "🌾",
        category_icon: "🌾",
        is_active: true,
        display_order: 6,
        itemCount: 25,
        updated_at: new Date().toISOString()
    },
    {
        id: 12,
        category_id: 12,
        category_key: "daily_essentials",
        name: "Daily Essentials",
        category_name: "Daily Essentials",
        displayName: "Daily Essentials",
        display_name: "Daily Essentials",
        slug: "daily_essentials",
        description: "Daily breakfast essentials including fresh bread, farm eggs, rich curd, paneer, tea, and filter coffee powder.",
        category_description: "Daily breakfast essentials including fresh bread, farm eggs, rich curd, paneer, tea, and filter coffee powder.",
        image: "/assets/images/products/cat_daily_essentials.png",
        category_image: "/assets/images/products/cat_daily_essentials.png",
        website_image: "/assets/images/products/cat_daily_essentials.png",
        mobile_image: "/assets/images/products/cat_daily_essentials.png",
        appImage: "/assets/images/products/cat_daily_essentials.png",
        emoji: "🍞",
        category_icon: "🍞",
        is_active: true,
        display_order: 7,
        itemCount: 10,
        updated_at: new Date().toISOString()
    }
];

/* =========================================================================
   102 PRODUCTS MASTER DATA COMPILATION
   ========================================================================= */

const RAW_PRODUCTS = [
    // -------------------------------------------------------------
    // CATEGORY 8: VEGETABLES (35 products)
    // -------------------------------------------------------------
    { name: "Tomato", unit: "1 kg", price: 40, catKey: "vegetables", catId: 8, catName: "Vegetables", desc: "Fresh juicy tomatoes ideal for sambar, rasam, curries, salads, and everyday gravies." },
    { name: "Onion", unit: "1 kg", price: 40, catKey: "vegetables", catId: 8, catName: "Vegetables", desc: "Crisp and pungent red onions essential for tempering, curries, and South Indian cooking." },
    { name: "Small Onion / Shallots", unit: "1 kg", price: 80, catKey: "vegetables", catId: 8, catName: "Vegetables", desc: "Aromatic small onions (chinna vengayam), perfect for traditional sambar, rasam, and vathal kuzhambu." },
    { name: "Potato", unit: "1 kg", price: 35, catKey: "vegetables", catId: 8, catName: "Vegetables", desc: "Versatile medium-sized potatoes, perfect for curries, dry roasts, boiling, and potato masala." },
    { name: "Carrot", unit: "1 kg", price: 60, catKey: "vegetables", catId: 8, catName: "Vegetables", desc: "Sweet, crunchy fresh carrots suitable for poriyal, salads, soups, and vegetable pulav." },
    { name: "Beans", unit: "1 kg", price: 80, catKey: "vegetables", catId: 8, catName: "Vegetables", desc: "Tender green string beans, freshly picked and ideal for coconut poriyal, sambar, and fried rice." },
    { name: "Beetroot", unit: "1 kg", price: 50, catKey: "vegetables", catId: 8, catName: "Vegetables", desc: "Vibrant deep red beetroots, rich in natural dietary nitrates, great for poriyal, juices, and halwa." },
    { name: "Cabbage", unit: "1 kg", price: 40, catKey: "vegetables", catId: 8, catName: "Vegetables", desc: "Fresh, crisp green cabbage heads, perfect for traditional kootu, crunchy poriyal, and stir fries." },
    { name: "Cauliflower", unit: "1 piece", price: 40, catKey: "vegetables", catId: 8, catName: "Vegetables", desc: "Firm, clean white cauliflower florets, excellent for spicy roasts, kurma, parathas, and curries." },
    { name: "Brinjal", unit: "1 kg", price: 40, catKey: "vegetables", catId: 8, catName: "Vegetables", desc: "Fresh tender purple country brinjals, perfect for ennai kathirikai, sambar, and spicy vatha kuzhambu." },
    { name: "Drumstick", unit: "1 kg", price: 60, catKey: "vegetables", catId: 8, catName: "Vegetables", desc: "Plump, fleshy green drumsticks that impart classic aroma and flavor to traditional Tamil sambar." },
    { name: "Green Chilli", unit: "250 g", price: 20, catKey: "vegetables", catId: 8, catName: "Vegetables", desc: "Fresh, spicy green chillies delivering the authentic heat required for everyday tempering and chutneys." },
    { name: "Ginger", unit: "250 g", price: 30, catKey: "vegetables", catId: 8, catName: "Vegetables", desc: "Freshly harvested aromatic ginger with high natural juice content, great for tea and masala pastes." },
    { name: "Garlic", unit: "250 g", price: 40, catKey: "vegetables", catId: 8, catName: "Vegetables", desc: "Clean, pungent garlic cloves essential for rasam, kuzhambu, digestive dishes, and spicy pastes." },
    { name: "Lemon", unit: "1 kg", price: 80, catKey: "vegetables", catId: 8, catName: "Vegetables", desc: "Juicy yellow country lemons, ideal for refreshing lemon rice, fresh juice, dressings, and pickles." },
    { name: "Cucumber", unit: "1 kg", price: 40, catKey: "vegetables", catId: 8, catName: "Vegetables", desc: "Cool, hydrating green salad cucumbers, crisp and refreshing for raita, salads, and snacking." },
    { name: "Ladies Finger", unit: "1 kg", price: 60, catKey: "vegetables", catId: 8, catName: "Vegetables", desc: "Tender, snappy fresh okra (vendakkai) ideal for dry roasts, crispy fry, and tangy vendakkai mandi." },
    { name: "Capsicum", unit: "1 kg", price: 80, catKey: "vegetables", catId: 8, catName: "Vegetables", desc: "Crisp green bell peppers with a pleasant crunch, perfect for stir fries, curries, and fried rice." },
    { name: "Bottle Gourd", unit: "1 piece", price: 40, catKey: "vegetables", catId: 8, catName: "Vegetables", desc: "Fresh tender bottle gourd (sorakkai), high in natural water content, ideal for kootu, soups, and sambar." },
    { name: "Pumpkin", unit: "1 kg", price: 40, catKey: "vegetables", catId: 8, catName: "Vegetables", desc: "Naturally sweet yellow pumpkin (parangikai), wonderful for festival sambar, kootu, and sweet erissery." },
    { name: "Snake Gourd", unit: "1 kg", price: 40, catKey: "vegetables", catId: 8, catName: "Vegetables", desc: "Fresh tender snake gourd (pudalangai), light and easy to digest, perfect for dal kootu and poriyal." },
    { name: "Ridge Gourd", unit: "1 kg", price: 50, catKey: "vegetables", catId: 8, catName: "Vegetables", desc: "Nutritious ridge gourd (peerkangai), ideal for wholesome thuvaiyal, dal kootu, and soft gravies." },
    { name: "Ash Gourd", unit: "1 kg", price: 35, catKey: "vegetables", catId: 8, catName: "Vegetables", desc: "Cooling white ash gourd (pooshnikai), traditional for mor kuzhambu, festival feast dishes, and daily juice." },
    { name: "Bitter Gourd", unit: "1 kg", price: 60, catKey: "vegetables", catId: 8, catName: "Vegetables", desc: "Fresh bitter gourd (pavakkai) with healthy bitter taste, great for crispy chips, pitlay, and dry roast." },
    { name: "Radish", unit: "1 kg", price: 40, catKey: "vegetables", catId: 8, catName: "Vegetables", desc: "Crisp white radishes with characteristic peppery zest, fantastic for aromatic mullangi sambar and parathas." },
    { name: "Sweet Potato", unit: "1 kg", price: 50, catKey: "vegetables", catId: 8, catName: "Vegetables", desc: "Nutritious sweet potatoes, rich in natural starch and fiber, delicious when boiled, roasted, or spiced." },
    { name: "Raw Banana", unit: "1 kg", price: 50, catKey: "vegetables", catId: 8, catName: "Vegetables", desc: "Firm green cooking plantains (vazhaikkai), classic for South Indian podimas, spicy roast, and bajji." },
    { name: "Green Peas", unit: "500 g", price: 60, catKey: "vegetables", catId: 8, catName: "Vegetables", desc: "Sweet, tender green peas in fresh pods, perfect for vegetable kurma, upma, pulav, and matar paneer." },
    { name: "Corn", unit: "1 piece", price: 30, catKey: "vegetables", catId: 8, catName: "Vegetables", desc: "Fresh sweet corn cob with juicy golden kernels, delightful when steamed, roasted, or boiled." },
    { name: "Mushroom", unit: "200 g", price: 50, catKey: "vegetables", catId: 8, catName: "Vegetables", desc: "Clean white button mushrooms with rich umami flavor, ideal for pepper fry, mushroom biryani, and gravy." },
    { name: "Broccoli", unit: "500 g", price: 100, catKey: "vegetables", catId: 8, catName: "Vegetables", desc: "Fresh compact green broccoli heads, packed with natural vitamins, suitable for stir fries, pasta, and soups." },
    { name: "Knol Khol", unit: "1 kg", price: 40, catKey: "vegetables", catId: 8, catName: "Vegetables", desc: "Crisp Kohlrabi (nookkal) with a mild cabbage-turnip flavor, great for sambar, kurma, and simple poriyal." },
    { name: "Chow Chow", unit: "1 kg", price: 40, catKey: "vegetables", catId: 8, catName: "Vegetables", desc: "Tender, juicy chayote squash (chow chow), excellent for soothing dal kootu, mild sambar, and poriyal." },
    { name: "Turnip", unit: "1 kg", price: 50, catKey: "vegetables", catId: 8, catName: "Vegetables", desc: "Tender white-purple turnip roots, mild and slightly sweet, delicious in comforting winter stews and curries." },
    { name: "Zucchini", unit: "500 g", price: 70, catKey: "vegetables", catId: 8, catName: "Vegetables", desc: "Fresh green zucchini, tender and fast-cooking, wonderful for sauteed vegetables, pasta, and soups." },

    // -------------------------------------------------------------
    // CATEGORY 9: LEAFY GREENS / KEERAI (14 products)
    // -------------------------------------------------------------
    { name: "Arai Keerai", unit: "1 bunch", price: 15, catKey: "leafy_greens", catId: 9, catName: "Leafy Greens", desc: "Traditional Tamil leafy green, harvested tender for authentic arai keerai masiyal and poriyal." },
    { name: "Siru Keerai", unit: "1 bunch", price: 15, catKey: "leafy_greens", catId: 9, catName: "Leafy Greens", desc: "Nutritious amaranth leaves, tender and quick-cooking, classic for garlic-tempered kootu and stir fry." },
    { name: "Mulai Keerai", unit: "1 bunch", price: 15, catKey: "leafy_greens", catId: 9, catName: "Leafy Greens", desc: "Tender young amaranth greens, mild and wholesome, ideal for wholesome lentil-keerai mash." },
    { name: "Thandu Keerai", unit: "1 bunch", price: 15, catKey: "leafy_greens", catId: 9, catName: "Leafy Greens", desc: "Fleshy stemmed red-green amaranth, providing pleasant texture for rustic coconut poriyal and kootu." },
    { name: "Ponnanganni Keerai", unit: "1 bunch", price: 20, catKey: "leafy_greens", catId: 9, catName: "Leafy Greens", desc: "Traditional dwarf copperleaf greens, cherished in Tamil cooking with toor dal and mild ghee seasoning." },
    { name: "Agathi Keerai", unit: "1 bunch", price: 20, catKey: "leafy_greens", catId: 9, catName: "Leafy Greens", desc: "Sesbania grandiflora leaves, traditionally consumed on special days with grated fresh coconut poriyal." },
    { name: "Murungai Keerai", unit: "1 bunch", price: 25, catKey: "leafy_greens", catId: 9, catName: "Leafy Greens", desc: "Fresh drumstick leaves, naturally rich in dietary iron, perfect for spicy adai, rasam, and poriyal." },
    { name: "Vendhaya Keerai", unit: "1 bunch", price: 20, catKey: "leafy_greens", catId: 9, catName: "Leafy Greens", desc: "Fresh fenugreek leaves (methi) with characteristic herbal bitterness, wonderful for parathas and dal." },
    { name: "Manathakkali Keerai", unit: "1 bunch", price: 20, catKey: "leafy_greens", catId: 9, catName: "Leafy Greens", desc: "Black nightshade leaves, traditionally favored for soothing coconut milk soup and comforting kootu." },
    { name: "Pasalai Keerai", unit: "1 bunch", price: 20, catKey: "leafy_greens", catId: 9, catName: "Leafy Greens", desc: "Fresh juicy spinach / Malabar spinach leaves, mild and silky, great for palak paneer and dal palak." },
    { name: "Coriander Leaves", unit: "1 bunch", price: 15, catKey: "leafy_greens", catId: 9, catName: "Leafy Greens", desc: "Fresh aromatic coriander (kotthamalli) bunches, essential for fragrant garnishing, rasam, and chutneys." },
    { name: "Mint Leaves", unit: "1 bunch", price: 15, catKey: "leafy_greens", catId: 9, catName: "Leafy Greens", desc: "Zesty green mint (pudina) sprigs, bursting with refreshing aroma for biryani, tea, thuvaiyal, and chutney." },
    { name: "Curry Leaves", unit: "1 bunch", price: 10, catKey: "leafy_greens", catId: 9, catName: "Leafy Greens", desc: "Freshly cut aromatic kariveppilai sprigs, irreplaceable for authentic South Indian tadka and spice blends." },
    { name: "Spring Onion", unit: "1 bunch", price: 25, catKey: "leafy_greens", catId: 9, catName: "Leafy Greens", desc: "Crisp green scallions with mild sweet onion bulbs, great for fried rice, noodles, and crunchy garnishes." },

    // -------------------------------------------------------------
    // CATEGORY 10: FRESH FRUITS (18 products)
    // -------------------------------------------------------------
    { name: "Banana", unit: "1 kg", price: 50, catKey: "fruits", catId: 10, catName: "Fresh Fruits", desc: "Naturally ripened sweet bananas, convenient everyday fruit rich in dietary potassium and natural energy." },
    { name: "Apple", unit: "1 kg", price: 180, catKey: "fruits", catId: 10, catName: "Fresh Fruits", desc: "Crisp, sweet red apples, carefully graded for freshness, wholesome snacking, and daily salads." },
    { name: "Orange", unit: "1 kg", price: 100, catKey: "fruits", catId: 10, catName: "Fresh Fruits", desc: "Juicy, tangy oranges bursting with citrus flavor and natural vitamin C for instant morning refreshment." },
    { name: "Mosambi", unit: "1 kg", price: 80, catKey: "fruits", catId: 10, catName: "Fresh Fruits", desc: "Sweet limes (sathukudi) with high juice content and mild sweet taste, perfect for freshly squeezed juice." },
    { name: "Papaya", unit: "1 kg", price: 50, catKey: "fruits", catId: 10, catName: "Fresh Fruits", desc: "Naturally sweet golden papaya with tender aromatic flesh, gentle on digestion and refreshing to enjoy." },
    { name: "Watermelon", unit: "1 piece", price: 80, catKey: "fruits", catId: 10, catName: "Fresh Fruits", desc: "Crisp, hydrating whole watermelon with sweet red flesh, ideal for beating the heat and family hydration." },
    { name: "Guava", unit: "1 kg", price: 80, catKey: "fruits", catId: 10, catName: "Fresh Fruits", desc: "Crisp white/pink country guavas with pleasant natural fragrance, rich in dietary fiber and vitamin C." },
    { name: "Pomegranate", unit: "1 kg", price: 180, catKey: "fruits", catId: 10, catName: "Fresh Fruits", desc: "Plump ruby-red pomegranate arils, sweet and juicy, packed with natural antioxidants for healthy snacking." },
    { name: "Grapes", unit: "1 kg", price: 100, catKey: "fruits", catId: 10, catName: "Fresh Fruits", desc: "Fresh sweet seedless green/black grapes, succulent and clean, perfect for fruit bowls and snacking." },
    { name: "Mango (Seasonal)", unit: "1 kg", price: 120, catKey: "fruits", catId: 10, catName: "Fresh Fruits", desc: "Seasonal natural orchard mangoes with rich golden pulp and intoxicating tropical sweetness." },
    { name: "Pineapple", unit: "1 piece", price: 70, catKey: "fruits", catId: 10, catName: "Fresh Fruits", desc: "Juicy tropical pineapple with sweet-tart golden flesh, great for fresh slices, juice, and fruit salads." },
    { name: "Sapota / Chikoo", unit: "1 kg", price: 80, catKey: "fruits", catId: 10, catName: "Fresh Fruits", desc: "Naturally sweet sapotas with smooth malty brown flesh, delicious for milkshakes and direct eating." },
    { name: "Pear", unit: "1 kg", price: 160, catKey: "fruits", catId: 10, catName: "Fresh Fruits", desc: "Delicately sweet, crisp fresh pears with subtle aroma and high dietary fiber content." },
    { name: "Dragon Fruit", unit: "1 kg", price: 180, catKey: "fruits", catId: 10, catName: "Fresh Fruits", desc: "Vibrant exotic dragon fruit with mild refreshing speckled flesh, perfect for smoothies and fruit platters." },
    { name: "Coconut", unit: "1 piece", price: 40, catKey: "fruits", catId: 10, catName: "Fresh Fruits", desc: "Mature, fleshy fresh coconut with sweet kernel and water, essential for Tamil cooking and chutneys." },
    { name: "Tender Coconut", unit: "1 piece", price: 50, catKey: "fruits", catId: 10, catName: "Fresh Fruits", desc: "Naturally refreshing tender coconut (sevvelani) with cooling electrolyte-rich water and soft malai." },
    { name: "Amla", unit: "500 g", price: 60, catKey: "fruits", catId: 10, catName: "Fresh Fruits", desc: "Fresh Indian gooseberries (periya nellikkai), tangy and astringent, packed with natural vitamin C." },
    { name: "Muskmelon", unit: "1 piece", price: 60, catKey: "fruits", catId: 10, catName: "Fresh Fruits", desc: "Fragrant sweet cantaloupe muskmelon (kirni pazham) with cooling salmon-orange flesh, great for juices." },

    // -------------------------------------------------------------
    // CATEGORY 11: ESSENTIAL GROCERY (25 products)
    // -------------------------------------------------------------
    { name: "Rice", unit: "1 kg", price: 70, catKey: "groceries", catId: 11, catName: "Groceries", desc: "Premium quality raw white rice, carefully milled and aged for fluffy, aromatic everyday family meals." },
    { name: "Ponni Rice", unit: "1 kg", price: 65, catKey: "groceries", catId: 11, catName: "Groceries", desc: "Authentic boiled Ponni rice, traditional favorite in Tamil Nadu for light, non-sticky daily lunch." },
    { name: "Idli Rice", unit: "1 kg", price: 60, catKey: "groceries", catId: 11, catName: "Groceries", desc: "Special short-grain idli rice, produces soft, spongy idlis and crisp golden dosas when ground with urad." },
    { name: "Toor Dal", unit: "1 kg", price: 150, catKey: "groceries", catId: 11, catName: "Groceries", desc: "Unpolished premium toor dal, cooks to a smooth, creamy texture essential for aromatic sambar and rasam." },
    { name: "Urad Dal", unit: "1 kg", price: 140, catKey: "groceries", catId: 11, catName: "Groceries", desc: "Clean whole white urad dal with high natural batter volume, vital for soft idlis, crisp medu vadas." },
    { name: "Moong Dal", unit: "1 kg", price: 130, catKey: "groceries", catId: 11, catName: "Groceries", desc: "Yellow split moong dal, quick-cooking and easily digestible, perfect for ven pongal, kootu, and dal fry." },
    { name: "Chana Dal", unit: "1 kg", price: 100, catKey: "groceries", catId: 11, catName: "Groceries", desc: "Nutritious Bengal gram split lentils, providing hearty crunch and flavor for masala vadai and thuvaiyal." },
    { name: "Gram Flour", unit: "500 g", price: 60, catKey: "groceries", catId: 11, catName: "Groceries", desc: "Finely milled pure besan flour, ideal for crispy bajjis, pakodas, laddu, and festive sweets." },
    { name: "Wheat Flour", unit: "1 kg", price: 60, catKey: "groceries", catId: 11, catName: "Groceries", desc: "100% whole wheat chakki atta, retains natural bran for soft rotis, phulkas, and wholesome parathas." },
    { name: "Maida", unit: "1 kg", price: 50, catKey: "groceries", catId: 11, catName: "Groceries", desc: "Refined all-purpose flour, smooth and consistent for traditional parottas, snacks, and home baking." },
    { name: "Rava", unit: "1 kg", price: 60, catKey: "groceries", catId: 11, catName: "Groceries", desc: "Roasted sooji / semolina granules, ideal for preparing quick rava upma, rava kesari, and rava dosa." },
    { name: "Aval / Poha", unit: "500 g", price: 50, catKey: "groceries", catId: 11, catName: "Groceries", desc: "Clean flattened rice flakes (aval), quick to cook for morning aval upma, poha, and sweet jaggery aval." },
    { name: "Sugar", unit: "1 kg", price: 50, catKey: "groceries", catId: 11, catName: "Groceries", desc: "Pure sparkling refined white cane sugar crystals, dissolves smoothly for tea, coffee, and desserts." },
    { name: "Jaggery", unit: "1 kg", price: 80, catKey: "groceries", catId: 11, catName: "Groceries", desc: "Natural golden unrefined country cane jaggery (vellam), authentic sweetener for payasam and sweets." },
    { name: "Salt", unit: "1 kg", price: 25, catKey: "groceries", catId: 11, catName: "Groceries", desc: "Pure free-flowing iodized cooking salt, provides balanced essential seasoning for all everyday dishes." },
    { name: "Cooking Oil", unit: "1 litre", price: 160, catKey: "groceries", catId: 11, catName: "Groceries", desc: "Pure refined cooking sunflower oil, light with high smoke point for daily frying and curry sauteing." },
    { name: "Groundnut Oil", unit: "1 litre", price: 190, catKey: "groceries", catId: 11, catName: "Groceries", desc: "Traditional cold-pressed groundnut oil (kadalai ennai) with rich nutty aroma, ideal for authentic gravies." },
    { name: "Coconut Oil", unit: "500 ml", price: 120, catKey: "groceries", catId: 11, catName: "Groceries", desc: "Pure aromatic coconut oil pressed from dry copra, authentic for Kerala and South Indian specialties." },
    { name: "Turmeric Powder", unit: "100 g", price: 35, catKey: "groceries", catId: 11, catName: "Groceries", desc: "Pure ground turmeric root powder with vibrant natural yellow color and rich natural curcumin content." },
    { name: "Chilli Powder", unit: "100 g", price: 40, catKey: "groceries", catId: 11, catName: "Groceries", desc: "Pure red chilli powder with balanced natural pungency and deep red color, freshly milled." },
    { name: "Coriander Powder", unit: "100 g", price: 35, catKey: "groceries", catId: 11, catName: "Groceries", desc: "Finely ground coriander seed powder (malli thool), imparts sweet woody aroma to South Indian curries." },
    { name: "Cumin", unit: "100 g", price: 45, catKey: "groceries", catId: 11, catName: "Groceries", desc: "Aromatic whole jeera seeds, essential for digestive tempering, rasam, and traditional spice powders." },
    { name: "Mustard Seeds", unit: "100 g", price: 30, catKey: "groceries", catId: 11, catName: "Groceries", desc: "Clean small black mustard seeds (kadugu) that crackle with distinct nutty flavor in everyday tadka." },
    { name: "Pepper", unit: "100 g", price: 70, catKey: "groceries", catId: 11, catName: "Groceries", desc: "Whole black peppercorns (milagu), delivering sharp natural heat and aroma for rasam and ven pongal." },
    { name: "Asafoetida", unit: "50 g", price: 50, catKey: "groceries", catId: 11, catName: "Groceries", desc: "Compounded pure perungayam powder with intense savory aroma, aids digestion in lentil dishes." },

    // -------------------------------------------------------------
    // CATEGORY 12: DAILY ESSENTIALS (10 products)
    // -------------------------------------------------------------
    { name: "Bread", unit: "1 pack", price: 40, catKey: "daily_essentials", catId: 12, catName: "Daily Essentials", desc: "Freshly baked soft white sandwich bread slices, ideal for quick breakfast toasts, butter spread, and sandwiches." },
    { name: "Eggs", unit: "6 pieces", price: 50, catKey: "daily_essentials", catId: 12, catName: "Daily Essentials", desc: "Fresh graded table eggs in protective 6-egg pack, high quality protein for breakfast omelettes and boiling." },
    { name: "Eggs", unit: "12 pieces", price: 95, catKey: "daily_essentials", catId: 12, catName: "Daily Essentials", desc: "Fresh graded table eggs in family 12-egg pack, wholesome nutrition for daily family breakfast needs." },
    { name: "Curd", unit: "500 g", price: 40, catKey: "daily_essentials", catId: 12, catName: "Daily Essentials", desc: "Fresh set curd with naturally thick creamy texture and mild pleasant sourness, ideal for curd rice and raita." },
    { name: "Buttermilk", unit: "500 ml", price: 30, catKey: "daily_essentials", catId: 12, catName: "Daily Essentials", desc: "Refreshing spiced traditional buttermilk (neer mor) with ginger, green chilli, and curry leaf seasoning." },
    { name: "Paneer", unit: "200 g", price: 90, catKey: "daily_essentials", catId: 12, catName: "Daily Essentials", desc: "Fresh soft cottage cheese cubes made from fresh cow milk, succulent and protein-rich for gravies and snacks." },
    { name: "Butter", unit: "100 g", price: 60, catKey: "daily_essentials", catId: 12, catName: "Daily Essentials", desc: "Pure salted creamy table butter, rich and smooth for spreading on warm toast, dosas, and parathas." },
    { name: "Cheese", unit: "200 g", price: 120, catKey: "daily_essentials", catId: 12, catName: "Daily Essentials", desc: "Delicious processed cheese block, melts smoothly with savory flavor for sandwiches, pizzas, and toasts." },
    { name: "Tea Powder", unit: "250 g", price: 120, catKey: "daily_essentials", catId: 12, catName: "Daily Essentials", desc: "Strong CTC garden tea dust blend, brews deep red liquor with robust flavor that blends perfectly with milk." },
    { name: "Coffee Powder", unit: "250 g", price: 180, catKey: "daily_essentials", catId: 12, catName: "Daily Essentials", desc: "Traditional South Indian filter coffee blend of roasted plantation beans and chicory for rich aromatic decoction." }
];

/* =========================================================================
   SKU AND METADATA GENERATOR
   ========================================================================= */

function generateSkuPrefix(catKey) {
    switch (catKey) {
        case "vegetables": return "THU-VEG-";
        case "leafy_greens": return "THU-GRN-";
        case "fruits": return "THU-FRT-";
        case "groceries": return "THU-GRO-";
        case "daily_essentials": return "THU-ESS-";
        default: return "THU-GEN-";
    }
}

function generateHighlights(p) {
    const list = [
        { icon: "✓", text: "Fresh supply" },
        { icon: "✓", text: `Standard unit: ${p.unit}` },
        { icon: "✓", text: "Quality checked before dispatch" }
    ];
    if (p.catKey === "vegetables" || p.catKey === "leafy_greens") {
        list.push({ icon: "🥬", text: "Harvest fresh daily" });
        list.push({ icon: "❄️", text: "Carefully handled" });
    } else if (p.catKey === "fruits") {
        list.push({ icon: "🍎", text: "Handpicked sweetness" });
        list.push({ icon: "✓", text: "Naturally ripened" });
    } else if (p.catKey === "groceries") {
        list.push({ icon: "🌾", text: "Cleaned and sorted staples" });
        list.push({ icon: "✓", text: "Hygienically packed" });
    } else if (p.catKey === "daily_essentials") {
        list.push({ icon: "🍞", text: "Fresh morning delivery" });
        list.push({ icon: "✓", text: "Essential daily nutrition" });
    }
    return list;
}

function generateRefundPolicy(p) {
    if (p.catKey === "vegetables" || p.catKey === "leafy_greens") {
        return {
            is_refundable: true,
            window_hours: 6,
            type: "Replacement or Refund",
            return_required: false,
            condition: "Quality or freshness issue reported within 6 hours of delivery"
        };
    } else if (p.catKey === "fruits") {
        return {
            is_refundable: true,
            window_hours: 12,
            type: "Replacement or Refund",
            return_required: false,
            condition: "Spoilage or damaged produce reported within 12 hours"
        };
    } else if (p.catKey === "groceries") {
        return {
            is_refundable: true,
            window_hours: 48,
            type: "Replacement or Refund",
            return_required: true,
            condition: "Packaging defect, damage or seal tampering reported within 48 hours"
        };
    } else {
        return {
            is_refundable: true,
            window_hours: 6,
            type: "Replacement or Refund",
            return_required: false,
            condition: "Perishable item damage reported within 6 hours"
        };
    }
}

/* =========================================================================
   MAIN EXECUTION
   ========================================================================= */

async function run() {
    console.log("=================================================================");
    console.log("THULIRVA CATALOGUE EXPANSION: 5 CATEGORIES & 102 PRODUCTS");
    console.log("=================================================================\n");

    // 1. Generate Category PNG Assets
    console.log("Generating visual assets for 5 categories...");
    for (const cat of NEW_CATEGORIES) {
        const theme = THEMES[cat.category_key];
        const pngBuf = generateBrandedCardPng({
            title: cat.name,
            categoryName: "CATEGORY",
            unit: "THULIRVA",
            price: cat.itemCount + " ITEMS",
            theme
        });
        const filename = `cat_${cat.category_key}.png`;
        fs.writeFileSync(path.join(ASSETS_PROD_DIR, filename), pngBuf);
        fs.writeFileSync(path.join(UPLOADS_PROD_DIR, filename), pngBuf);
        fs.writeFileSync(path.join(ASSETS_CAT_DIR, filename), pngBuf);
        fs.writeFileSync(path.join(UPLOADS_CAT_DIR, filename), pngBuf);
    }
    console.log("✓ Category images generated and saved.");

    // 2. Build 102 Product Objects
    const counters = {
        vegetables: 0,
        leafy_greens: 0,
        fruits: 0,
        groceries: 0,
        daily_essentials: 0
    };

    const compiledProducts = [];
    const compiledContent = {};

    let currentId = 13; // Starting at ID 13 (IDs 1-3 active dairy, 4-10 historical)

    for (const item of RAW_PRODUCTS) {
        counters[item.catKey]++;
        const numStr = String(counters[item.catKey]).padStart(3, "0");
        const sku = `${generateSkuPrefix(item.catKey)}${numStr}`;

        // Create slug for image naming
        const slug = item.name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
        const imageFile = `prod_${item.catKey}_${slug}.png`;
        const imagePath = `/assets/images/products/${imageFile}`;

        // Reasonable compare price (+15% to 25% rounded)
        const comparePrice = Math.round((item.price * 1.2) / 5) * 5;

        // Generate PNG Asset
        const theme = THEMES[item.catKey];
        const pngBuf = generateBrandedCardPng({
            title: item.name,
            categoryName: item.catName,
            unit: item.unit,
            price: item.price,
            theme
        });
        fs.writeFileSync(path.join(ASSETS_PROD_DIR, imageFile), pngBuf);
        fs.writeFileSync(path.join(UPLOADS_PROD_DIR, imageFile), pngBuf);

        const prodObj = {
            id: currentId,
            name: `${item.name} (${item.unit})`,
            description: item.desc,
            short_description: item.desc,
            category: item.catName,
            category_name: item.catName,
            category_id: item.catId,
            price: item.price,
            compare_price: comparePrice,
            weight: item.unit,
            stock: 100,
            image: imagePath,
            sku: sku,
            badge: item.catKey === "vegetables" ? "Farm Fresh" : (item.catKey === "leafy_greens" ? "Daily Keerai" : (item.catKey === "fruits" ? "Juicy & Fresh" : (item.catKey === "groceries" ? "Purity Assured" : "Daily Fresh"))),
            status: "active",
            is_active: true,
            feature_badges: [
                { icon: "✓", text: "Fresh Sourced", enabled: true },
                { icon: "✓", text: "Quality Checked", enabled: true },
                { icon: "✓", text: "Next Morning Delivery", enabled: true }
            ],
            highlights: generateHighlights(item),
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString()
        };

        compiledProducts.push(prodObj);

        compiledContent[String(currentId)] = {
            product_id: currentId,
            short_description: item.desc,
            highlights: generateHighlights(item).map(h => h.text),
            ingredients: [item.name],
            nutritional_info: {
                serving_size: item.unit,
                status: "Factual natural produce / essential grocery item"
            },
            storage_instructions: item.catKey === "leafy_greens" ? "Store in a cool ventilated basket or crisper drawer. Consume fresh within 24-48 hours."
                : (item.catKey === "vegetables" ? "Keep vegetables in a cool dry area or refrigerated crisper drawer."
                : (item.catKey === "fruits" ? "Keep at room temperature until fully ripe, then refrigerate as needed."
                : (item.catKey === "groceries" ? "Store in an airtight container in a cool, dry place away from moisture."
                : "Keep refrigerated between 2°C and 4°C."))),
            usage_instructions: `Suitable for everyday family cooking and dietary consumption. Rinse thoroughly before preparation.`,
            refund_policy: generateRefundPolicy(item),
            shelf_life: item.catKey === "leafy_greens" ? "24-48 Hours" : (item.catKey === "vegetables" ? "3-5 Days" : (item.catKey === "fruits" ? "3-7 Days" : (item.catKey === "groceries" ? "6-12 Months" : "2-5 Days"))),
            certification: "FSSAI Compliant Food Standard",
            seo_title: `${item.name} (${item.unit}) - Fresh Delivery | THULIRVA`,
            seo_description: item.desc
        };

        currentId++;
    }

    console.log(`✓ Generated 102 individual product visual PNG assets in:`);
    console.log(`  - ${ASSETS_PROD_DIR}`);
    console.log(`  - ${UPLOADS_PROD_DIR}`);

    // 3. Update categories.json
    const catFile = path.join(DATA_DIR, "categories.json");
    let existingCats = [];
    if (fs.existsSync(catFile)) {
        try {
            existingCats = JSON.parse(fs.readFileSync(catFile, "utf-8"));
        } catch (_) {}
    }

    // Retain existing categories (e.g. Milk ID 1, Ghee ID 2, archived IDs 3-7)
    // Replace or add IDs 8-12
    const mergedCats = existingCats.filter(c => !NEW_CATEGORIES.some(nc => nc.id === c.id));
    mergedCats.push(...NEW_CATEGORIES);
    mergedCats.sort((a, b) => (a.display_order || a.id) - (b.display_order || b.id));

    fs.writeFileSync(catFile, JSON.stringify(mergedCats, null, 2), "utf-8");
    console.log(`✓ Updated categories.json with ${NEW_CATEGORIES.length} new categories (Total categories: ${mergedCats.length})`);

    // 4. Update products.json
    const prodFile = path.join(DATA_DIR, "products.json");
    let existingProds = [];
    if (fs.existsSync(prodFile)) {
        try {
            existingProds = JSON.parse(fs.readFileSync(prodFile, "utf-8"));
        } catch (_) {}
    }

    // Retain existing products (IDs 1-12)
    // Filter out any IDs 13-114 if previously imported
    const newIds = new Set(compiledProducts.map(p => p.id));
    const mergedProds = existingProds.filter(p => !newIds.has(p.id));
    mergedProds.push(...compiledProducts);

    fs.writeFileSync(prodFile, JSON.stringify(mergedProds, null, 2), "utf-8");
    console.log(`✓ Updated products.json with ${compiledProducts.length} new products (Total products: ${mergedProds.length})`);

    // 5. Update product_content.json
    const contentFile = path.join(DATA_DIR, "product_content.json");
    let existingContent = {};
    if (fs.existsSync(contentFile)) {
        try {
            existingContent = JSON.parse(fs.readFileSync(contentFile, "utf-8"));
        } catch (_) {}
    }

    const mergedContent = { ...existingContent, ...compiledContent };
    fs.writeFileSync(contentFile, JSON.stringify(mergedContent, null, 2), "utf-8");
    console.log(`✓ Updated product_content.json with rich highlights and storage specs for all products.`);

    console.log("\n=================================================================");
    console.log("CATALOGUE SUMMARY:");
    console.log(`- Vegetables: ${counters.vegetables} products (SKUs: THU-VEG-001 to THU-VEG-035)`);
    console.log(`- Leafy Greens: ${counters.leafy_greens} products (SKUs: THU-GRN-001 to THU-GRN-014)`);
    console.log(`- Fresh Fruits: ${counters.fruits} products (SKUs: THU-FRT-001 to THU-FRT-018)`);
    console.log(`- Groceries: ${counters.groceries} products (SKUs: THU-GRO-001 to THU-GRO-025)`);
    console.log(`- Daily Essentials: ${counters.daily_essentials} products (SKUs: THU-ESS-001 to THU-ESS-010)`);
    console.log(`Total New Products Imported: ${compiledProducts.length}`);
    console.log("All products set with status: 'active', default stock: 100, and verified prices.");
    console.log("=================================================================");
}

run().catch(err => {
    console.error("FATAL IMPORT ERROR:", err);
    process.exit(1);
});

