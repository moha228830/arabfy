// BLD-21 (the verifier half): the job token is accepted only for a live job
// that is not waiting for an answer, and only until it expires or is revoked.
// An ended or cancelled job's token is refused; a waiting job's is refused until
// the merchant answers (spec 12.6). Revocation is part of the terminal
// transition itself, in the database.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '../../src/kernel/ids.ts';
import { addStore, createHarness, HOUR, MINUTE, outcome, rawJob, revokedAt, startJob, toState, ACCOUNT_ID, type Harness } from './jobs-kit.ts';

let h: Harness;

beforeAll(async () => {
  h = await createHarness();
});
afterAll(async () => {
  await h.td.drop();
});

async function fresh(state: 'queued' | 'running' | 'gating' | 'repairing' | 'waiting_answer' = 'running') {
  const storeId = await addStore(h, 'tok');
  const started = await startJob(h, storeId, { scopes: ['theme', 'content'] });
  await toState(h, storeId, started.job.id, state);
  return { storeId, jobId: started.job.id, token: started.token };
}

describe('BLD-21: the job token verifier', () => {
  it('knows the job, the store, the account and the scopes of a live job, in every working state', async () => {
    for (const state of ['queued', 'running', 'gating', 'repairing'] as const) {
      const s = await fresh(state);
      expect(await h.verifier.verify(s.token), state).toEqual({
        jobId: s.jobId,
        storeId: s.storeId,
        accountId: ACCOUNT_ID,
        scopes: ['theme', 'content'],
      });
    }
  });

  it('refuses garbage, a token of nobody, and a token whose store part was swapped', async () => {
    const a = await fresh();
    const b = await fresh();
    expect(await h.verifier.verify('')).toBeUndefined();
    expect(await h.verifier.verify('not a token')).toBeUndefined();
    expect(await h.verifier.verify(`${a.storeId}.${'x'.repeat(43)}`)).toBeUndefined();
    const secret = a.token.slice(a.token.indexOf('.') + 1);
    expect(await h.verifier.verify(`${b.storeId}.${secret}`)).toBeUndefined();
    expect(await h.verifier.verify(`${newId()}.${secret}`)).toBeUndefined();
    expect(await h.verifier.verify(a.token.toUpperCase())).toBeUndefined();
    expect(await h.verifier.verify(a.token)).toBeDefined();
  });

  it('a cancelled job, and every job that ended, has a dead token and a revoked row', async () => {
    const cancelled = await fresh('gating');
    expect((await h.jobs.cancel({ storeId: cancelled.storeId, jobId: cancelled.jobId })).ok).toBe(true);
    expect(await h.verifier.verify(cancelled.token)).toBeUndefined();
    expect((await revokedAt(h, cancelled.storeId, cancelled.jobId)).every((r) => r !== null)).toBe(true);

    const failed = await fresh('running');
    const r = await h.jobs.transition({ storeId: failed.storeId, jobId: failed.jobId, from: 'running', to: 'failed', reason: 'fatal', owner: 'worker-1', failureReason: 'engine_error' });
    expect(r.ok).toBe(true);
    expect(await h.verifier.verify(failed.token)).toBeUndefined();

    const timedOut = await fresh('queued');
    h.clock.advance(11 * MINUTE);
    await h.jobs.sweep();
    expect((await rawJob(h, timedOut.storeId, timedOut.jobId)).state).toBe('timed_out');
    expect(await h.verifier.verify(timedOut.token)).toBeUndefined();
  });

  it('is revoked by the database itself: a raw SQL cancel kills the token with no application code involved', async () => {
    const s = await fresh('running');
    const done = await outcome(
      h,
      s.storeId,
      `UPDATE build_jobs SET state = 'cancelled', last_reason = 'cancelled_by_user', state_since = $3 WHERE store_id = $1 AND id = $2`,
      [s.storeId, s.jobId, h.clock.now()],
    );
    expect(done).toBe('ok');
    expect((await revokedAt(h, s.storeId, s.jobId)).every((r) => r !== null)).toBe(true);
    expect(await h.verifier.verify(s.token)).toBeUndefined();
  });

  it('a waiting job refuses its token until the merchant answers, then accepts it again', async () => {
    const s = await fresh('running');
    expect(await h.verifier.verify(s.token)).toBeDefined();
    expect((await h.jobs.ask({ storeId: s.storeId, jobId: s.jobId, owner: 'worker-1', text: 'ما اللون؟' })).ok).toBe(true);
    expect(await h.verifier.verify(s.token)).toBeUndefined();
    // Not revoked, only suspended.
    expect((await revokedAt(h, s.storeId, s.jobId)).every((r) => r === null)).toBe(true);

    h.clock.advance(3 * HOUR);
    expect((await h.jobs.answer({ storeId: s.storeId, jobId: s.jobId, text: 'أخضر' })).ok).toBe(true);
    expect(await h.verifier.verify(s.token)).toBeDefined();
  });

  it('an expired token is refused, and an answer renews the window for the work that is left', async () => {
    const s = await fresh('running');
    h.clock.advance(MINUTE);
    expect((await h.jobs.ask({ storeId: s.storeId, jobId: s.jobId, owner: 'worker-1', text: 'سؤال' })).ok).toBe(true);
    h.clock.advance(5 * HOUR);
    expect((await h.jobs.answer({ storeId: s.storeId, jobId: s.jobId, text: 'جواب' })).ok).toBe(true);
    expect(await h.verifier.verify(s.token)).toBeDefined();

    const old = await fresh('running');
    const row = await h.td.admin.query<{ expires_at: Date; created_at: Date }>('SELECT expires_at, created_at FROM job_tokens WHERE store_id = $1', [old.storeId]);
    const expiresAt = row.rows[0]?.expires_at;
    if (expiresAt === undefined) throw new Error('no token row');
    h.clock.set(new Date(expiresAt.getTime() - 1));
    expect(await h.verifier.verify(old.token)).toBeDefined();
    h.clock.set(expiresAt);
    expect(await h.verifier.verify(old.token)).toBeUndefined();
  });

  it('only the hash is stored, and one token is never shared between two jobs', async () => {
    const s = await fresh();
    const rows = await h.td.admin.query<{ token_hash: string }>('SELECT token_hash FROM job_tokens WHERE store_id = $1', [s.storeId]);
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]?.token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(s.token).not.toContain(rows.rows[0]?.token_hash ?? 'x');
    const t = await fresh();
    expect(t.token).not.toBe(s.token);
  });
});
