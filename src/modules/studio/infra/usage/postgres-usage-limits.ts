// The limits an admin set (usage_limits has no store, so the platform role reads
// it). Absent a row, the credit of the account's plan stands (spec 13.2: «رصيد الذكاء الشهري من الباقة»; no row in
// account_plans means the first plan, migration 0025), and only a plan with no credit leaves the configured
// default. The plan's credit is read in the same statement as the limit: one round trip, not two.
import { sql, type RawBuilder } from 'kysely';
import type { Database } from '../../../../kernel/db/index.ts';
import type { UsageLimits } from '../../application/usage/index.ts';

export interface LimitOptions {
  /** Fall back to the credit of the account's plan before the configured default. On in the program; the ledger's own tests leave it off. */
  readonly planCredit?: boolean;
}

/** The account's monthly credit as one expression: its limit, else its plan's credit, else null. */
export function monthlyCapSql(accountId: string, options: LimitOptions): RawBuilder<string | null> {
  const plan = options.planCredit === true
    ? sql`(SELECT p.ai_monthly_micro_usd FROM plans p
            WHERE p.code = coalesce((SELECT plan_code FROM account_plans WHERE account_id = ${accountId}::uuid),
                                    (SELECT code FROM plans ORDER BY position LIMIT 1)))`
    : sql`NULL::bigint`;
  return sql<string | null>`coalesce((SELECT limit_micro_usd FROM usage_limits WHERE kind = 'account_monthly' AND account_id = ${accountId}::uuid), ${plan})::text`;
}

export function createPostgresUsageLimits(db: Pick<Database, 'withPlatform'>, options: LimitOptions = {}): UsageLimits {
  return {
    async accountMonthly(accountId) {
      return db.withPlatform(async (tx) => {
        const r = await sql<{ cap: string | null }>`SELECT ${monthlyCapSql(accountId, options)} AS cap`.execute(tx);
        const cap = r.rows[0]?.cap;
        return cap === null || cap === undefined ? undefined : BigInt(cap);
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
