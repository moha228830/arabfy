// The work-time limit of spec 12.2: twenty minutes of real work per job, not
// counting the time spent waiting for the merchant. Queued time has its own
// limit and the answer wait has its own.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { JOB_LIMITS } from '../../src/modules/studio/domain/job.ts';
import { addStore, createHarness, HOUR, MINUTE, rawJob, SECOND, startJob, toState, type DrivenState, type Harness } from './jobs-kit.ts';

let h: Harness;

beforeEach(async () => {
  h = await createHarness();
});
afterEach(async () => {
  await h.td.drop();
});

const WORK = JOB_LIMITS.workTimeoutMs;

/** Lets a healthy worker keep the lease while `ms` of time passes. */
async function work(storeId: string, jobId: string, owner: string, ms: number): Promise<void> {
  let left = ms;
  while (left > 0) {
    const step = Math.min(left, JOB_LIMITS.heartbeatMs);
    h.clock.advance(step);
    left -= step;
    expect(await h.jobs.heartbeat({ storeId, jobId, owner })).toBe(true);
  }
}

describe('work time: twenty minutes, without the wait for the merchant', () => {
  for (const state of ['running', 'gating', 'repairing'] as const satisfies readonly DrivenState[]) {
    it(`a job in ${state} that works for 20 minutes times out; one second less does not`, async () => {
      const storeId = await addStore(h, 'work');
      const { job, token } = await startJob(h, storeId);
      await toState(h, storeId, job.id, state, 'w1');
      await work(storeId, job.id, 'w1', WORK - SECOND);
      expect((await h.jobs.sweep()).workTimeouts).toBe(0);
      await work(storeId, job.id, 'w1', SECOND);
      expect((await h.jobs.sweep()).workTimeouts).toBe(1);
      const row = await rawJob(h, storeId, job.id);
      expect([row.state, row.last_reason, row.failure_reason, row.lease_owner]).toEqual(['timed_out', 'timed_out', null, null]);
      expect(Number(row.work_ms)).toBe(WORK);
      expect(await h.verifier.verify(token)).toBeUndefined();
    });
  }

  it('time waiting for the merchant is not work, and work resumes with what was already used', async () => {
    const storeId = await addStore(h, 'work');
    const { job } = await startJob(h, storeId);
    h.clock.advance(5 * MINUTE);
    await toState(h, storeId, job.id, 'running', 'w1');
    await work(storeId, job.id, 'w1', 10 * MINUTE);
    expect((await h.jobs.ask({ storeId, jobId: job.id, owner: 'w1', text: 'ما اسم المتجر؟' })).ok).toBe(true);
    expect(Number((await rawJob(h, storeId, job.id)).work_ms)).toBe(10 * MINUTE);

    h.clock.advance(5 * HOUR);
    expect((await h.jobs.sweep()).workTimeouts).toBe(0);
    expect((await h.jobs.answer({ storeId, jobId: job.id, text: 'قهوتي' })).ok).toBe(true);
    expect((await h.jobs.claimNext('w2'))?.id).toBe(job.id);

    await work(storeId, job.id, 'w2', 10 * MINUTE - SECOND);
    expect((await h.jobs.sweep()).workTimeouts).toBe(0);
    await work(storeId, job.id, 'w2', SECOND);
    expect((await h.jobs.sweep()).workTimeouts).toBe(1);
    expect((await rawJob(h, storeId, job.id)).state).toBe('timed_out');
  });

  it('the time after a recovery without a worker also counts, so a job nobody picks up still ends', async () => {
    const storeId = await addStore(h, 'work');
    const { job } = await startJob(h, storeId);
    await toState(h, storeId, job.id, 'running', 'w1');
    h.clock.advance(JOB_LIMITS.leaseLostMs);
    expect((await h.jobs.sweep()).recovered).toBe(1);
    h.clock.advance(WORK);
    const swept = await h.jobs.sweep();
    expect(swept).toMatchObject({ workTimeouts: 1, recovered: 0 });
    expect((await rawJob(h, storeId, job.id)).state).toBe('timed_out');
  });
});
