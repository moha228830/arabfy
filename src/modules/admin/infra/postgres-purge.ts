// The erasure after a store is deleted (SEC-12). The store ids come from the platform role (a deleted
// store has no owner left to open it); the erasure itself is one function of migration 0026, called in
// that store's own transaction, which refuses any store that is not deleted.
import { sql } from 'kysely';
import type { Database } from '../../../kernel/db/index.ts';
import type { PurgeRepository } from '../application/ports.ts';

export function createPostgresPurge(db: Pick<Database, 'withStore' | 'withPlatform'>): PurgeRepository {
  return {
    async unpurged() {
      const r = await db.withPlatform((tx) =>
        sql<{ id: string }>`SELECT id FROM stores WHERE status = 'deleted' AND data_purged_at IS NULL ORDER BY deleted_at, id`.execute(tx),
      );
      return r.rows.map((row) => row.id);
    },

    async purge(storeId, at) {
      await db.withStore(storeId, (tx) => sql`SELECT purge_store_data(${storeId}::uuid, ${at}::timestamptz)`.execute(tx));
    },
  };
}
