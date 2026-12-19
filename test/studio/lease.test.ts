// BLD-4: a worker dies in the middle of a job. The job is recovered within 90
// seconds in the state it was in, and after the second recovery the next loss
// makes it `failed` with recoveries_exhausted (spec 12.2). Time is the fixed
// clock; the sweeper and the workers all read it.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { JOB_LIMITS } from '../../src/modules/studio/domain/job.ts';
import { addStore, createHarness, rawJob, revokedAt, SECOND, startJob, toState, type DrivenState, type Harness } from './jobs-kit.ts';

let h: Harness;

beforeEach(async () => {
  h = await createHarness();
});
afterEach(async () => {
  await h.td.drop();
});

const LEASE = JOB_LIMITS.leaseLostMs;

describe('BLD-4: a lost lease is recovered, twice, then the job fails', () => {
  for (const state of ['running', 'gating', 'repairing'] as const satisfies readonly DrivenState[]) {
    it(`a job in ${state} comes back in ${state} with attempt + 1 and goes to another worker`, async () => {
      const storeId = await addStore(h, 'lease');
      const { job } = await startJob(h, storeId);
      await toState(h, storeId, job.id, state, 'w1');

      h.clock.advance(LEASE - 1);
      expect((await h.jobs.sweep()).recovered).toBe(0);
      expect((await rawJob(h, storeId, job.id)).attempt).toBe(0);

      h.clock.advance(1);
      const swept = await h.jobs.sweep();
      expect(swept.recovered).toBe(1);
      const row = await rawJob(h, storeId, job.id);
      expect([row.state, row.attempt, row.lease_owner, row.last_reason]).toEqual([state, 1, null, 'recovered']);

      const events = await h.jobs.events({ storeId, jobId: job.id });
      const last = events.at(-1);
      expect(last?.kind).toBe('state');
      expect(last?.payload).toMatchObject({ from: state, to: state, reason: 'recovered', attempt: 1 });

      // Nothing is left to recover until a worker holds it again.
      h.clock.advance(10 * LEASE);
      expect((await h.jobs.sweep()).recovered).toBe(0);

      const claimed = await h.jobs.claimNext('w2');
      expect(claimed).toMatchObject({ id: job.id, state, attempt: 1, leaseOwner: 'w2' });

      // The dead worker is told so, and cannot move the job.
      expect(await h.jobs.heartbeat({ storeId, jobId: job.id, owner: 'w1' })).toBe(false);
      const late = await h.jobs.transition({ storeId, jobId: job.id, from: state, to: 'failed', reason: 'fatal', owner: 'w1', failureReason: 'engine_error' });
      expect(late).toEqual({ ok: false, reason: 'lost' });
      expect((await rawJob(h, storeId, job.id)).state).toBe(state);
    });
  }

  it('the second loss is recovered, the third fails the job with recoveries_exhausted and frees the store', async () => {
    const storeId = await addStore(h, 'lease');
    const { job, token } = await startJob(h, storeId);
    await toState(h, storeId, job.id, 'gating', 'w1');

    for (const [index, worker] of ['w2', 'w3'].entries()) {
      h.clock.advance(LEASE);
      expect((await h.jobs.sweep()).recovered).toBe(1);
      expect((await rawJob(h, storeId, job.id)).attempt).toBe(index + 1);
      expect((await h.jobs.claimNext(worker))?.leaseOwner).toBe(worker);
    }
    expect(JOB_LIMITS.maxAttempts).toBe(2);
    expect(await h.verifier.verify(token)).toBeDefined();

    h.clock.advance(LEASE);
    const swept = await h.jobs.sweep();
    expect(swept).toMatchObject({ recovered: 0, exhausted: 1 });
    const row = await rawJob(h, storeId, job.id);
    expect([row.state, row.failure_reason, row.attempt]).toEqual(['failed', 'recoveries_exhausted', 2]);
    expect(await h.verifier.verify(token)).toBeUndefined();
    expect((await revokedAt(h, storeId, job.id)).every((r) => r !== null)).toBe(true);

    const next = await h.jobs.createJob({ storeId, accountId: job.accountId, kind: 'edit', request: 'again', scopes: ['theme'] });
    expect(next.ok).toBe(true);
  });

  it('a worker that heartbeats every 15 seconds is never recovered', async () => {
    const storeId = await addStore(h, 'beat');
    const { job } = await startJob(h, storeId);
    await toState(h, storeId, job.id, 'running', 'w1');
    for (let i = 0; i < 20; i += 1) {
      h.clock.advance(JOB_LIMITS.heartbeatMs);
      expect(await h.jobs.heartbeat({ storeId, jobId: job.id, owner: 'w1' })).toBe(true);
      expect((await h.jobs.sweep()).recovered).toBe(0);
    }
    const row = await rawJob(h, storeId, job.id);
    expect([row.state, row.attempt, row.lease_owner]).toEqual(['running', 0, 'w1']);
  });

  it('a job nobody holds a lease on (queued, waiting for the merchant) is not "lost"', async () => {
    const storeId = await addStore(h, 'idle');
    const { job } = await startJob(h, storeId);
    h.clock.advance(60 * SECOND);
    expect((await h.jobs.sweep()).recovered).toBe(0);
    expect((await rawJob(h, storeId, job.id)).state).toBe('queued');

    const other = await addStore(h, 'idle');
    const waiting = await startJob(h, other);
    await toState(h, other, waiting.job.id, 'waiting_answer', 'w1');
    h.clock.advance(60 * 60 * 1000);
    const swept = await h.jobs.sweep();
    expect(swept.recovered).toBe(0);
    expect((await rawJob(h, other, waiting.job.id)).state).toBe('waiting_answer');
  });

  it('only a worker that still holds the lease can move a leased job; others are told they lost', async () => {
    const storeId = await addStore(h, 'owner');
    const { job } = await startJob(h, storeId);
    await toState(h, storeId, job.id, 'running', 'w1');
    const stranger = await h.jobs.transition({ storeId, jobId: job.id, from: 'running', to: 'gating', reason: 'engine_done', owner: 'w9' });
    expect(stranger).toEqual({ ok: false, reason: 'lost' });
    const owner = await h.jobs.transition({ storeId, jobId: job.id, from: 'running', to: 'gating', reason: 'engine_done', owner: 'w1' });
    expect(owner.ok).toBe(true);
    // A claim of a job somebody holds changes nothing.
    expect(await h.jobs.claimJob({ storeId, jobId: job.id, owner: 'w2' })).toBeUndefined();
    expect((await rawJob(h, storeId, job.id)).lease_owner).toBe('w1');
  });
});
