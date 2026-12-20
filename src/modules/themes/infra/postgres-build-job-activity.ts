// BuildJobActivity on Postgres: one read of the studio's job table through the
// kernel's withStore (the app role, row level security on). The states are the
// ones of the table's own "one active job per store" index (migration 0005).
import { sql } from 'kysely';
import type { Database } from '../../../kernel/db/index.ts';
import type { BuildJobActivity } from '../application/editor-save.ts';

export function createPostgresBuildJobActivity(db: Pick<Database, 'withStore'>): BuildJobActivity {
  return {
    hasActiveJob: (storeId) =>
      db.withStore(storeId, async (tx) => {
        const r = await sql`
          SELECT 1 FROM build_jobs
          WHERE store_id = ${storeId} AND state IN ('queued', 'running', 'waiting_answer', 'gating', 'repairing')
          LIMIT 1`.execute(tx);
        return r.rows.length > 0;
      }),
  };
}
