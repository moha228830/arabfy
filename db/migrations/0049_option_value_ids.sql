-- m18 catalog (spec 18.2, CAT-8, CAT-9): every option value has an id of its own, and a variant is the combination
-- of those ids, so renaming a value changes what the shopper reads and nothing the merchant keeps. A variant that
-- was sold is archived instead of deleted, and one combination can be switched off. Runs as arabfy_migrator.
-- Backward-compatible by construction (SCL-14): new table, new columns with defaults, the name arrays stay filled
-- and stay what the storefront views read. Their removal is a later `-- contract:` step.
--
--   option_position  which option of the product the value belongs to (0 to 2), in catalog_product_options
--   position         the value's place inside its option
--   archived_at      a value removed from the option that a sold variant still names: kept so its name still reads
CREATE TABLE catalog_option_values (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  product_id uuid NOT NULL,
  option_position smallint NOT NULL,
  position smallint NOT NULL,
  value_ar text NOT NULL DEFAULT '',
  value_en text NOT NULL DEFAULT '',
  archived_at timestamptz,
  PRIMARY KEY (store_id, id),
  FOREIGN KEY (store_id, product_id) REFERENCES catalog_products (store_id, id) ON DELETE CASCADE,
  CONSTRAINT catalog_option_values_option_check CHECK (option_position BETWEEN 0 AND 2),
  CONSTRAINT catalog_option_values_name_check CHECK (btrim(value_ar) <> '' OR btrim(value_en) <> '')
);
CREATE INDEX catalog_option_values_product_idx ON catalog_option_values (store_id, product_id, option_position, position);

ALTER TABLE catalog_option_values ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalog_option_values FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON catalog_option_values
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

ALTER TABLE catalog_variants
  ADD COLUMN option_value_ids uuid[] NOT NULL DEFAULT '{}',
  ADD COLUMN disabled boolean NOT NULL DEFAULT false,
  ADD COLUMN archived_at timestamptz;

-- The same combination of values once per product among the variants still on sale. An archived variant keeps its
-- combination and its SKU, and a new variant may take both again. The ids make the combination, so the index on the
-- names goes (a rename that swaps two names would trip it), and the SKU index gets the same exception under its name
-- (the module maps its violation by name).
CREATE UNIQUE INDEX catalog_variants_value_ids_key
  ON catalog_variants (store_id, product_id, option_value_ids)
  WHERE archived_at IS NULL AND cardinality(option_value_ids) > 0;

DROP INDEX catalog_variants_combination_key;

DROP INDEX catalog_variants_sku_key;
CREATE UNIQUE INDEX catalog_variants_sku_key ON catalog_variants (store_id, lower(sku)) WHERE sku IS NOT NULL AND archived_at IS NULL;

-- variant_count (and so `published`, and the cap of 100) counts the variants on sale: an archived one does not.
CREATE OR REPLACE FUNCTION catalog_variants_count() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF TG_OP IN ('DELETE', 'UPDATE') AND OLD.archived_at IS NULL THEN
    UPDATE public.catalog_products SET variant_count = variant_count - 1
     WHERE store_id = OLD.store_id AND id = OLD.product_id;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') AND NEW.archived_at IS NULL THEN
    UPDATE public.catalog_products SET variant_count = variant_count + 1
     WHERE store_id = NEW.store_id AND id = NEW.product_id;
  END IF;
  RETURN NULL;
END
$$;

CREATE FUNCTION catalog_variants_count_archive() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  UPDATE public.catalog_products SET variant_count = variant_count + CASE WHEN NEW.archived_at IS NULL THEN 1 ELSE -1 END
   WHERE store_id = NEW.store_id AND id = NEW.product_id;
  RETURN NULL;
END
$$;

CREATE TRIGGER catalog_variants_count_archive AFTER UPDATE OF archived_at ON catalog_variants
  FOR EACH ROW WHEN ((OLD.archived_at IS NULL) <> (NEW.archived_at IS NULL))
  EXECUTE FUNCTION catalog_variants_count_archive();

-- The storefront and the preview show the combinations that can be bought: not archived, not switched off.
CREATE OR REPLACE VIEW pub_catalog_products WITH (security_barrier = true) AS
SELECT p.store_id, p.id, p.handle, p.title_ar, p.title_en, p.description_ar, p.description_en,
       p.option_names_ar, p.option_names_en, p.fields, p.search_text, p.created_at,
       COALESCE((
         SELECT bool_or(v.available IS NULL OR v.available > 0)
         FROM catalog_variants v
         WHERE v.store_id = p.store_id AND v.product_id = p.id AND v.archived_at IS NULL AND NOT v.disabled
       ), false) AS in_stock,
       p.seo_title_ar, p.seo_title_en, p.seo_description_ar, p.seo_description_en
FROM catalog_products p
WHERE p.published;

CREATE OR REPLACE VIEW pub_catalog_variants WITH (security_barrier = true) AS
SELECT v.store_id, v.id, v.product_id, v.position, v.title_ar, v.title_en,
       v.option_values_ar, v.option_values_en, v.price_amount, v.compare_at_amount, v.sku,
       (v.available IS NULL OR v.available > 0) AS in_stock,
       s.currency
FROM catalog_variants v
JOIN catalog_products p ON p.store_id = v.store_id AND p.id = v.product_id AND p.published
JOIN store_profile s ON s.store_id = v.store_id
WHERE v.archived_at IS NULL AND NOT v.disabled;

CREATE OR REPLACE VIEW prev_catalog_products WITH (security_barrier = true) AS
SELECT p.store_id, p.id, p.handle, p.title_ar, p.title_en, p.description_ar, p.description_en,
       p.option_names_ar, p.option_names_en, p.fields, p.search_text, p.created_at,
       COALESCE((
         SELECT bool_or(v.available IS NULL OR v.available > 0)
         FROM catalog_variants v
         WHERE v.store_id = p.store_id AND v.product_id = p.id AND v.archived_at IS NULL AND NOT v.disabled
       ), false) AS in_stock,
       p.seo_title_ar, p.seo_title_en, p.seo_description_ar, p.seo_description_en,
       NOT p.published AS suggested
FROM catalog_products p
WHERE p.published OR (p.created_by_job IS NOT NULL AND p.status = 'draft' AND p.variant_count > 0);

CREATE OR REPLACE VIEW prev_catalog_variants WITH (security_barrier = true) AS
SELECT v.store_id, v.id, v.product_id, v.position, v.title_ar, v.title_en,
       v.option_values_ar, v.option_values_en, v.price_amount, v.compare_at_amount, v.sku,
       (v.available IS NULL OR v.available > 0) AS in_stock,
       s.currency
FROM catalog_variants v
JOIN catalog_products p ON p.store_id = v.store_id AND p.id = v.product_id
  AND (p.published OR (p.created_by_job IS NOT NULL AND p.status = 'draft' AND p.variant_count > 0))
JOIN store_profile s ON s.store_id = v.store_id
WHERE v.archived_at IS NULL AND NOT v.disabled;
