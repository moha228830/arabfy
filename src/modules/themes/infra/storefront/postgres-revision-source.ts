// RevisionSource on Postgres (spec 11.6, 18.1): the store's page counter, one indexed row by primary key. The
// triggers of migration 0018 move it in the same transaction as every change to a public page.
import { sql } from 'kysely';
import type { Database } from '../../../../kernel/db/index.ts';
import type { RevisionSource } from '../../application/storefront/index.ts';

export function createPostgresRevisionSource(db: Database): RevisionSource {
  return {
    read: (storeId) =>
      db.withStore(storeId, async (tx) => {
        const row = await sql<{ revision: string }>`SELECT COALESCE((SELECT revision FROM store_revision WHERE store_id = ${storeId}), 0)::text AS revision`.execute(tx);
        return Number(row.rows[0]?.revision ?? 0);
      }),
  };
}
