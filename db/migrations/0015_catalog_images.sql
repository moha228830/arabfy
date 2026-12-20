-- m4 catalog images: a product's picture now knows which stored file it is.
-- Runs as arabfy_migrator. Backward-compatible by construction (spec 6): one
-- nullable column, one foreign key and one index on a table the storefront reads
-- through pub_catalog_product_images, whose columns do not change.
--
-- `src` stays what the storefront prints: the media host's address of the file,
-- written when the picture is attached. `media_id` says which file of the store's
-- media library it is, so the panel can show what is attached, a picture is
-- attached once per product, and a file taken out of the library takes its
-- places with it (the product page never shows a picture that is gone).
-- Rows written before this migration have no media_id and are left alone.
--
-- The foreign key holds the store id as well as the file id: a picture row of
-- one store can never name another store's file, whatever the code does.

ALTER TABLE catalog_product_images ADD COLUMN media_id uuid;

ALTER TABLE catalog_product_images
  ADD CONSTRAINT catalog_product_images_media_fkey
  FOREIGN KEY (store_id, media_id) REFERENCES media_objects (store_id, id) ON DELETE CASCADE;

CREATE UNIQUE INDEX catalog_product_images_media_key
  ON catalog_product_images (store_id, product_id, media_id) WHERE media_id IS NOT NULL;
