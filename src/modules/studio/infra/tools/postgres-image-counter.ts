// How many images a job has asked for, from the usage ledger: every row of kind
// `image` for the job, pending, settled or failed. A failed attempt counts, so a
// provider that is down cannot be asked again and again within one job. A look (look_at_pages) is not a picture
// the model asked for, though its row is of the same kind: it is left out.
import { sql } from 'kysely';
import type { Database } from '../../../../kernel/db/index.ts';
import type { ImageCounter } from '../../application/tools/index.ts';

export function createPostgresImageCounter(db: Pick<Database, 'withStore'>): ImageCounter {
  return {
    async countForJob(storeId, jobId) {
      return db.withStore(storeId, async (tx) => {
        const r = await sql<{ n: string }>`
          SELECT count(*)::text AS n FROM usage_entries
          WHERE store_id = ${storeId} AND job_id = ${jobId} AND kind = 'image' AND model IS DISTINCT FROM 'look'`.execute(tx);
        return Number(r.rows[0]?.n ?? '0');
      });
    },
  };
}
