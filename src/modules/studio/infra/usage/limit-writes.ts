// The writes of usage_limits that other modules ask for (application/usage/limit-ports.ts).
import { sql } from 'kysely';
import type { Tx } from '../../../../kernel/db/index.ts';
import type { FollowPlanCredit, SetPlatformDailyLimit } from '../../application/usage/limit-ports.ts';

export const setPlatformDailyLimit: SetPlatformDailyLimit<Tx> = async (tx, limit, id, now) => {
  await sql`
    INSERT INTO usage_limits (id, kind, limit_micro_usd, updated_at) VALUES (${id}, 'platform_daily', ${limit.toString()}::bigint, ${now})
    ON CONFLICT (kind) WHERE kind = 'platform_daily' DO UPDATE SET limit_micro_usd = EXCLUDED.limit_micro_usd, updated_at = EXCLUDED.updated_at`.execute(tx);
};

export const followPlanCredit: FollowPlanCredit<Tx> = async (tx, accountId, plan, at) => {
  await sql`
    INSERT INTO usage_limits (id, kind, account_id, limit_micro_usd, updated_at)
    SELECT gen_random_uuid(), 'account_monthly', ${accountId}::uuid, p.ai_monthly_micro_usd, ${at}::timestamptz FROM plans p
     WHERE p.code = ${plan} AND p.ai_monthly_micro_usd IS NOT NULL
    ON CONFLICT (account_id) WHERE kind = 'account_monthly' DO UPDATE SET limit_micro_usd = EXCLUDED.limit_micro_usd, updated_at = EXCLUDED.updated_at`.execute(tx);
};
