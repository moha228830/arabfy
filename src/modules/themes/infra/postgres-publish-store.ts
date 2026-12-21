// ThemePublishStore on Postgres, through the kernel's withStore: the app role,
// row level security on, one transaction per call. The status rules themselves
// (transitions, gate result, one published version) are the database's.
import { sql } from 'kysely';
import type { Database, Tx } from '../../../kernel/db/index.ts';
import {
  VERSION_STATUSES,
  type PublishTransaction,
  type ThemePublishStore,
  type ThemeVersionRecord,
  type VersionStatus,
} from '../application/publish-ports.ts';

interface VersionRow {
  readonly id: string;
  readonly status: string;
  readonly contract_version: number;
}

function toStatus(value: string): VersionStatus {
  const status = VERSION_STATUSES.find((s) => s === value);
  if (status === undefined) throw new Error(`unknown theme version status ${value}`);
  return status;
}

function toRecord(row: VersionRow): ThemeVersionRecord {
  return { id: row.id, status: toStatus(row.status), contractVersion: row.contract_version };
}

function publishTransaction(tx: Tx, storeId: string): PublishTransaction {
  return {
    async lockThemeState() {
      // The first publish in a store creates the row; two of them racing both
      // reach the lock, and the second waits for the first to finish.
      await sql`INSERT INTO theme_state (store_id) VALUES (${storeId}) ON CONFLICT (store_id) DO NOTHING`.execute(tx);
      await sql`SELECT 1 FROM theme_state WHERE store_id = ${storeId} FOR UPDATE`.execute(tx);
    },

    async version(id) {
      const r = await sql<VersionRow>`
        SELECT id, status, contract_version FROM theme_versions WHERE store_id = ${storeId} AND id = ${id}`.execute(tx);
      const row = r.rows[0];
      return row === undefined ? undefined : toRecord(row);
    },

    async published() {
      const r = await sql<VersionRow>`
        SELECT id, status, contract_version FROM theme_versions
        WHERE store_id = ${storeId} AND status = 'published'`.execute(tx);
      const row = r.rows[0];
      return row === undefined ? undefined : toRecord(row);
    },

    async workingId() {
      // A pointer at a version that is no longer `passed` (another path published it) is no draft at all.
      const r = await sql<{ id: string }>`
        SELECT v.id FROM theme_state s JOIN theme_versions v ON v.store_id = s.store_id AND v.id = s.working_version_id
        WHERE s.store_id = ${storeId} AND v.status = 'passed'`.execute(tx);
      return r.rows[0]?.id;
    },

    async setWorkingId(id) {
      await sql`UPDATE theme_state SET working_version_id = ${id ?? null}::uuid, updated_at = now() WHERE store_id = ${storeId}`.execute(tx);
    },

    async transition(id, from, to) {
      const r = await sql`
        UPDATE theme_versions SET status = ${to}
        WHERE store_id = ${storeId} AND id = ${id} AND status = ${from}`.execute(tx);
      return (r.numAffectedRows ?? 0n) === 1n;
    },
  };
}

export function createPostgresPublishStore(db: Database): ThemePublishStore {
  return {
    inTransaction: (storeId, fn) => db.withStore(storeId, (tx) => fn(publishTransaction(tx, storeId))),
  };
}
