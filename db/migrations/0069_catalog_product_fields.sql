-- m22 catalog (spec 18.5, CAT-17 to CAT-20): more of what a product and a variant say, and when a product is on sale.
-- Runs as arabfy_migrator. Expand only: columns with defaults, one function. Nothing is dropped or renamed.
--
--   * product: brand, tags, a schedule (publish_at, unpublish_at), pre-order (with the date it is expected),
--     selling by weight (a unit counted in whole numbers, with a step and a minimum) and the least and most of one line;
--   * variant: cost (never read by a storefront view), barcode, weight in grams and a picture of its own.
--
-- `catalog_live` is how the schedule is read: from the clock of the transaction, on every read, so no job has to
-- run at the boundary minute and none can race it. The start is inclusive and the end is exclusive: a product
-- published at 10:00 shows at 10:00:00 and one unpublished at 10:00 is gone at 10:00:00.
CREATE FUNCTION catalog_live(p_publish timestamptz, p_unpublish timestamptz) RETURNS boolean
LANGUAGE sql
STABLE
PARALLEL SAFE
AS $$
  SELECT (p_publish IS NULL OR p_publish <= now()) AND (p_unpublish IS NULL OR now() < p_unpublish)
$$;
GRANT EXECUTE ON FUNCTION catalog_live(timestamptz, timestamptz) TO arabfy_app, arabfy_render, arabfy_platform;

ALTER TABLE catalog_products
  ADD COLUMN brand text NOT NULL DEFAULT '',
  ADD COLUMN tags text[] NOT NULL DEFAULT '{}',
  ADD COLUMN publish_at timestamptz,
  ADD COLUMN unpublish_at timestamptz,
  ADD COLUMN preorder boolean NOT NULL DEFAULT false,
  ADD COLUMN preorder_expected_on date,
  ADD COLUMN sold_by_weight boolean NOT NULL DEFAULT false,
  ADD COLUMN unit_ar text NOT NULL DEFAULT '',
  ADD COLUMN unit_en text NOT NULL DEFAULT '',
  ADD COLUMN quantity_step integer NOT NULL DEFAULT 1,
  ADD COLUMN min_quantity integer NOT NULL DEFAULT 1,
  ADD COLUMN max_quantity integer,
  ADD CONSTRAINT catalog_products_brand_check CHECK (char_length(brand) <= 100),
  ADD CONSTRAINT catalog_products_tags_check CHECK (cardinality(tags) <= 30),
  ADD CONSTRAINT catalog_products_schedule_check CHECK (publish_at IS NULL OR unpublish_at IS NULL OR publish_at < unpublish_at),
  ADD CONSTRAINT catalog_products_unit_check CHECK (char_length(unit_ar) <= 30 AND char_length(unit_en) <= 30),
  ADD CONSTRAINT catalog_products_quantity_rules_check CHECK (
    quantity_step BETWEEN 1 AND 1000000 AND min_quantity BETWEEN 1 AND 1000000
    AND (max_quantity IS NULL OR (max_quantity >= min_quantity AND max_quantity <= 1000000))
    AND min_quantity % quantity_step = 0
    AND (max_quantity IS NULL OR max_quantity % quantity_step = 0)
  );

-- Products that carry a schedule: what the page revision of 0076 counts.
CREATE INDEX catalog_products_schedule_idx ON catalog_products (store_id)
  WHERE publish_at IS NOT NULL OR unpublish_at IS NOT NULL;

ALTER TABLE catalog_variants
  ADD COLUMN cost_amount bigint,
  ADD COLUMN barcode text NOT NULL DEFAULT '',
  ADD COLUMN weight_grams integer,
  ADD COLUMN image_id uuid,
  ADD CONSTRAINT catalog_variants_cost_check CHECK (cost_amount IS NULL OR cost_amount >= 0),
  ADD CONSTRAINT catalog_variants_barcode_check CHECK (char_length(barcode) <= 64),
  ADD CONSTRAINT catalog_variants_weight_check CHECK (weight_grams IS NULL OR weight_grams BETWEEN 0 AND 1000000000),
  -- A picture of the product: taking the picture away takes it off the variant, not the variant away.
  ADD CONSTRAINT catalog_variants_image_fkey FOREIGN KEY (store_id, image_id)
    REFERENCES catalog_product_images (store_id, id) ON DELETE SET NULL (image_id);
