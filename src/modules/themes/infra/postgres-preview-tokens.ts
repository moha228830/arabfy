// PreviewTokenStore on Postgres through withStore: the token's store is the
// transaction's store, so another store's token is simply not there. A busy or
// lost database is `unavailable` (503), as for every other storefront read.
import { sql } from 'kysely';
import type { Database } from '../../../kernel/db/index.ts';
import type { PreviewTokenStore } from '../application/preview-token.ts';
import { orUnavailable } from './storefront/unavailable.ts';

export function createPostgresPreviewTokenStore(db: Pick<Database, 'withStore'>): PreviewTokenStore {
  return {
    insert: (storeId, record) =>
      orUnavailable(() => db.withStore(storeId, async (tx) => {
        // Insert only when the version exists in this store: a missing one is
        // "not found", not a constraint error that would abort the transaction.
        const r = await sql`
          INSERT INTO preview_tokens (store_id, id, token_hash, theme_version_id, created_at, expires_at)
          SELECT ${storeId}, ${record.id}, ${record.tokenHash}, v.id, ${record.createdAt}, ${record.expiresAt}
          FROM theme_versions v
          WHERE v.store_id = ${storeId} AND v.id = ${record.versionId}`.execute(tx);
        return (r.numAffectedRows ?? 0n) === 1n;
      })),

    findVersionId: (storeId, tokenHash, now) =>
      orUnavailable(() => db.withStore(storeId, async (tx) => {
        const r = await sql<{ theme_version_id: string }>`
          SELECT theme_version_id FROM preview_tokens
          WHERE store_id = ${storeId} AND token_hash = ${tokenHash} AND expires_at > ${now}`.execute(tx);
        return r.rows[0]?.theme_version_id;
      })),
  };
}
