-- m15 preview shows the AI's suggestions (spec 11.4.1, EDT-9). Runs as arabfy_migrator. Backward-compatible:
-- new views only; the pub_* views the store address reads are not touched, so a customer's page can never
-- see one of these rows through them.
--
-- A SUGGESTION is a row the AI made (created_by_job, migration 0020: written once at birth, and always born a
-- draft) that is still a draft: the merchant has not approved it. The prev_* views are the pub_* views plus
-- those rows, with the same columns and one more at the end, `suggested`, true for a suggestion. A row the
-- merchant made and left as a draft is in neither set: only the AI's work is shown for review.
--
-- Who reads them is the application's rule, not the database's: the render role and the application role may
-- select from both families, and the storefront names prev_* only when the host is a preview address (a token
-- bound to the store). Row level security still limits every row to the session's store.

CREATE VIEW prev_catalog_products WITH (security_barrier = true) AS
SELECT p.store_id, p.id, p.handle, p.title_ar, p.title_en, p.description_ar, p.description_en,
       p.option_names_ar, p.option_names_en, p.fields, p.search_text, p.created_at,
       COALESCE((
         SELECT bool_or(v.available IS NULL OR v.available > 0)
         FROM catalog_variants v
         WHERE v.store_id = p.store_id AND v.product_id = p.id
       ), false) AS in_stock,
       p.seo_title_ar, p.seo_title_en, p.seo_description_ar, p.seo_description_en,
       NOT p.published AS suggested
FROM catalog_products p
WHERE p.published OR (p.created_by_job IS NOT NULL AND p.status = 'draft' AND p.variant_count > 0);

CREATE VIEW prev_catalog_variants WITH (security_barrier = true) AS
SELECT v.store_id, v.id, v.product_id, v.position, v.title_ar, v.title_en,
       v.option_values_ar, v.option_values_en, v.price_amount, v.compare_at_amount, v.sku,
       (v.available IS NULL OR v.available > 0) AS in_stock,
       s.currency
FROM catalog_variants v
JOIN catalog_products p ON p.store_id = v.store_id AND p.id = v.product_id
  AND (p.published OR (p.created_by_job IS NOT NULL AND p.status = 'draft' AND p.variant_count > 0))
JOIN store_profile s ON s.store_id = v.store_id;

CREATE VIEW prev_catalog_product_images WITH (security_barrier = true) AS
SELECT i.store_id, i.id, i.product_id, i.position, i.src, i.alt_ar, i.alt_en, i.width, i.height
FROM catalog_product_images i
JOIN catalog_products p ON p.store_id = i.store_id AND p.id = i.product_id
  AND (p.published OR (p.created_by_job IS NOT NULL AND p.status = 'draft' AND p.variant_count > 0));

CREATE VIEW prev_catalog_collection_products WITH (security_barrier = true) AS
SELECT cp.store_id, cp.collection_id, cp.product_id, cp.position,
       c.handle AS collection_handle, p.created_at AS product_created_at
FROM catalog_collection_products cp
JOIN catalog_collections c ON c.store_id = cp.store_id AND c.id = cp.collection_id
  AND (c.status = 'active' OR (c.created_by_job IS NOT NULL AND c.status = 'draft'))
JOIN catalog_products p ON p.store_id = cp.store_id AND p.id = cp.product_id
  AND (p.published OR (p.created_by_job IS NOT NULL AND p.status = 'draft' AND p.variant_count > 0));

CREATE VIEW prev_catalog_collections WITH (security_barrier = true) AS
SELECT c.store_id, c.id, c.handle, c.position, c.title_ar, c.title_en, c.description_ar, c.description_en,
       c.image_src, c.image_alt_ar, c.image_alt_en, c.image_width, c.image_height, c.fields, c.created_at,
       (SELECT count(*)::integer
          FROM catalog_collection_products cp
          JOIN catalog_products p ON p.store_id = cp.store_id AND p.id = cp.product_id
            AND (p.published OR (p.created_by_job IS NOT NULL AND p.status = 'draft' AND p.variant_count > 0))
         WHERE cp.store_id = c.store_id AND cp.collection_id = c.id
       ) AS product_count,
       c.status <> 'active' AS suggested
FROM catalog_collections c
WHERE c.status = 'active' OR (c.created_by_job IS NOT NULL AND c.status = 'draft');

CREATE VIEW prev_content_entries WITH (security_barrier = true) AS
SELECT e.store_id, e.id, e.type_id, t.handle AS type_handle, e.position, e.field_values, e.created_at,
       e.status <> 'active' AS suggested
FROM content_entries e
JOIN content_types t ON t.store_id = e.store_id AND t.id = e.type_id
WHERE e.status = 'active' OR (e.created_by_job IS NOT NULL AND e.status = 'draft');

CREATE VIEW prev_content_pages WITH (security_barrier = true) AS
SELECT store_id, id, handle, title_ar, title_en, body_ar, body_en, template,
       status <> 'active' AS suggested
FROM content_pages
WHERE status = 'active' OR (created_by_job IS NOT NULL AND status = 'draft');

-- The default privileges of migration 0001 give the application role write access to every new relation: taken away here.
REVOKE ALL ON prev_catalog_products, prev_catalog_variants, prev_catalog_product_images, prev_catalog_collection_products,
  prev_catalog_collections, prev_content_entries, prev_content_pages FROM PUBLIC, arabfy_app, arabfy_platform, arabfy_render;
GRANT SELECT ON prev_catalog_products, prev_catalog_variants, prev_catalog_product_images, prev_catalog_collection_products,
  prev_catalog_collections, prev_content_entries, prev_content_pages TO arabfy_app, arabfy_render;
