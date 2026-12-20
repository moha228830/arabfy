// The build success check (spec 18, BLD-13). One pass: read the newest 200 real jobs (those that reached the model
// at least once; a job on the fake engine never does), compute the rate, and raise or clear the alert when the
// side of the 90% line changed. The flip of `platform_alerts.firing` and the outbox event are one transaction,
// and the flip is compare-then-swap, so a second program beside this one raises the alert once per crossing.
import { sql } from 'kysely';
import type { Clock } from '../../../../kernel/clock.ts';
import type { Database } from '../../../../kernel/db/index.ts';
import { appendEvent } from '../../../../kernel/events/index.ts';
import { newId } from '../../../../kernel/ids.ts';
import { BUILD_SUCCESS, buildSuccessRate, shouldFire, type BuildOutcome } from '../../domain/build-success.ts';

export interface BuildSuccessReading {
  readonly sample: number;
  readonly succeeded: number;
  readonly ratePermille: number | undefined;
  readonly firing: boolean;
  /** Set only by the pass that raised or cleared the alert. */
  readonly change: 'raised' | 'cleared' | undefined;
}

export interface BuildSuccessCheck {
  run(): Promise<BuildSuccessReading>;
}

export function createBuildSuccessCheck(input: { readonly db: Pick<Database, 'withStore' | 'withPlatform'>; readonly clock: Clock }): BuildSuccessCheck {
  const { db, clock } = input;
  return {
    async run() {
      const seen = await db.withPlatform(async (tx) => {
        const jobs = await sql<{ store_id: string; state: BuildOutcome }>`
          SELECT store_id, state FROM build_jobs
           WHERE state IN ('succeeded', 'failed', 'timed_out') AND model_requests > 0
           ORDER BY state_since DESC, id DESC
           LIMIT ${BUILD_SUCCESS.window}`.execute(tx);
        const alert = await sql<{ firing: boolean }>`SELECT firing FROM platform_alerts WHERE key = ${BUILD_SUCCESS.alertKey}`.execute(tx);
        return { jobs: jobs.rows, wasFiring: alert.rows[0]?.firing ?? false };
      });
      const rate = buildSuccessRate(seen.jobs.map((j) => j.state));
      const newest = seen.jobs[0];
      // No job at all: nothing to measure, and no store to write under.
      if (newest === undefined) return { ...rate, firing: seen.wasFiring, change: undefined };
      const want = shouldFire(rate) ?? seen.wasFiring;
      const now = clock.now();
      const change = await db.withStore(newest.store_id, async (tx) => {
        await sql`
          INSERT INTO platform_alerts (key, alert_id, checked_at) VALUES (${BUILD_SUCCESS.alertKey}, ${newId()}, ${now})
          ON CONFLICT (key) DO NOTHING`.execute(tx);
        const flipped = await sql<{ alert_id: string; version: number }>`
          UPDATE platform_alerts
             SET firing = ${want}, version = version + 1, since = ${want ? now : null}, value_permille = ${rate.ratePermille ?? null}, sample = ${rate.sample}, checked_at = ${now}
           WHERE key = ${BUILD_SUCCESS.alertKey} AND firing = ${!want}
          RETURNING alert_id, version`.execute(tx);
        const row = flipped.rows[0];
        if (row === undefined) {
          // Not a crossing (or somebody else made it first): only the measure is kept.
          await sql`UPDATE platform_alerts SET value_permille = ${rate.ratePermille ?? null}, sample = ${rate.sample}, checked_at = ${now} WHERE key = ${BUILD_SUCCESS.alertKey}`.execute(tx);
          return undefined;
        }
        await appendEvent(
          tx,
          {
            type: 'ops.build_success_alert',
            entityType: 'platform_alert',
            entityId: row.alert_id,
            entityVersion: row.version,
            payload: { status: want ? 'firing' : 'cleared', ratePermille: rate.ratePermille ?? 0, sample: rate.sample, thresholdPermille: BUILD_SUCCESS.thresholdPermille },
          },
          clock,
        );
        return want ? ('raised' as const) : ('cleared' as const);
      });
      const firing = change === 'raised' ? true : change === 'cleared' ? false : await currentlyFiring(db);
      return { ...rate, firing, change };
    },
  };
}

async function currentlyFiring(db: Pick<Database, 'withPlatform'>): Promise<boolean> {
  return db.withPlatform(async (tx) => {
    const r = await sql<{ firing: boolean }>`SELECT firing FROM platform_alerts WHERE key = ${BUILD_SUCCESS.alertKey}`.execute(tx);
    return r.rows[0]?.firing ?? false;
  });
}
