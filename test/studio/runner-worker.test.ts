// The worker loop (spec 12.2): it claims what is waiting, runs it, and sweeps on
// an interval, so a job whose worker died is recovered and run again, with no
// test calling `run` by hand.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createFakeBuildEngine } from '../../src/modules/studio/infra/engine/fake/fake-engine.ts';
import { MINUTE, rawJob, startJob } from './jobs-kit.ts';
import { createRunnerKit, type RunnerKit } from './runner-kit.ts';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

let kit: RunnerKit;
beforeAll(async () => {
  kit = await createRunnerKit();
});
afterAll(async () => {
  await kit.close();
});

const settled = async (storeId: string, jobId: string): Promise<string> => {
  let state = '';
  await vi.waitFor(async () => {
    state = (await rawJob(kit.h, storeId, jobId)).state;
    expect(['failed', 'succeeded', 'cancelled']).toContain(state);
  }, { timeout: 90_000, interval: 100 });
  return state;
};

describe('the worker loop', () => {
  it('takes a queued job on its own and carries it to an end, and stops cleanly', async () => {
    const storeId = await kit.store('worker');
    const engine = createFakeBuildEngine([{ do: 'finish', summary: 'looked around' }]);
    const runner = kit.runner(engine, { pollMs: 50, sweepMs: 60_000, concurrency: 1 });
    const { job } = await startJob(kit.h, storeId);
    runner.start();
    try {
      expect(await settled(storeId, job.id)).toBe('failed');
      expect((await rawJob(kit.h, storeId, job.id)).failure_reason).toBe('nothing_changed');
    } finally {
      await runner.stop();
    }
    expect(engine.runs).toHaveLength(1);
    expect(await kit.provider.sweep()).toBe(0);
  });

  it('sweeps on its interval: a job whose worker died is recovered and run again', async () => {
    const storeId = await kit.store('worker-sweep');
    const engine = createFakeBuildEngine([{ do: 'finish', summary: 'looked around' }]);
    const { job } = await startJob(kit.h, storeId);
    // A worker took the job and died: it holds the lease and nobody beats for it.
    expect(await kit.jobs.claimJob({ storeId, jobId: job.id, owner: 'dead-worker' })).toBeDefined();
    kit.h.clock.advance(2 * MINUTE);
    const runner = kit.runner(engine, { pollMs: 50, sweepMs: 100, concurrency: 1 });
    runner.start();
    try {
      expect(await settled(storeId, job.id)).toBe('failed');
    } finally {
      await runner.stop();
    }
    const row = await rawJob(kit.h, storeId, job.id);
    expect([row.attempt, row.failure_reason]).toEqual([1, 'nothing_changed']);
    // One recovery used, so the engine had one try, not two.
    expect(engine.runs).toHaveLength(1);
  });
});
