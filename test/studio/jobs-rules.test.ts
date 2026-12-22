// The rules of the build job that no single BLD criterion owns: one active job
// per store, the counters and their limits, event numbering, isolation between
// stores, what the application role may and may not touch, and the refusals of
// the use cases. Where a rule belongs to the database it is tried on a raw
// arabfy_app connection as well.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { JOB_LIMITS } from '../../src/modules/studio/domain/job.ts';
import { newId } from '../../src/kernel/ids.ts';
import { ACCOUNT_ID, addStore, after, createHarness, MINUTE, outcome, rawJob, startJob, toState, type Harness } from './jobs-kit.ts';

let h: Harness;

beforeAll(async () => {
  h = await createHarness();
});
afterAll(async () => {
  await h.td.drop();
});

const input = (storeId: string, request = 'x') => ({ storeId, accountId: ACCOUNT_ID, kind: 'edit' as const, request, scopes: ['theme' as const] });

describe('rule 2: one active job per store', () => {
  it('a second job is refused while one is active, in any active state, and accepted once it ends', async () => {
    let lastStore = '';
    let lastJob = '';
    for (const state of ['queued', 'running', 'waiting_answer', 'gating', 'repairing'] as const) {
      const storeId = await addStore(h);
      const { job } = await startJob(h, storeId);
      await toState(h, storeId, job.id, state);
      expect(await h.jobs.createJob(input(storeId)), state).toEqual({ ok: false, reason: 'active_job_exists' });
      lastStore = storeId;
      lastJob = job.id;
    }
    expect((await h.jobs.cancel({ storeId: lastStore, jobId: lastJob })).ok).toBe(true);
    expect((await h.jobs.createJob(input(lastStore))).ok).toBe(true);
  });

  it('another store is not affected, and the database itself refuses a second active row', async () => {
    const [a, b] = [await addStore(h), await addStore(h)];
    await startJob(h, a);
    expect((await h.jobs.createJob(input(b))).ok).toBe(true);
    const raw = await outcome(
      h,
      a,
      `INSERT INTO build_jobs (store_id, id, account_id, kind, request, created_at, state_since) VALUES ($1, $2, $3, 'edit', 'x', $4, $4)`,
      [a, newId(), ACCOUNT_ID, after(0)],
    );
    expect(raw).toMatch(/^23505/);
  });

  it('refuses an empty request, an oversized one, and a job without scopes', async () => {
    const storeId = await addStore(h);
    expect(await h.jobs.createJob(input(storeId, ''))).toEqual({ ok: false, reason: 'invalid_request' });
    expect(await h.jobs.createJob(input(storeId, 'م'.repeat(20_001)))).toEqual({ ok: false, reason: 'invalid_request' });
    expect(await h.jobs.createJob({ ...input(storeId), scopes: [] })).toEqual({ ok: false, reason: 'invalid_request' });
    expect((await h.jobs.createJob(input(storeId, 'م'.repeat(20_000)))).ok).toBe(true);
  });
});

describe('counters and their limits', () => {
  it('repair_count rises with the move to repairing, stops at 2, and the third repair is refused', async () => {
    const storeId = await addStore(h);
    const { job } = await startJob(h, storeId);
    await toState(h, storeId, job.id, 'gating');
    const go = (from: 'gating' | 'repairing', to: 'gating' | 'repairing', reason: 'engine_done' | 'gate_failed_repairable') =>
      h.jobs.transition({ storeId, jobId: job.id, from, to, reason, owner: 'worker-1' });

    for (let round = 1; round <= JOB_LIMITS.maxRepairs; round += 1) {
      expect((await go('gating', 'repairing', 'gate_failed_repairable')).ok).toBe(true);
      expect((await rawJob(h, storeId, job.id)).repair_count).toBe(round);
      expect((await go('repairing', 'gating', 'engine_done')).ok).toBe(true);
      expect((await rawJob(h, storeId, job.id)).repair_count).toBe(round);
    }
    expect(await go('gating', 'repairing', 'gate_failed_repairable')).toEqual({ ok: false, reason: 'repairs_exhausted' });
    const raw = await outcome(
      h,
      storeId,
      `UPDATE build_jobs SET state = 'repairing', last_reason = 'gate_failed_repairable', state_since = $3, repair_count = 3 WHERE store_id = $1 AND id = $2`,
      [storeId, job.id, after(MINUTE)],
    );
    expect(raw).toMatch(/^23514/);
    const final = await h.jobs.transition({ storeId, jobId: job.id, from: 'gating', to: 'failed', reason: 'gate_failed_final', owner: 'worker-1' });
    expect(final.ok).toBe(true);
    expect((await rawJob(h, storeId, job.id)).failure_reason).toBe('design_rejected');
  });

  it('nobody can edit repair_count by hand, and model_requests only go up to 150', async () => {
    const storeId = await addStore(h);
    const { job } = await startJob(h, storeId);
    await toState(h, storeId, job.id, 'running');
    const set = (column: string, value: number) =>
      outcome(h, storeId, `UPDATE build_jobs SET ${column} = $3 WHERE store_id = $1 AND id = $2`, [storeId, job.id, value]);
    expect(await set('repair_count', 1)).toMatch(/^23514.*build_jobs\.counters/);
    expect(await set('model_requests', JOB_LIMITS.maxModelRequests)).toBe('ok');
    expect(await set('model_requests', JOB_LIMITS.maxModelRequests + 1)).toMatch(/^23514/);
    expect(await set('model_requests', 3)).toMatch(/^23514.*build_jobs\.counters/);
  });

  it('countModelRequest counts one by one and refuses the 151st', async () => {
    const storeId = await addStore(h);
    const { job } = await startJob(h, storeId);
    expect(await h.jobs.countModelRequest({ storeId, jobId: job.id })).toEqual({ ok: true, count: 1 });
    await toState(h, storeId, job.id, 'running');
    await h.td.admin.query('UPDATE build_jobs SET model_requests = $3 WHERE store_id = $1 AND id = $2', [storeId, job.id, JOB_LIMITS.maxModelRequests - 1]);
    expect(await h.jobs.countModelRequest({ storeId, jobId: job.id })).toEqual({ ok: true, count: JOB_LIMITS.maxModelRequests });
    expect(await h.jobs.countModelRequest({ storeId, jobId: job.id })).toEqual({ ok: false, reason: 'cap_reached' });
    await h.jobs.cancel({ storeId, jobId: job.id });
    expect(await h.jobs.countModelRequest({ storeId, jobId: job.id })).toEqual({ ok: false, reason: 'not_active' });
  });

  it('markProduced sets flags that never go back, and a finished job takes none', async () => {
    const storeId = await addStore(h);
    const { job } = await startJob(h, storeId);
    await toState(h, storeId, job.id, 'running');
    expect((await h.jobs.markProduced({ storeId, jobId: job.id, dataChanged: true }))?.dataChanged).toBe(true);
    const both = await h.jobs.markProduced({ storeId, jobId: job.id, themeChanged: true, dataChanged: false });
    expect([both?.themeChanged, both?.dataChanged]).toEqual([true, true]);
    expect(await outcome(h, storeId, 'UPDATE build_jobs SET data_changed = false WHERE store_id = $1', [storeId])).toMatch(/^23514/);
    await h.jobs.cancel({ storeId, jobId: job.id });
    expect(await h.jobs.markProduced({ storeId, jobId: job.id, dataChanged: true })).toBeUndefined();
  });
});

describe('failure reasons and the final states', () => {
  it('failed needs a reason and only failed (or a busy time-out) may have one', async () => {
    const storeId = await addStore(h);
    const { job } = await startJob(h, storeId);
    await toState(h, storeId, job.id, 'running');
    await expect(h.jobs.transition({ storeId, jobId: job.id, from: 'running', to: 'failed', reason: 'fatal', owner: 'worker-1' })).rejects.toMatchObject({
      code: 'jobs.failure_reason_required',
    });
    const raw = (to: string, reason: string, failure: string | null) =>
      outcome(h, storeId, `UPDATE build_jobs SET state = $3, last_reason = $4, state_since = $5, failure_reason = $6 WHERE store_id = $1 AND id = $2`, [
        storeId, job.id, to, reason, after(MINUTE), failure,
      ]);
    expect(await raw('failed', 'fatal', null)).toMatch(/^23514/);
    expect(await raw('cancelled', 'cancelled_by_user', 'engine_error')).toMatch(/^23514/);
    expect(await raw('timed_out', 'timed_out', 'engine_error')).toMatch(/^23514/);
    expect(await raw('failed', 'fatal', 'because I said so')).toMatch(/^23514/);
    expect(await raw('failed', 'fatal', 'nothing_changed')).toBe('ok');
  });

  it('draft_moved is a failure reason the database accepts (0042)', async () => {
    const storeId = await addStore(h);
    const { job } = await startJob(h, storeId);
    await toState(h, storeId, job.id, 'running');
    const result = await outcome(h, storeId, `UPDATE build_jobs SET state = 'failed', last_reason = 'fatal', state_since = $3, failure_reason = 'draft_moved' WHERE store_id = $1 AND id = $2`, [storeId, job.id, after(MINUTE)]);
    expect(result).toBe('ok');
  });

  it('a finished job is frozen: no column changes, nothing deletes it', async () => {
    const storeId = await addStore(h);
    const { job } = await startJob(h, storeId);
    await h.jobs.cancel({ storeId, jobId: job.id });
    expect(await outcome(h, storeId, 'UPDATE build_jobs SET model_requests = 5 WHERE store_id = $1', [storeId])).toMatch(/^23001.*build_jobs\.frozen/);
    expect(await outcome(h, storeId, 'UPDATE build_jobs SET request = $2 WHERE store_id = $1', [storeId, 'changed'])).toMatch(/^42501/);
    expect(await outcome(h, storeId, 'DELETE FROM build_jobs WHERE store_id = $1', [storeId])).toMatch(/^42501/);
    expect(await outcome(h, storeId, "UPDATE build_jobs SET state = 'queued', last_reason = NULL WHERE store_id = $1", [storeId])).toMatch(/^23514/);
  });
});

describe('events', () => {
  it('numbers them 1, 2, 3 without gaps even when twenty are appended at once', async () => {
    const storeId = await addStore(h);
    const { job } = await startJob(h, storeId);
    await toState(h, storeId, job.id, 'running');
    const before = (await h.jobs.events({ storeId, jobId: job.id })).length;
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) => h.jobs.appendEvent({ storeId, jobId: job.id, kind: 'step', payload: { n: i } })),
    );
    expect(results.every((r) => r.ok)).toBe(true);
    const events = await h.jobs.events({ storeId, jobId: job.id });
    expect(events.map((e) => e.seq)).toEqual(Array.from({ length: before + 20 }, (_, i) => i + 1));
    expect(events.slice(0, before).map((e) => e.kind)).toEqual(Array(before).fill('state'));
  });

  it('records the question and the answer with the merchant words, and every move as a state event', async () => {
    const storeId = await addStore(h);
    const { job } = await startJob(h, storeId);
    await toState(h, storeId, job.id, 'running');
    await h.jobs.ask({ storeId, jobId: job.id, owner: 'worker-1', text: 'هل تبيع أونلاين؟' });
    await h.jobs.answer({ storeId, jobId: job.id, text: 'نعم' });
    const events = await h.jobs.events({ storeId, jobId: job.id });
    expect(events.map((e) => e.kind)).toEqual(['state', 'state', 'question', 'state', 'answer']);
    expect(events[2]?.payload).toEqual({ text: 'هل تبيع أونلاين؟' });
    expect(events[4]?.payload).toEqual({ text: 'نعم' });
    expect(events[0]?.payload).toMatchObject({ from: 'queued', to: 'running', reason: 'claimed' });
  });

  it('a finished job takes no more steps, only its own state event; and an unknown job or kind is refused', async () => {
    const storeId = await addStore(h);
    const { job } = await startJob(h, storeId);
    expect(await h.jobs.appendEvent({ storeId, jobId: job.id, kind: 'step', payload: {} })).toMatchObject({ ok: true });
    await h.jobs.cancel({ storeId, jobId: job.id });
    expect(await h.jobs.appendEvent({ storeId, jobId: job.id, kind: 'step', payload: {} })).toEqual({ ok: false, reason: 'ended' });
    expect(await h.jobs.appendEvent({ storeId, jobId: newId(), kind: 'step', payload: {} })).toEqual({ ok: false, reason: 'not_found' });
    const insert = (kind: string, payload: string) =>
      outcome(h, storeId, `INSERT INTO job_events (store_id, job_id, kind, payload, created_at) VALUES ($1, $2, $3, $4, $5)`, [storeId, job.id, kind, payload, after(0)]);
    expect(await insert('gossip', '{}')).toMatch(/^23514/);
    expect(await insert('state', '[1]')).toMatch(/^23514/);
    expect(await insert('step', '{}')).toMatch(/^23514.*job_events\.ended/);
    expect(await insert('state', '{}')).toBe('ok');
    expect(await outcome(h, storeId, 'UPDATE job_events SET kind = $2 WHERE store_id = $1', [storeId, 'step'])).toMatch(/^42501/);
    expect(await outcome(h, storeId, 'DELETE FROM job_events WHERE store_id = $1', [storeId])).toMatch(/^42501/);
  });
});

describe('isolation between stores', () => {
  it("another store cannot see, move, cancel, check or read events of a store's job", async () => {
    const [a, b] = [await addStore(h), await addStore(h)];
    const { job } = await startJob(h, a);
    await toState(h, a, job.id, 'running');
    expect(await h.jobs.getJob({ storeId: b, jobId: job.id })).toBeUndefined();
    expect(await h.jobs.cancel({ storeId: b, jobId: job.id })).toEqual({ ok: false, reason: 'not_found' });
    expect(await h.jobs.transition({ storeId: b, jobId: job.id, from: 'running', to: 'gating', reason: 'engine_done', owner: 'worker-1' })).toEqual({ ok: false, reason: 'lost' });
    expect(await h.jobs.events({ storeId: b, jobId: job.id })).toEqual([]);
    expect(await h.jobs.heartbeat({ storeId: b, jobId: job.id, owner: 'worker-1' })).toBe(false);
    expect((await rawJob(h, a, job.id)).state).toBe('running');
  });

  it('a connection with no store sees nothing in any studio table; the platform role sees jobs only', async () => {
    const storeId = await addStore(h);
    await startJob(h, storeId);
    for (const table of ['build_jobs', 'job_events', 'job_checks', 'job_tokens']) {
      const none = await h.td.rawPool('arabfy_app').query(`SELECT 1 FROM ${table}`);
      expect(none.rowCount, table).toBe(0);
    }
    const seen = await h.td.db.withPlatform(async (tx) => {
      const jobs = await sql<{ n: string }>`SELECT count(*) AS n FROM build_jobs`.execute(tx);
      const events = await sql<{ n: string }>`SELECT count(*) AS n FROM job_events`.execute(tx);
      const tokens = await sql<{ n: string }>`SELECT count(*) AS n FROM job_tokens`.execute(tx);
      return [Number(jobs.rows[0]?.n), Number(events.rows[0]?.n), Number(tokens.rows[0]?.n)];
    });
    expect(seen[0]).toBeGreaterThan(0);
    expect(seen.slice(1)).toEqual([0, 0]);
  });
});
