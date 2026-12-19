// Two facts about a store the storefront reader does not give: whether it has a
// profile yet (a store just created has none, and the reader refuses one without),
// and which content types it has defined. Both from the published views (spec §9.4),
// names only: the model needs to know what exists, not the entries.
import { sql } from 'kysely';
import type { Database } from '../../../../kernel/db/index.ts';

export interface StoreFacts {
  hasProfile(storeId: string): Promise<boolean>;
  contentTypes(storeId: string): Promise<readonly string[]>;
}

export function createPostgresStoreFacts(db: Pick<Database, 'withStore'>): StoreFacts {
  return {
    async hasProfile(storeId) {
      return db.withStore(storeId, async (tx) => {
        const r = await sql<{ present: boolean }>`
          SELECT EXISTS (SELECT 1 FROM pub_stores_profile WHERE store_id = ${storeId}) AS present`.execute(tx);
        return r.rows[0]?.present === true;
      });
    },
    async contentTypes(storeId) {
      return db.withStore(storeId, async (tx) => {
        const r = await sql<{ handle: string }>`
          SELECT handle FROM pub_content_types WHERE store_id = ${storeId} ORDER BY handle LIMIT 100`.execute(tx);
        return r.rows.map((row) => row.handle);
      });
    },
  };
}
