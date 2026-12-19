// BLD-23: a job that stays `queued` for ten minutes becomes `timed_out` with
// the reason "busy", and a worker that dies during `gating` has its job
// recovered (spec 12.2). The sweeper enumerates across stores with the
// platform role, so one run must see the jobs of every store.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { JOB_LIMITS } from '../../src/modules/studio/domain/job.ts';
import { addStore, createHarness, MINUTE, rawJob, revokedAt, SECOND, startJob, toState, type Harness } from './jobs-kit.ts';

let h: Harness;

beforeEach(async () => {
  h = await createHarness();
});
afterEach(async () => {
  await h.td.drop();
});

const QUEUE = JOB_LIMITS.queuedTimeoutMs;

describe('BLD-23: a job nobody takes within ten minutes times out', () => {
  it('9:59.999 is still queued, 10:00 is timed_out with the reason busy', async () => {
    const storeId = await addStore(h, 'queue');
    const { job, token } = await startJob(h, storeId);

    h.clock.advance(QUEUE - 1);
    expect((await h.jobs.sweep()).queueTimeouts).toBe(0);
    expect((await rawJob(h, storeId, job.id)).state).toBe('queued');

    h.clock.advance(1);
    expect((await h.jobs.sweep()).queueTimeouts).toBe(1);
    const row = await rawJob(h, storeId, job.id);
    expect([row.state, row.failure_reason, row.last_reason]).toEqual(['timed_out', 'busy', 'timed_out']);
    expect(await h.verifier.verify(token)).toBeUndefined();
    expect((await revokedAt(h, storeId, job.id)).every((r) => r !== null)).toBe(true);
    const events = await h.jobs.events({ storeId, jobId: job.id });
    expect(events.at(-1)?.payload).toMatchObject({ from: 'queued', to: 'timed_out', reason: 'timed_out' });

    const next = await h.jobs.createJob({ storeId, accountId: job.accountId, kind: 'edit', request: 'again', scopes: ['theme'] });
    expect(next.ok).toBe(true);
  });

  it('one sweep sees the queued jobs of every store, and only the old ones time out', async () => {
    const stores = await Promise.all([addStore(h, 'q'), addStore(h, 'q'), addStore(h, 'q')]);
    const [a, b, c] = stores;
    if (a === undefined || b === undefined || c === undefined) throw new Error('stores');
    const old1 = await startJob(h, a);
    const old2 = await startJob(h, b);
    h.clock.advance(QUEUE - MINUTE);
    const fresh = await startJob(h, c);
    h.clock.advance(MINUTE);

    expect((await h.jobs.sweep()).queueTimeouts).toBe(2);
    expect((await rawJob(h, a, old1.job.id)).state).toBe('timed_out');
    expect((await rawJob(h, b, old2.job.id)).state).toBe('timed_out');
    expect((await rawJob(h, c, fresh.job.id)).state).toBe('queued');
  });

  it('a job a worker took in time is not timed out as queued', async () => {
    const storeId = await addStore(h, 'queue');
    const { job } = await startJob(h, storeId);
    h.clock.advance(QUEUE - SECOND);
    expect((await h.jobs.claimNext('w1'))?.id).toBe(job.id);
    h.clock.advance(5 * SECOND);
    expect((await h.jobs.sweep()).queueTimeouts).toBe(0);
    expect((await rawJob(h, storeId, job.id)).state).toBe('running');
  });

  it('claims the oldest queued job first, across stores', async () => {
    const [a, b] = [await addStore(h, 'q'), await addStore(h, 'q')];
    const first = await startJob(h, a);
    h.clock.advance(SECOND);
    const second = await startJob(h, b);
    expect((await h.jobs.claimNext('w1'))?.id).toBe(first.job.id);
    expect((await h.jobs.claimNext('w2'))?.id).toBe(second.job.id);
    expect(await h.jobs.claimNext('w3')).toBeUndefined();
  });
});

describe('BLD-23: a worker that dies during gating has its job recovered', () => {
  it('after 90 seconds without a heartbeat the job is gating again with attempt 1, and a worker takes it', async () => {
    const storeId = await addStore(h, 'gate');
    const { job } = await startJob(h, storeId);
    await toState(h, storeId, job.id, 'gating', 'dead-worker');

    h.clock.advance(JOB_LIMITS.leaseLostMs);
    expect((await h.jobs.sweep()).recovered).toBe(1);
    const row = await rawJob(h, storeId, job.id);
    expect([row.state, row.attempt, row.lease_owner]).toEqual(['gating', 1, null]);

    const taken = await h.jobs.claimNext('live-worker');
    expect(taken).toMatchObject({ id: job.id, state: 'gating', attempt: 1, leaseOwner: 'live-worker' });
  });
});
