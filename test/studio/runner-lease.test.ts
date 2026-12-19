// A lost lease (spec 12.2): the job was taken from this worker (the sweeper
// recovered it, or somebody else holds it now). The run stops at once and
// touches nothing: no state move, no event, no theme version, no publish, and
// the workshop is gone.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { JOB_LIMITS } from '../../src/modules/studio/domain/job.ts';
import { createFakeBuildEngine } from '../../src/modules/studio/infra/engine/fake/fake-engine.ts';
import { MINUTE, rawJob, type RawJob } from './jobs-kit.ts';
import { createRunnerKit, type RunnerKit } from './runner-kit.ts';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

let kit: RunnerKit;
beforeAll(async () => {
  kit = await createRunnerKit();
});
afterAll(async () => {
  await kit.close();
});

const rows = async (sql: string, storeId: string): Promise<number> => (await kit.h.td.admin.query(sql, [storeId])).rowCount ?? 0;

async function nothingElseWritten(storeId: string, jobId: string, before: RawJob, eventsBefore: number): Promise<void> {
  const after = await rawJob(kit.h, storeId, jobId);
  expect(after).toEqual(before);
  expect((await kit.jobs.events({ storeId, jobId })).length).toBe(eventsBefore);
  expect(await rows('SELECT 1 FROM theme_versions WHERE store_id = $1', storeId)).toBe(0);
  expect(await rows('SELECT 1 FROM job_checks WHERE store_id = $1', storeId)).toBe(0);
  expect(await kit.provider.sweep()).toBe(0);
}

describe('a lost lease', () => {
  it('found by a move: the engine finished, the job was recovered meanwhile, and the run writes nothing', async () => {
    const storeId = await kit.store('lease-move');
    // No heartbeat can notice in this test: only the run's own move finds out.
    const engine = createFakeBuildEngine([
      { do: 'write', path: 'sections/hero.liquid', content: '<p>x</p>' },
      { do: 'wait', ms: 1500 },
      { do: 'finish', summary: 'done' },
    ]);
    const runner = kit.runner(engine, { heartbeatMs: 3_600_000 });
    const { job } = await kit.claimed(storeId);
    const running = runner.run({ storeId, jobId: job.id });
    // The engine's own progress note is on record first: what is judged below is what the run writes after it lost the job.
    await vi.waitFor(async () => expect((await kit.jobs.events({ storeId, jobId: job.id })).some((e) => e.payload['file'] === 'sections/hero.liquid')).toBe(true), { timeout: 60_000, interval: 20 });

    // Two minutes of silence by the clock, and the sweeper takes the job back (spec 12.2).
    kit.h.clock.advance(2 * MINUTE);
    expect((await kit.jobs.sweep()).recovered).toBeGreaterThanOrEqual(1);
    const recovered = await rawJob(kit.h, storeId, job.id);
    expect([recovered.state, recovered.attempt, recovered.lease_owner]).toEqual(['running', 1, null]);
    const eventsBefore = (await kit.jobs.events({ storeId, jobId: job.id })).length;

    expect(await running).toEqual({ outcome: 'stopped', why: 'lease_lost' });
    await nothingElseWritten(storeId, job.id, recovered, eventsBefore);
  });

  it('found by the heartbeat: another worker holds the job now, and the engine is stopped within a beat', async () => {
    const storeId = await kit.store('lease-beat');
    const engine = createFakeBuildEngine([{ do: 'wait', ms: 600_000 }]);
    const runner = kit.runner(engine);
    const { job } = await kit.claimed(storeId);
    const running = runner.run({ storeId, jobId: job.id });
    await vi.waitFor(() => expect(engine.runs).toHaveLength(1), { timeout: 60_000, interval: 20 });

    await kit.h.td.admin.query("UPDATE build_jobs SET lease_owner = 'another-worker' WHERE store_id = $1 AND id = $2", [storeId, job.id]);
    const taken = await rawJob(kit.h, storeId, job.id);
    const eventsBefore = (await kit.jobs.events({ storeId, jobId: job.id })).length;
    const startedAt = Date.now();

    expect(await running).toEqual({ outcome: 'stopped', why: 'lease_lost' });
    // The spec's promise is a real stop within 20 s (12.2 rule 5). The run returns only after
    // the workshop is destroyed, and on a loaded machine Docker takes seconds to remove one.
    expect(Date.now() - startedAt).toBeLessThan(JOB_LIMITS.stopWithinMs);
    await nothingElseWritten(storeId, job.id, taken, eventsBefore);
  });
});
