// LiveSnapshots on Postgres (spec 18.1, SCL-7; table live_snapshots, migration 0044): the runner of one instance writes,
// the storefront and the editor of any instance read. The table is the truth. The only thing a process keeps is the
// decoded entry of the row it last read, keyed by what identifies that row's content (job, seq, current and last-good
// ids), so a row that has not moved is not decoded again and a row that has moved is never served from the cache.
// Every statement runs inside the store's own transaction (RLS), and the time is the database's, so instances with
// different clocks agree on what has expired.
import { randomBytes } from 'node:crypto';
import { sql } from 'kysely';
import type { Database } from '../../../kernel/db/index.ts';
import { snapshotOf, type LiveEntry, type LiveSnapshot, type LiveSnapshots } from '../application/storefront/live-snapshot.ts';
import type { ThemeBinaries } from '../domain/theme-binaries.ts';
import { orUnavailable } from './storefront/unavailable.ts';

export interface PostgresLiveSnapshotOptions {
  readonly db: Pick<Database, 'withStore' | 'withPlatform'>;
  /** An entry nobody touched for this long is gone. Default 60 s (the runner touches it every few seconds). */
  readonly ttlMs?: number;
}

/** A store of snapshots that can also clear out the dead ones. */
export interface PostgresLiveSnapshots extends LiveSnapshots {
  /** Deletes every entry past its time to live, in every store; resolves to how many went. */
  sweep(): Promise<number>;
}

const SWEEP_BATCH = 500;
/** Decoded entries kept at most: the cache is a convenience, never a second store. */
const CACHE_LIMIT = 256;

interface Row {
  readonly job_id: string;
  readonly token: string;
  readonly for_versions: string[];
  readonly current_id: string;
  readonly current_files: Record<string, string>;
  readonly current_binaries: Record<string, string>;
  readonly last_good_id: string | null;
  readonly last_good_files: Record<string, string> | null;
  readonly last_good_binaries: Record<string, string> | null;
  readonly seq: string;
}

const encodeBinaries = (binaries: ThemeBinaries): Record<string, string> =>
  Object.fromEntries(Object.entries(binaries).map(([path, bytes]) => [path, Buffer.from(bytes).toString('base64')]));

const decodeBinaries = (stored: Record<string, string>): ThemeBinaries =>
  Object.fromEntries(Object.entries(stored).map(([path, base64]) => [path, new Uint8Array(Buffer.from(base64, 'base64'))]));

const snapshotOfRow = (id: string, files: Record<string, string>, binaries: Record<string, string>): LiveSnapshot => ({ id, files, binaries: decodeBinaries(binaries) });

function entryOfRow(storeId: string, row: Row): LiveEntry {
  return {
    storeId,
    jobId: row.job_id,
    token: row.token,
    forVersions: new Set(row.for_versions),
    current: snapshotOfRow(row.current_id, row.current_files, row.current_binaries),
    lastGood: row.last_good_id === null ? undefined : snapshotOfRow(row.last_good_id, row.last_good_files ?? {}, row.last_good_binaries ?? {}),
    seq: Number(row.seq),
  };
}

const keyOf = (row: Pick<Row, 'job_id' | 'seq' | 'current_id' | 'last_good_id'>): string => `${row.job_id}|${row.seq}|${row.current_id}|${row.last_good_id ?? ''}`;

export function createPostgresLiveSnapshots(options: PostgresLiveSnapshotOptions): PostgresLiveSnapshots {
  const { db } = options;
  const ttlSeconds = (options.ttlMs ?? 60_000) / 1000;
  const alive = sql`touched_at > now() - make_interval(secs => ${ttlSeconds})`;
  const cache = new Map<string, { readonly key: string; readonly entry: LiveEntry }>();

  const remember = (storeId: string, key: string, entry: LiveEntry): void => {
    cache.delete(storeId);
    if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value ?? '');
    cache.set(storeId, { key, entry });
  };

  return {
    put: ({ storeId, jobId, forVersions, files, binaries }) =>
      db.withStore(storeId, async (tx) => {
        const snapshot = snapshotOf(jobId, files, binaries);
        const held = await sql<{ job_id: string; current_id: string; alive: boolean }>`
          SELECT job_id, current_id, ${alive} AS alive FROM live_snapshots WHERE store_id = ${storeId} FOR UPDATE`.execute(tx);
        const same = held.rows[0];
        if (same?.alive === true && same.job_id === jobId) {
          if (same.current_id === snapshot.id) {
            await sql`UPDATE live_snapshots SET touched_at = now() WHERE store_id = ${storeId}`.execute(tx);
            return;
          }
          await sql`
            UPDATE live_snapshots
               SET current_id = ${snapshot.id}, current_files = ${JSON.stringify(files)}::jsonb,
                   current_binaries = ${JSON.stringify(encodeBinaries(binaries))}::jsonb,
                   seq = nextval('live_snapshot_seq'), touched_at = now()
             WHERE store_id = ${storeId}`.execute(tx);
          return;
        }
        // A first snapshot of this job, or one over an entry that expired or belongs to another job: a new entry with its own token.
        await sql`
          INSERT INTO live_snapshots (store_id, job_id, token, for_versions, current_id, current_files, current_binaries, seq, touched_at)
          VALUES (${storeId}, ${jobId}, ${randomBytes(10).toString('hex')}, ${forVersions}::text[], ${snapshot.id},
                  ${JSON.stringify(files)}::jsonb, ${JSON.stringify(encodeBinaries(binaries))}::jsonb, nextval('live_snapshot_seq'), now())
          ON CONFLICT (store_id) DO UPDATE
             SET job_id = EXCLUDED.job_id, token = EXCLUDED.token, for_versions = EXCLUDED.for_versions,
                 current_id = EXCLUDED.current_id, current_files = EXCLUDED.current_files, current_binaries = EXCLUDED.current_binaries,
                 last_good_id = NULL, last_good_files = NULL, last_good_binaries = NULL,
                 seq = EXCLUDED.seq, touched_at = EXCLUDED.touched_at`.execute(tx);
      }),

    touch: (storeId, jobId) =>
      db.withStore(storeId, async (tx) => {
        await sql`UPDATE live_snapshots SET touched_at = now() WHERE store_id = ${storeId} AND job_id = ${jobId} AND ${alive}`.execute(tx);
      }),

    clear: (storeId, jobId) =>
      db.withStore(storeId, async (tx) => {
        await sql`DELETE FROM live_snapshots WHERE store_id = ${storeId} AND job_id = ${jobId}`.execute(tx);
        cache.delete(storeId);
      }),

    entry: (storeId) =>
      orUnavailable(() =>
        db.withStore(storeId, async (tx) => {
          const light = await sql<Pick<Row, 'job_id' | 'seq' | 'current_id' | 'last_good_id'>>`
            SELECT job_id, seq, current_id, last_good_id FROM live_snapshots WHERE store_id = ${storeId} AND ${alive}`.execute(tx);
          const row = light.rows[0];
          if (row === undefined) {
            cache.delete(storeId);
            return undefined;
          }
          const cached = cache.get(storeId);
          if (cached?.key === keyOf(row)) return cached.entry;
          const full = await sql<Row>`SELECT * FROM live_snapshots WHERE store_id = ${storeId} AND ${alive}`.execute(tx);
          const fresh = full.rows[0];
          if (fresh === undefined) return undefined;
          const entry = entryOfRow(storeId, fresh);
          remember(storeId, keyOf(fresh), entry);
          return entry;
        }),
      ),

    markRendered: (storeId, snapshotId) =>
      db.withStore(storeId, async (tx) => {
        await sql`
          UPDATE live_snapshots
             SET last_good_id = current_id, last_good_files = current_files, last_good_binaries = current_binaries
           WHERE store_id = ${storeId} AND current_id::text = ${snapshotId} AND last_good_id IS DISTINCT FROM current_id AND ${alive}`.execute(tx);
      }),

    async sweep() {
      const dead = await db.withPlatform(async (tx) => {
        const found = await sql<{ store_id: string }>`
          SELECT store_id FROM live_snapshots WHERE NOT (${alive}) ORDER BY touched_at LIMIT ${SWEEP_BATCH}`.execute(tx);
        return found.rows.map((row) => row.store_id);
      });
      let removed = 0;
      for (const storeId of dead) {
        // The row is checked again inside the store: a job may have touched it since the list was read.
        const gone = await db.withStore(storeId, (tx) => sql`DELETE FROM live_snapshots WHERE store_id = ${storeId} AND NOT (${alive})`.execute(tx));
        removed += Number(gone.numAffectedRows ?? 0n);
        cache.delete(storeId);
      }
      return removed;
    },
  };
}
