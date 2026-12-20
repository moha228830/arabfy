// The picture statements of the catalog on Postgres. Everything runs on the store's transaction, so row
// level security is on and the store id in each statement is the same one it checks.
import { sql, type RawBuilder } from 'kysely';
import type { Tx } from '../../../kernel/db/index.ts';
import type { CatalogTransaction } from '../application/ports.ts';

type ImageMethods = Pick<CatalogTransaction, 'insertImage' | 'updateImage' | 'positionImages' | 'deleteImage'>;

export function imageMethods(tx: Tx, storeId: string): ImageMethods {
  return {
    async insertImage(productId, image) {
      await sql`
        INSERT INTO catalog_product_images (store_id, id, product_id, position, src, alt_ar, alt_en, width, height, media_id)
        VALUES (${storeId}, ${image.id}, ${productId}, ${image.position}, ${image.src}, ${image.altAr}, ${image.altEn}, ${image.width}, ${image.height}, ${image.mediaId})`.execute(tx);
    },

    async updateImage(imageId, patch) {
      const set: RawBuilder<unknown>[] = [];
      if (patch.altAr !== undefined) set.push(sql`alt_ar = ${patch.altAr}`);
      if (patch.altEn !== undefined) set.push(sql`alt_en = ${patch.altEn}`);
      if (set.length === 0) return;
      await sql`UPDATE catalog_product_images SET ${sql.join(set)} WHERE store_id = ${storeId} AND id = ${imageId}`.execute(tx);
    },

    async positionImages(positions) {
      if (positions.length === 0) return;
      await sql`
        UPDATE catalog_product_images i SET position = t.position
        FROM unnest(${positions.map((p) => p.id)}::uuid[], ${positions.map((p) => p.position)}::integer[]) AS t (id, position)
        WHERE i.store_id = ${storeId} AND i.id = t.id`.execute(tx);
    },

    async deleteImage(imageId) {
      await sql`DELETE FROM catalog_product_images WHERE store_id = ${storeId} AND id = ${imageId}`.execute(tx);
    },
  };
}
