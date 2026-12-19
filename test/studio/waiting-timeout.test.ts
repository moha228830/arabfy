// BLD-15: a job that waits for the merchant's answer for 24 hours becomes
// `cancelled` (reason answer_timeout) and the store accepts a new job (spec
// 12.2). The 24 hours count from the moment the question was asked.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { JOB_LIMITS } from '../../src/modules/studio/domain/job.ts';
import { addStore, createHarness, HOUR, MINUTE, rawJob, revokedAt, startJob, toState, type Harness } from './jobs-kit.ts';

let h: Harness;

beforeEach(async () => {
  h = await createHarness();
});
afterEach(async () => {
  await h.td.drop();
});

const DAY = JOB_LIMITS.answerTimeoutMs;

async function waitingJob(storeId: string): Promise<{ jobId: string; token: string }> {
  const { job, token } = await startJob(h, storeId);
  h.clock.advance(MINUTE);
  await toState(h, storeId, job.id, 'running');
  h.clock.advance(4 * MINUTE);
  const asked = await h.jobs.ask({ storeId, jobId: job.id, owner: 'worker-1', text: 'أي لون تفضّل؟' });
  expect(asked.ok).toBe(true);
  return { jobId: job.id, token };
}

describe('BLD-15: waiting for an answer ends after 24 hours', () => {
  it('one millisecond short of 24 hours the job still waits; at 24 hours it is cancelled', async () => {
    const storeId = await addStore(h, 'wait');
    const { jobId } = await waitingJob(storeId);

    h.clock.advance(DAY - 1);
    expect((await h.jobs.sweep()).answerTimeouts).toBe(0);
    expect((await rawJob(h, storeId, jobId)).state).toBe('waiting_answer');
    expect((await h.jobs.createJob({ storeId, accountId: '0192f0a0-0000-7000-8000-0000000000a1', kind: 'edit', request: 'x', scopes: ['theme'] })).ok).toBe(false);

    h.clock.advance(1);
    expect((await h.jobs.sweep()).answerTimeouts).toBe(1);
    const row = await rawJob(h, storeId, jobId);
    expect([row.state, row.last_reason, row.failure_reason]).toEqual(['cancelled', 'answer_timeout', null]);
    const events = await h.jobs.events({ storeId, jobId });
    expect(events.at(-1)?.payload).toMatchObject({ from: 'waiting_answer', to: 'cancelled', reason: 'answer_timeout' });
  });

  it('the store accepts a new job afterwards, and the old token is dead', async () => {
    const storeId = await addStore(h, 'wait');
    const { jobId, token } = await waitingJob(storeId);
    h.clock.advance(DAY);
    await h.jobs.sweep();
    expect((await revokedAt(h, storeId, jobId)).every((r) => r !== null)).toBe(true);
    expect(await h.verifier.verify(token)).toBeUndefined();

    const next = await h.jobs.createJob({ storeId, accountId: '0192f0a0-0000-7000-8000-0000000000a1', kind: 'edit', request: 'try again', scopes: ['theme'] });
    expect(next.ok).toBe(true);
  });

  it('an answer just before the deadline resumes the job and the old deadline no longer applies', async () => {
    const storeId = await addStore(h, 'wait');
    const { jobId, token } = await waitingJob(storeId);
    h.clock.advance(DAY - MINUTE);
    const answered = await h.jobs.answer({ storeId, jobId, text: 'أزرق' });
    expect(answered.ok).toBe(true);
    expect((await rawJob(h, storeId, jobId)).state).toBe('running');
    expect(await h.verifier.verify(token)).toBeDefined();

    h.clock.advance(2 * MINUTE);
    const swept = await h.jobs.sweep();
    expect(swept.answerTimeouts).toBe(0);
    expect((await rawJob(h, storeId, jobId)).state).toBe('running');
  });

  it('the deadline of a job in another state is not the answer deadline, and an answer to a job that is not waiting is lost', async () => {
    const storeId = await addStore(h, 'wait');
    const { job } = await startJob(h, storeId);
    await toState(h, storeId, job.id, 'running');
    expect(await h.jobs.answer({ storeId, jobId: job.id, text: 'x' })).toEqual({ ok: false, reason: 'lost' });
    h.clock.advance(HOUR);
    expect((await h.jobs.sweep()).answerTimeouts).toBe(0);
  });
});
