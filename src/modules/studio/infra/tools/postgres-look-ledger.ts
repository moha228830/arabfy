// What a job has looked at (look_at_pages), read from the usage ledger: the `image` rows marked `look` that did not
// fail. The newest settled one carries the fingerprint of the theme it saw. Reads only; the rows are written by the
// door through the same ledger every other cost uses.
import { sql } from 'kysely';
import type { Database } from '../../../../kernel/db/index.ts';
import { LOOK_PROVIDER_PREFIX, LOOK_USAGE_MODEL, type LookLedger } from '../../application/tools/index.ts';

export function createPostgresLookLedger(db: Pick<Database, 'withStore'>): LookLedger {
  return {
    async state(storeId, jobId) {
      return db.withStore(storeId, async (tx) => {
        const rows = await sql<{ provider_id: string | null; status: string; error_kind: string | null }>`
          SELECT provider_id, status, error_kind FROM usage_entries
          WHERE store_id = ${storeId} AND job_id = ${jobId} AND kind = 'image' AND model = ${LOOK_USAGE_MODEL}
          ORDER BY created_at DESC, id DESC`.execute(tx);
        // A look that failed is not a look taken; one that failed because the browser could not run says looking cannot work here.
        const taken = rows.rows.filter((row) => row.error_kind === null);
        const last = taken.find((row) => row.status === 'settled' && row.provider_id?.startsWith(LOOK_PROVIDER_PREFIX) === true);
        return { count: taken.length, lastFingerprint: last?.provider_id?.slice(LOOK_PROVIDER_PREFIX.length), unavailable: rows.rows.some((row) => row.error_kind === 'unavailable') };
      });
    },
  };
}
