-- m18 catalog (spec 18.2, CAT-12): the product list pages by (created_at, id), newest first, so each page is one
-- range scan whatever its depth; the same with a status named. And the two questions "has an order named this
-- variant, this product" that archiving and deleting ask, which no index served. Runs as arabfy_migrator.
CREATE INDEX catalog_products_list_idx ON catalog_products (store_id, created_at DESC, id DESC);
CREATE INDEX catalog_products_status_list_idx ON catalog_products (store_id, status, created_at DESC, id DESC);
CREATE INDEX order_lines_variant_idx ON order_lines (store_id, variant_id);
CREATE INDEX order_lines_product_idx ON order_lines (store_id, product_id);
