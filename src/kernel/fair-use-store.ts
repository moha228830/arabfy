// The shared counter's totals in Postgres (migration 0029, table fair_use_hits). A platform table:
// no store owns it, so the writes run under the reserved all-zero scope like the other platform
// tables (audit, identity). One statement per flush, whatever the traffic: an upsert of every
// changed key, returning each total so the process learns what the others used.
import { sql } from 'kysely';
import type { CounterRow, CounterStore, CounterTotal } from './fair-use.ts';
import type { Database } from './db/index.ts';

const PLATFORM_SCOPE = '00000000-0000-0000-0000-000000000000';

interface TotalRow {
  readonly key: string;
  readonly window_start: string;
  readonly hits: string;
}

export function createPostgresCounterStore(db: Pick<Database, 'withStore'>): CounterStore {
  return {
    async add(rows: readonly CounterRow[]): Promise<readonly CounterTotal[]> {
      if (rows.length === 0) return [];
      const keys = rows.map((r) => r.key);
      const starts = rows.map((r) => r.windowStart);
      const sizes = rows.map((r) => r.windowMs);
      const deltas = rows.map((r) => r.delta);
      const result = await db.withStore(PLATFORM_SCOPE, (tx) =>
        sql<TotalRow>`
          INSERT INTO fair_use_hits (key, window_start, window_ms, hits)
          SELECT * FROM unnest(${keys}::text[], ${starts}::bigint[], ${sizes}::integer[], ${deltas}::bigint[])
          ON CONFLICT (key, window_start) DO UPDATE SET hits = fair_use_hits.hits + EXCLUDED.hits
          RETURNING key, window_start::text, hits::text`.execute(tx),
      );
      return result.rows.map((r) => ({ key: r.key, windowStart: Number(r.window_start), total: Number(r.hits) }));
    },
    async sweep(endedBeforeMs: number): Promise<void> {
      await db.withStore(PLATFORM_SCOPE, (tx) => sql`DELETE FROM fair_use_hits WHERE window_start + window_ms < ${endedBeforeMs}`.execute(tx));
    },
  };
}
