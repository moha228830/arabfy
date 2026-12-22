// The statements behind the clean-up of a failed job's drafts (spec 12.2): what is known of each draft the job
// made, and the removal of the ones the use case decided on. The decision is the use case's; this only reads
// facts and deletes ids. Everything runs on the store's transaction, so row level security is on.
import { sql } from 'kysely';
import type { Tx } from '../../../kernel/db/index.ts';
import type { CatalogTransaction } from '../application/ports.ts';
import { isUuid } from '../domain/stock.ts';

type DraftMethods = Pick<CatalogTransaction, 'actingAsAi' | 'jobProductFacts' | 'jobCollectionFacts' | 'deleteProducts' | 'deleteCollections'>;

interface ProductFactsRow {
  readonly id: string;
  readonly status: string;
  readonly touched_by_person: boolean;
  readonly referenced: boolean;
  readonly in_other_collection: boolean;
}

interface CollectionFactsRow {
  readonly id: string;
  readonly status: string;
  readonly touched_by_person: boolean;
}

export function draftMethods(tx: Tx, storeId: string): DraftMethods {
  return {
    async actingAsAi() {
      await sql`SELECT set_config('app.actor_kind', 'ai_job', true)`.execute(tx);
    },

    async jobProductFacts(jobId) {
      if (!isUuid(jobId)) return [];
      const r = await sql<ProductFactsRow>`
        SELECT p.id, p.status, p.touched_by_person,
          (EXISTS (SELECT 1 FROM cart_lines l JOIN catalog_variants v ON v.store_id = l.store_id AND v.id = l.variant_id
                    WHERE v.store_id = p.store_id AND v.product_id = p.id)
           OR EXISTS (SELECT 1 FROM order_lines o WHERE o.store_id = p.store_id AND o.product_id = p.id)
           OR EXISTS (SELECT 1 FROM inventory_levels i JOIN catalog_variants v ON v.store_id = i.store_id AND v.id = i.variant_id
                       WHERE v.store_id = p.store_id AND v.product_id = p.id)
           OR EXISTS (SELECT 1 FROM catalog_product_redirects d WHERE d.store_id = p.store_id AND d.product_id = p.id)
           OR EXISTS (SELECT 1 FROM content_entries e WHERE e.store_id = p.store_id AND position(p.id::text in e.field_values::text) > 0
                       AND NOT (e.created_by_job IS NOT DISTINCT FROM ${jobId}::uuid AND e.status = 'draft' AND NOT e.touched_by_person))) AS referenced,
          EXISTS (SELECT 1 FROM catalog_collection_products cp JOIN catalog_collections c ON c.store_id = cp.store_id AND c.id = cp.collection_id
                   WHERE cp.store_id = p.store_id AND cp.product_id = p.id
                     AND NOT (c.created_by_job IS NOT DISTINCT FROM ${jobId}::uuid AND c.status = 'draft' AND NOT c.touched_by_person)) AS in_other_collection
        FROM catalog_products p
        WHERE p.store_id = ${storeId} AND p.created_by_job = ${jobId}::uuid
        ORDER BY p.created_at, p.id`.execute(tx);
      return r.rows.map((row) => ({
        id: row.id,
        status: row.status,
        touchedByPerson: row.touched_by_person,
        referenced: row.referenced,
        inOtherCollection: row.in_other_collection,
      }));
    },

    async jobCollectionFacts(jobId) {
      if (!isUuid(jobId)) return [];
      const r = await sql<CollectionFactsRow>`
        SELECT c.id, c.status, c.touched_by_person FROM catalog_collections c
        WHERE store_id = ${storeId} AND created_by_job = ${jobId}::uuid ORDER BY created_at, id`.execute(tx);
      return r.rows.map((row) => ({ id: row.id, status: row.status, touchedByPerson: row.touched_by_person }));
    },

    async deleteProducts(ids) {
      if (ids.length === 0) return;
      await sql`DELETE FROM catalog_products WHERE store_id = ${storeId} AND id = ANY(${[...ids]}::uuid[])`.execute(tx);
    },

    async deleteCollections(ids) {
      if (ids.length === 0) return;
      await sql`DELETE FROM catalog_collections WHERE store_id = ${storeId} AND id = ANY(${[...ids]}::uuid[])`.execute(tx);
    },
  };
}
