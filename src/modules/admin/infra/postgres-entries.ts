// The entry records on Postgres. Inside a store they run through withStore (the application role,
// row level security on), so an entry and its audit line are one transaction of that store. The
// two lookups that name no store (a bearer token's entry, an admin's live entries) use the platform
// role, which reads this table through the policy of migration 0026 and writes nothing.
import { sql } from 'kysely';
import type { Database } from '../../../kernel/db/index.ts';
import type { EntryRecord, EntryStore } from '../application/ports.ts';

interface Row {
  store_id: string;
  id: string;
  admin_account_id: string;
  reason: string;
  started_at: Date;
  expires_at: Date;
  ended_at: Date | null;
}

const toEntry = (row: Row): EntryRecord => ({
  storeId: row.store_id,
  id: row.id,
  adminAccountId: row.admin_account_id,
  reason: row.reason,
  startedAt: row.started_at,
  expiresAt: row.expires_at,
  endedAt: row.ended_at ?? undefined,
});

export function createPostgresEntries(db: Pick<Database, 'withStore' | 'withPlatform'>): EntryStore {
  return {
    inStore: (storeId, work) =>
      db.withStore(storeId, (tx) =>
        work({
          async insertEntry(e) {
            await sql`
              INSERT INTO admin_impersonations (store_id, id, admin_account_id, reason, token_hash, started_at, expires_at)
              VALUES (${storeId}, ${e.id}, ${e.adminAccountId}, ${e.reason}, ${e.tokenHash}, ${e.startedAt}, ${e.expiresAt})`.execute(tx);
          },
          async liveEntry(adminAccountId, now) {
            const r = await sql<Row>`
              SELECT store_id, id, admin_account_id, reason, started_at, expires_at, ended_at FROM admin_impersonations
               WHERE store_id = ${storeId} AND admin_account_id = ${adminAccountId} AND ended_at IS NULL AND expires_at > ${now}
               ORDER BY started_at DESC LIMIT 1`.execute(tx);
            const row = r.rows[0];
            return row === undefined ? undefined : toEntry(row);
          },
          async endEntry(id, now) {
            const r = await sql`UPDATE admin_impersonations SET ended_at = ${now} WHERE store_id = ${storeId} AND id = ${id} AND ended_at IS NULL`.execute(tx);
            return (r.numAffectedRows ?? 0n) === 1n;
          },
          async entries() {
            const r = await sql<Row>`
              SELECT store_id, id, admin_account_id, reason, started_at, expires_at, ended_at FROM admin_impersonations
               WHERE store_id = ${storeId} ORDER BY started_at DESC, id DESC LIMIT 200`.execute(tx);
            return r.rows.map(toEntry);
          },
          async audit(line) {
            await sql`
              INSERT INTO audit_log (store_id, id, actor_id, actor_kind, action, entity_type, entity_id, details, created_at)
              VALUES (${storeId}, ${line.id}, ${line.adminAccountId}, 'platform_admin', ${line.action}, 'store', ${line.entryId}::uuid,
                      ${JSON.stringify(line.details)}::jsonb, ${line.at})`.execute(tx);
          },
        }),
      ),

    async byTokenHash(tokenHash, now) {
      const r = await db.withPlatform((tx) =>
        sql<Row>`
          SELECT store_id, id, admin_account_id, reason, started_at, expires_at, ended_at FROM admin_impersonations
           WHERE token_hash = ${tokenHash} AND ended_at IS NULL AND expires_at > ${now}`.execute(tx),
      );
      const row = r.rows[0];
      return row === undefined ? undefined : toEntry(row);
    },

    async liveEntriesOf(adminAccountId, now) {
      const r = await db.withPlatform((tx) =>
        sql<Row>`
          SELECT store_id, id, admin_account_id, reason, started_at, expires_at, ended_at FROM admin_impersonations
           WHERE admin_account_id = ${adminAccountId} AND ended_at IS NULL AND expires_at > ${now}
           ORDER BY started_at DESC`.execute(tx),
      );
      return r.rows.map(toEntry);
    },
  };
}
