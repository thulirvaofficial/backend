-- Migration 009: Fix Branding, Official Logos, Real KC & Egg Product Photos, and Broken Default Banners
-- Idempotent: Only replaces logo/placeholder/missing image URLs; preserves any custom user-uploaded /uploads/ photos.

-- 1. Fix KC Products currently using company logo or blue Thulirva Daily Essentials placeholder
UPDATE products
SET image = '/assets/images/products/kc_country_chicken.jpg', version = COALESCE(version, 1) + 1, updated_at = NOW()
WHERE service_type = 'meat_seafood'
  AND (image IS NULL OR image = '' OR image ILIKE '%kari_and_catch_logo%' OR image ILIKE '%meat_seafood_logo%')
  AND (LOWER(name) LIKE '%country chicken%' OR LOWER(name) LIKE '%nattu kozhi%');

UPDATE products
SET image = '/assets/images/products/kc_malabar_chicken_fry.jpg', version = COALESCE(version, 1) + 1, updated_at = NOW()
WHERE service_type = 'meat_seafood'
  AND (image IS NULL OR image = '' OR image ILIKE '%kari_and_catch_logo%' OR image ILIKE '%meat_seafood_logo%')
  AND (LOWER(name) LIKE '%malabar%' OR LOWER(name) LIKE '%marinat%' OR LOWER(name) LIKE '%fry pack%');

UPDATE products
SET image = '/assets/images/products/kc_fresh_chicken.jpg', version = COALESCE(version, 1) + 1, updated_at = NOW()
WHERE service_type = 'meat_seafood'
  AND (image IS NULL OR image = '' OR image ILIKE '%kari_and_catch_logo%' OR image ILIKE '%meat_seafood_logo%')
  AND LOWER(name) LIKE '%chicken%'
  AND LOWER(name) NOT LIKE '%country%'
  AND LOWER(name) NOT LIKE '%malabar%';

UPDATE products
SET image = '/assets/images/products/kc_mutton.jpg', version = COALESCE(version, 1) + 1, updated_at = NOW()
WHERE service_type = 'meat_seafood'
  AND (image IS NULL OR image = '' OR image ILIKE '%kari_and_catch_logo%' OR image ILIKE '%meat_seafood_logo%')
  AND (LOWER(name) LIKE '%mutton%' OR LOWER(name) LIKE '%goat%');

UPDATE products
SET image = '/assets/images/products/kc_seer_fish.jpg', version = COALESCE(version, 1) + 1, updated_at = NOW()
WHERE service_type = 'meat_seafood'
  AND (image IS NULL OR image = '' OR image ILIKE '%kari_and_catch_logo%' OR image ILIKE '%meat_seafood_logo%')
  AND (LOWER(name) LIKE '%seer%' OR LOWER(name) LIKE '%vanjaram%' OR LOWER(name) LIKE '%fish%');

UPDATE products
SET image = '/assets/images/products/kc_prawns.jpg', version = COALESCE(version, 1) + 1, updated_at = NOW()
WHERE service_type = 'meat_seafood'
  AND (image IS NULL OR image = '' OR image ILIKE '%kari_and_catch_logo%' OR image ILIKE '%meat_seafood_logo%')
  AND LOWER(name) LIKE '%prawn%';

UPDATE products
SET image = '/assets/images/products/kc_blue_crab.jpg', version = COALESCE(version, 1) + 1, updated_at = NOW()
WHERE service_type = 'meat_seafood'
  AND (image IS NULL OR image = '' OR image ILIKE '%kari_and_catch_logo%' OR image ILIKE '%meat_seafood_logo%')
  AND (LOWER(name) LIKE '%crab%' OR LOWER(name) LIKE '%nandu%' OR LOWER(name) LIKE '%seafood%');

-- 2. Replace blue Thulirva placeholder graphic on BOTH KC & Thulirva Eggs products
UPDATE products
SET image = '/assets/images/products/country_eggs.jpg', version = COALESCE(version, 1) + 1, updated_at = NOW()
WHERE (image IS NULL OR image = '' OR image ILIKE '%prod_daily_essentials_eggs%' OR image ILIKE '%kari_and_catch_logo%' OR image ILIKE '%meat_seafood_logo%')
  AND (LOWER(name) LIKE '%country egg%' OR LOWER(name) LIKE '%nattu kozhi mutta%' OR LOWER(name) LIKE '%free-range pasture farm eggs%');

UPDATE products
SET image = '/assets/images/products/white_eggs.jpg', version = COALESCE(version, 1) + 1, updated_at = NOW()
WHERE (image IS NULL OR image = '' OR image ILIKE '%prod_daily_essentials_eggs%' OR image ILIKE '%kari_and_catch_logo%' OR image ILIKE '%meat_seafood_logo%')
  AND LOWER(name) LIKE '%white egg%';

-- 3. Fix KC Categories & Thulirva Eggs Category using logos or blue placeholder
DO $$
DECLARE
    rec RECORD;
    new_img TEXT;
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'categories') THEN
        FOR rec IN SELECT id, LOWER(COALESCE(slug, '')) AS s, LOWER(COALESCE(name, '')) AS n,
                          COALESCE(image, '') AS img, COALESCE(service_type, 'daily_essentials') AS svc
                   FROM categories
        LOOP
            new_img := NULL;
            IF rec.img = '' OR rec.img ILIKE '%meat_seafood_logo%' OR rec.img ILIKE '%kari_and_catch_logo%' OR rec.img ILIKE '%prod_daily_essentials_eggs%' THEN
                IF rec.s = 'fresh_chicken' OR rec.n = 'fresh chicken' THEN
                    new_img := '/assets/images/products/kc_fresh_chicken.jpg';
                ELSIF rec.s = 'country_chicken' OR rec.n LIKE '%country chicken%' THEN
                    new_img := '/assets/images/products/kc_country_chicken.jpg';
                ELSIF rec.s = 'mutton' OR rec.n LIKE '%mutton%' THEN
                    new_img := '/assets/images/products/kc_mutton.jpg';
                ELSIF rec.s = 'fish' OR rec.n LIKE '%fish%' THEN
                    new_img := '/assets/images/products/kc_seer_fish.jpg';
                ELSIF rec.s = 'prawns' OR rec.n LIKE '%prawn%' THEN
                    new_img := '/assets/images/products/kc_prawns.jpg';
                ELSIF rec.s = 'seafood' OR rec.n LIKE '%seafood%' THEN
                    new_img := '/assets/images/products/kc_blue_crab.jpg';
                ELSIF rec.s IN ('kc_eggs', 'eggs') OR rec.n LIKE '%egg%' THEN
                    new_img := '/assets/images/products/country_eggs.jpg';
                ELSIF rec.s = 'ready_to_cook' OR rec.n LIKE '%ready%cook%' THEN
                    new_img := '/assets/images/products/kc_malabar_chicken_fry.jpg';
                END IF;
            END IF;
            IF new_img IS NOT NULL THEN
                UPDATE categories
                SET image = new_img,
                    category_image = new_img,
                    website_image = new_img,
                    mobile_image = new_img,
                    updated_at = NOW()
                WHERE id = rec.id;
            END IF;
        END LOOP;
    END IF;
END $$;

-- 4. Fix KC Banner #2 (logo as banner) & Thulirva Banner #1 (missing home_clean_bg.png)
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'banners') THEN
        UPDATE banners
        SET image = '/assets/images/banners/kc_hero_banner.jpg', updated_at = NOW()
        WHERE COALESCE(service_type, '') = 'meat_seafood'
          AND (image IS NULL OR image = '' OR image ILIKE '%kari_and_catch_logo%' OR image ILIKE '%meat_seafood_logo%');

        UPDATE banners
        SET image = '/assets/images/home_hero_banner.jpg', updated_at = NOW()
        WHERE image ILIKE '%home_clean_bg%';
    END IF;

    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'offers') THEN
        UPDATE offers
        SET banner_image = '/assets/images/home_hero_banner.jpg'
        WHERE banner_image ILIKE '%home_clean_bg%';
    END IF;
END $$;

