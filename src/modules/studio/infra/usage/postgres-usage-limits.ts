// The limits an admin set (usage_limits has no store, so the platform role reads
// it). Absent a row, the configured default stands.
import { sql } from 'kysely';
import type { Database } from '../../../../kernel/db/index.ts';
import type { UsageLimits } from '../../application/usage/index.ts';

export function createPostgresUsageLimits(db: Pick<Database, 'withPlatform'>): UsageLimits {
  return {
    async accountMonthly(accountId) {
      return db.withPlatform(async (tx) => {
        const r = await sql<{ limit_micro_usd: string }>`
          SELECT limit_micro_usd::text AS limit_micro_usd FROM usage_limits
          WHERE kind = 'account_monthly' AND account_id = ${accountId}`.execute(tx);
        const row = r.rows[0];
        return row === undefined ? undefined : BigInt(row.limit_micro_usd);
      });
    },

    async platformDaily() {
      return db.withPlatform(async (tx) => {
        const r = await sql<{ limit_micro_usd: string }>`
          SELECT limit_micro_usd::text AS limit_micro_usd FROM usage_limits
          WHERE kind = 'platform_daily'`.execute(tx);
        const row = r.rows[0];
        return row === undefined ? undefined : BigInt(row.limit_micro_usd);
      });
    },
  };
}
