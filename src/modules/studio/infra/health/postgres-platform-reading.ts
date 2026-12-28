// What the database says about the platform's health, for /metrics (spec 18, OBS-4): the build success rate the
// alert is raised from, the builds by state, and the day's AI cost against the cut-off the breaker opens at. Read
// as the platform role, which only reads; counts and money only, nothing about a store or a person.
import { sql } from 'kysely';
import type { Clock } from '../../../../kernel/clock.ts';
import type { Database } from '../../../../kernel/db/index.ts';
import type { PlatformReading } from '../../../../kernel/observability/metrics.ts';
import { BUILD_SUCCESS } from '../../domain/build-success.ts';

const MICRO_USD = 1_000_000;

export function createPlatformReader(input: {
  readonly db: Pick<Database, 'withPlatform'>;
  readonly clock: Clock;
  /** The cut-off in force while no admin has set one, in dollars. */
  readonly defaultDailyCapUsd: number | undefined;
}): () => Promise<PlatformReading> {
  const { db, clock } = input;
  return () =>
    db.withPlatform(async (tx) => {
      const now = clock.now();
      const day = sql`(date_trunc('day', ${now}::timestamptz AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')`;
      const alert = await sql<{ value_permille: number | null; sample: number | null }>`SELECT value_permille, sample FROM platform_alerts WHERE key = ${BUILD_SUCCESS.alertKey}`.execute(tx);
      const states = await sql<{ state: string; n: string }>`SELECT state, count(*)::text AS n FROM build_jobs GROUP BY state`.execute(tx);
      const spent = await sql<{ micro: string }>`SELECT coalesce(sum(coalesce(cost_micro_usd, estimate_micro_usd)), 0)::text AS micro FROM usage_entries WHERE created_at >= ${day}`.execute(tx);
      const limit = await sql<{ micro: string }>`SELECT limit_micro_usd::text AS micro FROM usage_limits WHERE kind = 'platform_daily'`.execute(tx);
      const measured = alert.rows[0];
      const permille = measured?.value_permille ?? undefined;
      const enough = permille !== undefined && (measured?.sample ?? 0) >= BUILD_SUCCESS.minimumJobs;
      const capUsd = limit.rows[0] === undefined ? input.defaultDailyCapUsd : Number(limit.rows[0].micro) / MICRO_USD;
      return {
        buildSuccessRatio: enough ? permille / 1000 : undefined,
        buildJobsByState: Object.fromEntries(states.rows.map((r) => [r.state, Number(r.n)])),
        aiSpendTodayUsd: Number(spent.rows[0]?.micro ?? '0') / MICRO_USD,
        aiDailyCapUsd: capUsd ?? Number.NaN,
      };
    });
}
