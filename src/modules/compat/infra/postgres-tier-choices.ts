// The model tier each store picked (migration 0023, store_build_settings): one row per store, in
// the store's own transaction, so a choice survives a restart and is never another store's.
import { sql } from 'kysely';
import type { Clock } from '../../../kernel/clock.ts';
import type { Database } from '../../../kernel/db/index.ts';
import type { TierChoices } from '../application/studio-port.ts';

export function createPostgresTierChoices(db: Pick<Database, 'withStore'>, clock: Clock): TierChoices {
  const get = (storeId: string): Promise<string | undefined> =>
    db.withStore(storeId, async (tx) => {
      const rows = await sql<{ tier_id: string }>`SELECT tier_id FROM store_build_settings WHERE store_id = ${storeId}`.execute(tx);
      return rows.rows[0]?.tier_id;
    });
  return {
    get,
    set: (storeId, tierId) =>
      db.withStore(storeId, async (tx) => {
        await sql`
          INSERT INTO store_build_settings (store_id, tier_id, updated_at) VALUES (${storeId}, ${tierId}, ${clock.now()})
          ON CONFLICT (store_id) DO UPDATE SET tier_id = EXCLUDED.tier_id, updated_at = EXCLUDED.updated_at`.execute(tx);
      }),
    // One transaction per store: a list is a handful of stores, and no statement may span two.
    async many(storeIds) {
      const picked = new Map<string, string>();
      await Promise.all(
        storeIds.map(async (storeId) => {
          const tier = await get(storeId);
          if (tier !== undefined) picked.set(storeId, tier);
        }),
      );
      return picked;
    },
  };
}
