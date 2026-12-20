// BLD-13 (spec 18): the build success rate over the LAST 200 REAL jobs, and the alert when it drops under 90%.
// "Real" is what the data allows: a job that reached the model at least once (model_requests > 0); a job on
// the fake engine or a test double never asks the relay, so it never counts. Only a job that ended on its own
// (succeeded, failed, timed out) is an outcome; a cancel is the merchant's choice and counts for nothing.
// The alert is one outbox event per crossing, cleared by one event on the recovery, with numbers only.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.ts';
import { createPostgresReader } from '../../src/modules/admin/infra/postgres-reader.ts';
import { createFixedClock, type FixedClock } from '../../src/kernel/clock.ts';
import { startApplication } from '../../src/main.ts';
import { BUILD_SUCCESS } from '../../src/modules/studio/index.ts';
import { createBuildSuccessCheck, type BuildSuccessCheck } from '../../src/modules/studio/infra/health/postgres-build-success.ts';
import { insertStore } from '../support/tenant-tables.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';

const T0 = new Date('2031-06-01T00:00:00.000Z');
let td: TestDatabase;
let clock: FixedClock;
let check: BuildSuccessCheck;
let storeId: string;
let cursor = 0;
const SAVED_DATABASE = process.env['PGDATABASE'];

type Ended = 'succeeded' | 'failed' | 'timed_out' | 'cancelled';
const REASON: Record<Ended, { failure: string | null; last: string }> = {
  succeeded: { failure: null, last: 'gate_passed' },
  failed: { failure: 'engine_error', last: 'fatal' },
  timed_out: { failure: null, last: 'timed_out' },
  cancelled: { failure: null, last: 'cancelled_by_user' },
};

/** `count` finished jobs, newer than every job planted before, one second apart. `real` = they reached the model. */
async function plant(count: number, state: Ended, real = true): Promise<void> {
  const client = await td.admin.connect();
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL session_replication_role = 'replica'");
    await client.query(
      `INSERT INTO build_jobs (store_id, id, account_id, kind, state, request, failure_reason, last_reason, model_requests, created_at, state_since)
       SELECT $1, gen_random_uuid(), gen_random_uuid(), 'build', $2, 'x', $3, $4, $5, $6::timestamptz + (i || ' seconds')::interval, $6::timestamptz + (i || ' seconds')::interval
         FROM generate_series(1, $7::int) AS i`,
      [storeId, state, REASON[state].failure, REASON[state].last, real ? 3 : 0, new Date(T0.getTime() + cursor * 1000), count],
    );
    await client.query('COMMIT');
  } finally {
    client.release();
  }
  cursor += count;
}

async function alertEvents(): Promise<{ type: string; entity_version: number; status: string; payload: Record<string, unknown> }[]> {
  const r = await td.admin.query("SELECT type, entity_version, payload->>'status' AS status, payload FROM outbox_events WHERE type = 'ops.build_success_alert' ORDER BY entity_version, created_at");
  return r.rows;
}

beforeAll(async () => {
  td = await createTestDatabase();
  clock = createFixedClock(T0);
  check = createBuildSuccessCheck({ db: td.db, clock });
  storeId = await insertStore(td, `bs-${randomUUID().slice(0, 8)}`);
  process.env['PGDATABASE'] = td.name;
  return async () => {
    if (SAVED_DATABASE === undefined) delete process.env['PGDATABASE'];
    else process.env['PGDATABASE'] = SAVED_DATABASE;
    await td.drop();
  };
});

describe('the window and what counts as real', () => {
  it('is empty and quiet with no job at all', async () => {
    expect(await check.run()).toMatchObject({ sample: 0, ratePermille: undefined, firing: false });
    expect(await alertEvents()).toEqual([]);
  });

  it('does not alert on a sample too small to mean anything', async () => {
    await plant(BUILD_SUCCESS.minimumJobs - 1, 'failed');
    expect(await check.run()).toMatchObject({ sample: BUILD_SUCCESS.minimumJobs - 1, ratePermille: 0, firing: false });
    expect(await alertEvents()).toEqual([]);
  });

  it('counts the newest 200 real jobs only: not older ones, not test jobs, not cancels', async () => {
    // 60 older failures fall out of the window; 20 failed and 20 timed-out jobs on a fake engine and 30 cancels never counted.
    await plant(60, 'failed');
    await plant(180, 'succeeded');
    await plant(20, 'failed', false);
    await plant(20, 'timed_out', false);
    await plant(30, 'cancelled');
    await plant(10, 'failed');
    await plant(10, 'succeeded');
    // Window = 10 succeeded + 10 failed + 180 succeeded = 200 jobs, 190 succeeded.
    const reading = await check.run();
    expect(reading).toMatchObject({ sample: 200, succeeded: 190, ratePermille: 950, firing: false });
    expect(await alertEvents()).toEqual([]);
  });
});

describe('the alert: once per crossing, cleared on recovery', () => {
  it('raises one event when the rate falls under 90%, and not again while it stays under', async () => {
    await plant(11, 'failed'); // window: 190 -> succeeded 179 of 200 = 89.5%
    clock.advance(60_000);
    const first = await check.run();
    expect(first).toMatchObject({ sample: 200, ratePermille: 895, firing: true, change: 'raised' });
    await plant(1, 'failed');
    expect(await check.run()).toMatchObject({ firing: true, change: undefined });
    expect(await check.run()).toMatchObject({ firing: true, change: undefined });
    const events = await alertEvents();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ entity_version: 1, payload: { status: 'firing', ratePermille: 895, sample: 200, thresholdPermille: 900 } });
  });

  it('carries numbers and one status word, and nothing a person wrote', async () => {
    const [event] = await alertEvents();
    expect(Object.keys(event?.payload ?? {}).toSorted()).toEqual(['ratePermille', 'sample', 'status', 'thresholdPermille']);
  });

  it('clears on recovery with one event, and a new crossing raises a new one', async () => {
    await plant(200, 'succeeded');
    expect(await check.run()).toMatchObject({ firing: false, change: 'cleared' });
    expect(await check.run()).toMatchObject({ firing: false, change: undefined });
    await plant(60, 'failed');
    expect(await check.run()).toMatchObject({ firing: true, change: 'raised' });
    const events = await alertEvents();
    expect(events.map((e) => [e.entity_version, e.status])).toEqual([
      [1, 'firing'],
      [2, 'cleared'],
      [3, 'firing'],
    ]);
  });

  it('two checks at once raise it once', async () => {
    await plant(200, 'succeeded');
    await check.run(); // cleared
    await plant(90, 'failed');
    const [a, b] = await Promise.all([check.run(), check.run()]);
    expect([a.change, b.change].filter((c) => c === 'raised')).toHaveLength(1);
    expect((await alertEvents()).filter((e) => e.status === 'firing')).toHaveLength(3);
  });
});

describe('what the admin sees', () => {
  it('reads the last measured value and whether the alert is firing, from the admin health', async () => {
    const reading = await check.run();
    const health = await createPostgresReader(td.db).health(clock.now());
    expect(health.buildSuccess).toEqual({ ratePermille: reading.ratePermille, sample: reading.sample, firing: reading.firing });
  });
});

describe('the running program checks on its own timer', () => {
  it('measures with nobody calling it, and puts the value in the admin health', async () => {
    await td.admin.query('DELETE FROM platform_alerts');
    const app = await startApplication(loadConfig({ APP_PORT: '0', STOREFRONT_PORT: '0' }), {
      background: { buildSuccessMs: 40, retentionMs: 3_600_000, retentionFirstMs: 3_600_000 },
    });
    try {
      await expectEventually(async () => {
        const r = await td.admin.query<{ firing: boolean; sample: number }>("SELECT firing, sample FROM platform_alerts WHERE key = 'build_success'");
        expect(r.rows[0]?.sample).toBeGreaterThan(0);
      });
    } finally {
      await app.stop();
    }
  }, 30_000);
});

async function expectEventually(fn: () => Promise<void>): Promise<void> {
  const { vi } = await import('vitest');
  await vi.waitFor(fn, { timeout: 15_000, interval: 100 });
}

afterAll(() => undefined);
