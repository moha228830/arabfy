// The collection and search statements of the catalog on Postgres.
import { sql } from 'kysely';
import type { Tx } from '../../../kernel/db/index.ts';
import type { CatalogTransaction, CollectionPatch } from '../application/ports.ts';
import { isUuid } from '../domain/stock.ts';
import { toCollection, toStatus, type CollectionRow } from './rows.ts';

type CollectionMethods = Pick<
  CatalogTransaction,
  'collections' | 'collection' | 'insertCollection' | 'updateCollection' | 'countProducts' | 'setCollectionProducts' | 'search'
>;

const COLLECTION = sql`c.id, c.handle, c.status, c.title_ar, c.title_en, c.description_ar, c.description_en, c.created_by_job, c.parent_id, c.kind, c.conditions,
  ARRAY(SELECT cp.product_id FROM catalog_collection_products cp
         WHERE cp.store_id = c.store_id AND cp.collection_id = c.id ORDER BY cp.position, cp.product_id) AS product_ids`;

interface HitRow {
  readonly id: string;
  readonly handle: string;
  readonly status: string;
  readonly title_ar: string;
  readonly title_en: string;
}

export function collectionMethods(tx: Tx, storeId: string): CollectionMethods {
  return {
    async collections() {
      const r = await sql<CollectionRow>`SELECT ${COLLECTION} FROM catalog_collections c WHERE c.store_id = ${storeId} ORDER BY c.position, c.created_at, c.id`.execute(tx);
      return r.rows.map(toCollection);
    },

    async collection(id) {
      if (!isUuid(id)) return undefined;
      const r = await sql<CollectionRow>`SELECT ${COLLECTION} FROM catalog_collections c WHERE c.store_id = ${storeId} AND c.id = ${id}`.execute(tx);
      const row = r.rows[0];
      return row === undefined ? undefined : toCollection(row);
    },

    async insertCollection(c) {
      await sql`
        INSERT INTO catalog_collections (store_id, id, handle, status, title_ar, title_en, description_ar, description_en, created_by_job, parent_id, kind, conditions)
        VALUES (${storeId}, ${c.id}, ${c.handle}, ${c.status}, ${c.titleAr}, ${c.titleEn}, ${c.descriptionAr}, ${c.descriptionEn}, ${c.createdByJob ?? null}::uuid,
                ${c.parentId ?? null}::uuid, ${c.kind ?? 'manual'}, ${JSON.stringify(c.conditions ?? {})}::jsonb)`.execute(tx);
    },

    async updateCollection(id, patch: CollectionPatch) {
      const set = [
        ...(patch.handle === undefined ? [] : [sql`handle = ${patch.handle}`]),
        ...(patch.status === undefined ? [] : [sql`status = ${toStatus(patch.status)}`]),
        ...(patch.titleAr === undefined ? [] : [sql`title_ar = ${patch.titleAr}`]),
        ...(patch.titleEn === undefined ? [] : [sql`title_en = ${patch.titleEn}`]),
        ...(patch.descriptionAr === undefined ? [] : [sql`description_ar = ${patch.descriptionAr}`]),
        ...(patch.descriptionEn === undefined ? [] : [sql`description_en = ${patch.descriptionEn}`]),
        ...(patch.parentId === undefined ? [] : [sql`parent_id = ${patch.parentId}::uuid`]),
        ...(patch.kind === undefined ? [] : [sql`kind = ${patch.kind}`]),
        ...(patch.conditions === undefined ? [] : [sql`conditions = ${JSON.stringify(patch.conditions ?? {})}::jsonb`]),
      ];
      if (set.length === 0) return;
      await sql`UPDATE catalog_collections SET ${sql.join(set)} WHERE store_id = ${storeId} AND id = ${id}`.execute(tx);
    },

    async countProducts(ids) {
      if (ids.length === 0) return 0;
      if (!ids.every(isUuid)) return -1;
      const r = await sql<{ n: string }>`SELECT count(*) AS n FROM catalog_products WHERE store_id = ${storeId} AND id = ANY(${[...ids]}::uuid[])`.execute(tx);
      return Number(r.rows[0]?.n ?? 0);
    },

    async setCollectionProducts(collectionId, productIds) {
      await sql`DELETE FROM catalog_collection_products WHERE store_id = ${storeId} AND collection_id = ${collectionId}`.execute(tx);
      if (productIds.length === 0) return;
      await sql`
        INSERT INTO catalog_collection_products (store_id, collection_id, product_id, position)
        SELECT ${storeId}, ${collectionId}, t.product_id, t.position
        FROM unnest(${[...productIds]}::uuid[]) WITH ORDINALITY AS t (product_id, position)`.execute(tx);
    },

    // The query is folded by the database function that folded the stored text, then its LIKE
    // characters are made plain (escape character !), so "50%" and "_" mean what they say.
    async search(q, limit) {
      const r = await sql<HitRow>`
        WITH folded AS (
          SELECT n, replace(replace(replace(n, '!', '!!'), '%', '!%'), '_', '!_') AS pattern
          FROM (SELECT catalog_search_normalize(${q}::text) AS n) f
        )
        SELECT p.id, p.handle, p.status, p.title_ar, p.title_en
        FROM catalog_products p, folded
        WHERE p.store_id = ${storeId} AND folded.n <> ''
          AND (p.search_text LIKE '%' || folded.pattern || '%' ESCAPE '!'
               OR EXISTS (SELECT 1 FROM catalog_variants v
                           WHERE v.store_id = p.store_id AND v.product_id = p.id AND v.sku IS NOT NULL
                             AND catalog_search_normalize(v.sku) LIKE '%' || folded.pattern || '%' ESCAPE '!'))
        ORDER BY strpos(p.search_text, folded.n) = 0, strpos(p.search_text, folded.n), p.created_at DESC, p.id DESC
        LIMIT ${limit}`.execute(tx);
      return r.rows.map((row) => ({ id: row.id, handle: row.handle, status: toStatus(row.status), titleAr: row.title_ar, titleEn: row.title_en }));
    },
  };
}
