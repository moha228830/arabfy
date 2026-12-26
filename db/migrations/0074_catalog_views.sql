-- m22 catalog (spec 18.5): what the storefront and the preview read. Runs as arabfy_migrator.
--
-- Every view is the one it was, with its columns in their places and new ones at the END (CREATE OR REPLACE VIEW), and:
--   * a product is shown only while its schedule holds (catalog_live, 0069): the clock of the transaction, read every time;
--   * a product that is open for pre-order counts as in stock;
--   * the new columns the theme may read. COST IS NOT ONE OF THEM: no view here names `cost_amount`.
-- The families are the same twice: pub_* for a store address, prev_* for a preview address (0040).

CREATE OR REPLACE VIEW pub_catalog_products WITH (security_barrier = true) AS
SELECT p.store_id, p.id, p.handle, p.title_ar, p.title_en, p.description_ar, p.description_en,
       p.option_names_ar, p.option_names_en, p.fields, p.search_text, p.created_at,
       COALESCE((
         SELECT bool_or(v.available IS NULL OR v.available > 0 OR p.preorder)
         FROM catalog_variants v
         WHERE v.store_id = p.store_id AND v.product_id = p.id AND v.archived_at IS NULL AND NOT v.disabled
       ), false) AS in_stock,
       p.seo_title_ar, p.seo_title_en, p.seo_description_ar, p.seo_description_en,
       p.brand, p.tags, p.preorder, p.preorder_expected_on, p.sold_by_weight, p.unit_ar, p.unit_en,
       p.quantity_step AS buy_step, p.min_quantity AS buy_min, p.max_quantity AS buy_max
FROM catalog_products p
WHERE p.published AND catalog_live(p.publish_at, p.unpublish_at);

CREATE OR REPLACE VIEW pub_catalog_variants WITH (security_barrier = true) AS
SELECT v.store_id, v.id, v.product_id, v.position, v.title_ar, v.title_en,
       v.option_values_ar, v.option_values_en, v.price_amount, v.compare_at_amount, v.sku,
       (v.available IS NULL OR v.available > 0 OR p.preorder) AS in_stock,
       s.currency,
       v.barcode, v.weight_grams, v.image_id
FROM catalog_variants v
JOIN catalog_products p ON p.store_id = v.store_id AND p.id = v.product_id AND p.published AND catalog_live(p.publish_at, p.unpublish_at)
JOIN store_profile s ON s.store_id = v.store_id
WHERE v.archived_at IS NULL AND NOT v.disabled;

CREATE OR REPLACE VIEW pub_catalog_product_images WITH (security_barrier = true) AS
SELECT i.store_id, i.id, i.product_id, i.position, i.src, i.alt_ar, i.alt_en, i.width, i.height
FROM catalog_product_images i
JOIN catalog_products p ON p.store_id = i.store_id AND p.id = i.product_id AND p.published AND catalog_live(p.publish_at, p.unpublish_at);

CREATE OR REPLACE VIEW pub_catalog_collection_products WITH (security_barrier = true) AS
SELECT cp.store_id, cp.collection_id, cp.product_id, cp.position,
       c.handle AS collection_handle, p.created_at AS product_created_at
FROM catalog_collection_products cp
JOIN catalog_collections c ON c.store_id = cp.store_id AND c.id = cp.collection_id AND c.status = 'active'
JOIN catalog_products p ON p.store_id = cp.store_id AND p.id = cp.product_id AND p.published AND catalog_live(p.publish_at, p.unpublish_at);

CREATE OR REPLACE VIEW pub_catalog_collections WITH (security_barrier = true) AS
SELECT c.store_id, c.id, c.handle, c.position, c.title_ar, c.title_en, c.description_ar, c.description_en,
       c.image_src, c.image_alt_ar, c.image_alt_en, c.image_width, c.image_height, c.fields, c.created_at,
       (SELECT count(*)::integer
          FROM catalog_collection_products cp
          JOIN catalog_products p ON p.store_id = cp.store_id AND p.id = cp.product_id AND p.published AND catalog_live(p.publish_at, p.unpublish_at)
         WHERE cp.store_id = c.store_id AND cp.collection_id = c.id
       ) AS product_count,
       c.parent_id,
       (SELECT pc.handle FROM catalog_collections pc WHERE pc.store_id = c.store_id AND pc.id = c.parent_id AND pc.status = 'active') AS parent_handle
FROM catalog_collections c
WHERE c.status = 'active';

-- Add-ons, custom fields: the published product's own.
CREATE VIEW pub_catalog_addon_groups WITH (security_barrier = true) AS
SELECT g.store_id, g.id, g.product_id, g.position, g.name_ar, g.name_en, g.min_choices, g.max_choices, g.required, s.currency
FROM catalog_addon_groups g
JOIN store_profile s ON s.store_id = g.store_id
JOIN catalog_products p ON p.store_id = g.store_id AND p.id = g.product_id AND p.published AND catalog_live(p.publish_at, p.unpublish_at);

CREATE VIEW pub_catalog_addon_options WITH (security_barrier = true) AS
SELECT o.store_id, o.id, o.group_id, o.product_id, o.position, o.name_ar, o.name_en, o.price_delta_amount
FROM catalog_addon_options o
JOIN catalog_products p ON p.store_id = o.store_id AND p.id = o.product_id AND p.published AND catalog_live(p.publish_at, p.unpublish_at);

CREATE VIEW pub_catalog_field_defs WITH (security_barrier = true) AS
SELECT d.store_id, d.id, d.collection_id, d.key, d.position, d.name_ar, d.name_en, d.type, d.choices, d.filterable
FROM catalog_field_defs d
JOIN catalog_collections c ON c.store_id = d.store_id AND c.id = d.collection_id AND c.status = 'active';

CREATE VIEW pub_catalog_field_values WITH (security_barrier = true) AS
SELECT f.store_id, f.product_id, f.def_id, d.key, d.type, d.collection_id, f.value_text, f.value_number, f.value_bool, f.value_date
FROM catalog_product_field_values f
JOIN catalog_field_defs d ON d.store_id = f.store_id AND d.id = f.def_id
JOIN catalog_products p ON p.store_id = f.store_id AND p.id = f.product_id AND p.published AND catalog_live(p.publish_at, p.unpublish_at);

-- The preview family: the same rows plus the AI's suggestions (0040).
CREATE OR REPLACE VIEW prev_catalog_products WITH (security_barrier = true) AS
SELECT p.store_id, p.id, p.handle, p.title_ar, p.title_en, p.description_ar, p.description_en,
       p.option_names_ar, p.option_names_en, p.fields, p.search_text, p.created_at,
       COALESCE((
         SELECT bool_or(v.available IS NULL OR v.available > 0 OR p.preorder)
         FROM catalog_variants v
         WHERE v.store_id = p.store_id AND v.product_id = p.id AND v.archived_at IS NULL AND NOT v.disabled
       ), false) AS in_stock,
       p.seo_title_ar, p.seo_title_en, p.seo_description_ar, p.seo_description_en,
       NOT p.published AS suggested,
       p.brand, p.tags, p.preorder, p.preorder_expected_on, p.sold_by_weight, p.unit_ar, p.unit_en,
       p.quantity_step AS buy_step, p.min_quantity AS buy_min, p.max_quantity AS buy_max
FROM catalog_products p
WHERE (p.published AND catalog_live(p.publish_at, p.unpublish_at)) OR (p.created_by_job IS NOT NULL AND p.status = 'draft' AND p.variant_count > 0);

CREATE OR REPLACE VIEW prev_catalog_variants WITH (security_barrier = true) AS
SELECT v.store_id, v.id, v.product_id, v.position, v.title_ar, v.title_en,
       v.option_values_ar, v.option_values_en, v.price_amount, v.compare_at_amount, v.sku,
       (v.available IS NULL OR v.available > 0 OR p.preorder) AS in_stock,
       s.currency,
       v.barcode, v.weight_grams, v.image_id
FROM catalog_variants v
JOIN catalog_products p ON p.store_id = v.store_id AND p.id = v.product_id
  AND ((p.published AND catalog_live(p.publish_at, p.unpublish_at)) OR (p.created_by_job IS NOT NULL AND p.status = 'draft' AND p.variant_count > 0))
JOIN store_profile s ON s.store_id = v.store_id
WHERE v.archived_at IS NULL AND NOT v.disabled;

CREATE OR REPLACE VIEW prev_catalog_product_images WITH (security_barrier = true) AS
SELECT i.store_id, i.id, i.product_id, i.position, i.src, i.alt_ar, i.alt_en, i.width, i.height
FROM catalog_product_images i
JOIN catalog_products p ON p.store_id = i.store_id AND p.id = i.product_id
  AND ((p.published AND catalog_live(p.publish_at, p.unpublish_at)) OR (p.created_by_job IS NOT NULL AND p.status = 'draft' AND p.variant_count > 0));

CREATE OR REPLACE VIEW prev_catalog_collection_products WITH (security_barrier = true) AS
SELECT cp.store_id, cp.collection_id, cp.product_id, cp.position,
       c.handle AS collection_handle, p.created_at AS product_created_at
FROM catalog_collection_products cp
JOIN catalog_collections c ON c.store_id = cp.store_id AND c.id = cp.collection_id
  AND (c.status = 'active' OR (c.created_by_job IS NOT NULL AND c.status = 'draft'))
JOIN catalog_products p ON p.store_id = cp.store_id AND p.id = cp.product_id
  AND ((p.published AND catalog_live(p.publish_at, p.unpublish_at)) OR (p.created_by_job IS NOT NULL AND p.status = 'draft' AND p.variant_count > 0));

CREATE OR REPLACE VIEW prev_catalog_collections WITH (security_barrier = true) AS
SELECT c.store_id, c.id, c.handle, c.position, c.title_ar, c.title_en, c.description_ar, c.description_en,
       c.image_src, c.image_alt_ar, c.image_alt_en, c.image_width, c.image_height, c.fields, c.created_at,
       (SELECT count(*)::integer
          FROM catalog_collection_products cp
          JOIN catalog_products p ON p.store_id = cp.store_id AND p.id = cp.product_id
            AND ((p.published AND catalog_live(p.publish_at, p.unpublish_at)) OR (p.created_by_job IS NOT NULL AND p.status = 'draft' AND p.variant_count > 0))
         WHERE cp.store_id = c.store_id AND cp.collection_id = c.id
       ) AS product_count,
       c.status <> 'active' AS suggested,
       c.parent_id,
       (SELECT pc.handle FROM catalog_collections pc WHERE pc.store_id = c.store_id AND pc.id = c.parent_id AND (pc.status = 'active' OR (pc.created_by_job IS NOT NULL AND pc.status = 'draft'))) AS parent_handle
FROM catalog_collections c
WHERE c.status = 'active' OR (c.created_by_job IS NOT NULL AND c.status = 'draft');

CREATE VIEW prev_catalog_addon_groups WITH (security_barrier = true) AS
SELECT g.store_id, g.id, g.product_id, g.position, g.name_ar, g.name_en, g.min_choices, g.max_choices, g.required, s.currency
FROM catalog_addon_groups g
JOIN store_profile s ON s.store_id = g.store_id
JOIN catalog_products p ON p.store_id = g.store_id AND p.id = g.product_id
  AND ((p.published AND catalog_live(p.publish_at, p.unpublish_at)) OR (p.created_by_job IS NOT NULL AND p.status = 'draft' AND p.variant_count > 0));

CREATE VIEW prev_catalog_addon_options WITH (security_barrier = true) AS
SELECT o.store_id, o.id, o.group_id, o.product_id, o.position, o.name_ar, o.name_en, o.price_delta_amount
FROM catalog_addon_options o
JOIN catalog_products p ON p.store_id = o.store_id AND p.id = o.product_id
  AND ((p.published AND catalog_live(p.publish_at, p.unpublish_at)) OR (p.created_by_job IS NOT NULL AND p.status = 'draft' AND p.variant_count > 0));

CREATE VIEW prev_catalog_field_defs WITH (security_barrier = true) AS
SELECT d.store_id, d.id, d.collection_id, d.key, d.position, d.name_ar, d.name_en, d.type, d.choices, d.filterable
FROM catalog_field_defs d
JOIN catalog_collections c ON c.store_id = d.store_id AND c.id = d.collection_id AND (c.status = 'active' OR (c.created_by_job IS NOT NULL AND c.status = 'draft'));

CREATE VIEW prev_catalog_field_values WITH (security_barrier = true) AS
SELECT f.store_id, f.product_id, f.def_id, d.key, d.type, d.collection_id, f.value_text, f.value_number, f.value_bool, f.value_date
FROM catalog_product_field_values f
JOIN catalog_field_defs d ON d.store_id = f.store_id AND d.id = f.def_id
JOIN catalog_products p ON p.store_id = f.store_id AND p.id = f.product_id
  AND ((p.published AND catalog_live(p.publish_at, p.unpublish_at)) OR (p.created_by_job IS NOT NULL AND p.status = 'draft' AND p.variant_count > 0));

REVOKE ALL ON pub_catalog_addon_groups, pub_catalog_addon_options, pub_catalog_field_defs, pub_catalog_field_values,
  prev_catalog_addon_groups, prev_catalog_addon_options, prev_catalog_field_defs, prev_catalog_field_values
  FROM PUBLIC, arabfy_app, arabfy_platform, arabfy_render;
GRANT SELECT ON pub_catalog_addon_groups, pub_catalog_addon_options, pub_catalog_field_defs, pub_catalog_field_values,
  prev_catalog_addon_groups, prev_catalog_addon_options, prev_catalog_field_defs, prev_catalog_field_values
  TO arabfy_app, arabfy_render;
