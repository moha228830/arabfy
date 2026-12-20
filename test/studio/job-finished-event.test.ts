// A job that ends announces it (spec 15, docs/design/events/studio.job_finished.v1.json): one event, written in
// the same transaction as the move to the end state, once per job, with ids and tokens only. Notifications
// ("the build is done") and the metrics (builds, AI edits) are made from it.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '../../src/kernel/ids.ts';
import { addStore, after, createHarness, HOUR, MINUTE, rawJob, startJob, toState, type Harness } from './jobs-kit.ts';

let h: Harness;

beforeAll(async () => {
  h = await createHarness();
});
afterAll(async () => {
  await h.td.drop();
});

interface Finished {
  readonly entity_id: string;
  readonly entity_type: string;
  readonly entity_version: number;
  readonly payload: Record<string, unknown>;
}

async function finishedOf(storeId: string, jobId: string): Promise<Finished[]> {
  const r = await h.td.admin.query<Finished>(
    "SELECT entity_id, entity_type, entity_version, payload FROM outbox_events WHERE store_id = $1 AND type = 'studio.job_finished' AND entity_id = $2",
    [storeId, jobId],
  );
  return r.rows;
}

describe('studio.job_finished', () => {
  it('is written once when a merchant stops a job, and not again when the stop is repeated', async () => {
    const storeId = await addStore(h, 'fin-cancel');
    const { job } = await startJob(h, storeId);
    expect(await finishedOf(storeId, job.id)).toEqual([]);
    expect((await h.jobs.cancel({ storeId, jobId: job.id })).ok).toBe(true);
    expect(await finishedOf(storeId, job.id)).toEqual([{ entity_id: job.id, entity_type: 'build_job', entity_version: 1, payload: { outcome: 'cancelled', kind: 'build' } }]);
    expect(await h.jobs.cancel({ storeId, jobId: job.id })).toEqual({ ok: false, reason: 'already_ended' });
    expect(await finishedOf(storeId, job.id)).toHaveLength(1);
  });

  it('says failed when the worker gives up, once, however often the move is tried', async () => {
    const storeId = await addStore(h, 'fin-failed');
    const { job } = await startJob(h, storeId, { kind: 'edit' });
    await toState(h, storeId, job.id, 'running');
    const move = { storeId, jobId: job.id, from: 'running', to: 'failed', reason: 'fatal', owner: 'worker-1', failureReason: 'engine_error' } as const;
    expect((await h.jobs.transition(move)).ok).toBe(true);
    expect((await h.jobs.transition(move)).ok).toBe(false);
    expect((await finishedOf(storeId, job.id)).map((e) => e.payload)).toEqual([{ outcome: 'failed', kind: 'edit' }]);
  });

  it('says failed for a job that waited too long in the queue (the sweeper ends it)', async () => {
    const storeId = await addStore(h, 'fin-timeout');
    const { job } = await startJob(h, storeId);
    h.clock.set(after(HOUR));
    await h.jobs.sweep();
    expect((await rawJob(h, storeId, job.id)).state).toBe('timed_out');
    expect((await finishedOf(storeId, job.id)).map((e) => e.payload)).toEqual([{ outcome: 'failed', kind: 'build' }]);
    await h.jobs.sweep();
    expect(await finishedOf(storeId, job.id)).toHaveLength(1);
  });

  it('says done when the job passes its gate, and carries no text a person wrote', async () => {
    const storeId = await addStore(h, 'fin-done');
    const { job } = await startJob(h, storeId);
    await toState(h, storeId, job.id, 'gating');
    await h.jobs.markProduced({ storeId, jobId: job.id, themeChanged: false, dataChanged: true });
    await h.td.admin.query(
      "INSERT INTO job_checks (store_id, job_id, id, checker, passed, result, theme_version_id, created_at) VALUES ($1, $2, $3, 'data_check', true, '{}'::jsonb, NULL, $4)",
      [storeId, job.id, newId(), after(MINUTE)],
    );
    const moved = await h.jobs.transition({ storeId, jobId: job.id, from: 'gating', to: 'succeeded', reason: 'gate_passed', owner: 'worker-1' });
    expect(moved.ok).toBe(true);
    const events = await finishedOf(storeId, job.id);
    expect(events.map((e) => e.payload)).toEqual([{ outcome: 'done', kind: 'build' }]);
    expect(JSON.stringify(events)).not.toContain('متجر');
  });

  it('writes nothing for a move that is not an end', async () => {
    const storeId = await addStore(h, 'fin-running');
    const { job } = await startJob(h, storeId);
    await toState(h, storeId, job.id, 'repairing');
    expect(await finishedOf(storeId, job.id)).toEqual([]);
  });
});
