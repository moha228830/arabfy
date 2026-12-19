// BLD-3: `succeeded` cannot be written without a passing check row for each
// checker the job needs, and the database is what says no (spec 12.2). The
// first group talks to Postgres as a raw arabfy_app connection with no
// application code in between; the second goes through the job service.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '../../src/kernel/ids.ts';
import { GATE_FAILED, GATE_PASSED, seedVersion } from '../themes/db-seed.ts';
import { addStore, after, createHarness, MINUTE, outcome, rawJob, startJob, toState, type Harness } from './jobs-kit.ts';

let h: Harness;

beforeAll(async () => {
  h = await createHarness();
});
afterAll(async () => {
  await h.td.drop();
});

const START_ISO = '2030-01-01T00:00:00.000Z';
const DATA_PASSED = { passed: true, drafts: 3 };
const DATA_FAILED = { passed: false, problems: ['bad price'] };

interface Gating {
  readonly storeId: string;
  readonly jobId: string;
}

async function gatingJob(flags: { theme?: boolean; data?: boolean }): Promise<Gating> {
  const storeId = await addStore(h, 'done');
  const { job } = await startJob(h, storeId);
  await toState(h, storeId, job.id, 'gating');
  await h.jobs.markProduced({ storeId, jobId: job.id, themeChanged: flags.theme === true, dataChanged: flags.data === true });
  return { storeId, jobId: job.id };
}

function insertCheck(g: Gating, checker: string, passed: boolean, result: unknown, versionId: string | null): Promise<string> {
  return outcome(
    h,
    g.storeId,
    `INSERT INTO job_checks (store_id, job_id, id, checker, passed, result, theme_version_id, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [g.storeId, g.jobId, newId(), checker, passed, JSON.stringify(result), versionId, after(MINUTE)],
  );
}

function succeed(g: Gating, resultVersion: string | null): Promise<string> {
  return outcome(
    h,
    g.storeId,
    `UPDATE build_jobs SET state = 'succeeded', last_reason = 'gate_passed', state_since = $3, result_theme_version_id = $4
     WHERE store_id = $1 AND id = $2`,
    [g.storeId, g.jobId, after(2 * MINUTE), resultVersion],
  );
}

describe('BLD-3: succeeded needs a passing check for every checker the job needs', () => {
  it('a job that changed the theme cannot succeed without a theme_gate check', async () => {
    const g = await gatingJob({ theme: true });
    const v = await seedVersion(h.td, g.storeId, { final: 'passed' });
    expect(await succeed(g, v)).toMatch(/^23514.*build_jobs\.done/);
    expect((await rawJob(h, g.storeId, g.jobId)).state).toBe('gating');
  });

  it('a job that changed data cannot succeed without a data_check', async () => {
    const g = await gatingJob({ data: true });
    expect(await succeed(g, null)).toMatch(/^23514.*build_jobs\.done/);
  });

  it('a job that changed nothing cannot succeed at all', async () => {
    const g = await gatingJob({});
    expect(await succeed(g, null)).toMatch(/^23514.*build_jobs\.nothing_changed/);
  });

  it('a failed check does not count', async () => {
    const g = await gatingJob({ data: true });
    expect(await insertCheck(g, 'data_check', false, DATA_FAILED, null)).toBe('ok');
    expect(await succeed(g, null)).toMatch(/^23514.*build_jobs\.done/);
  });

  it('a passing data_check lets a data-only job succeed, and the job ends with no result version', async () => {
    const g = await gatingJob({ data: true });
    expect(await insertCheck(g, 'data_check', true, DATA_PASSED, null)).toBe('ok');
    expect(await succeed(g, null)).toBe('ok');
    expect((await rawJob(h, g.storeId, g.jobId)).state).toBe('succeeded');
  });

  it('the theme_gate check must be for the version the job names as its result', async () => {
    const g = await gatingJob({ theme: true });
    const checked = await seedVersion(h.td, g.storeId, { final: 'passed' });
    const other = await seedVersion(h.td, g.storeId, { final: 'passed' });
    expect(await insertCheck(g, 'theme_gate', true, GATE_PASSED, checked)).toBe('ok');
    expect(await succeed(g, other)).toMatch(/^23514.*build_jobs\.done/);
    expect(await succeed(g, null)).toMatch(/^23514.*build_jobs\.done/);
    expect(await succeed(g, checked)).toBe('ok');
    expect((await rawJob(h, g.storeId, g.jobId)).result_theme_version_id).toBe(checked);
  });

  it('a job that changed no theme cannot name a result version', async () => {
    const g = await gatingJob({ data: true });
    const v = await seedVersion(h.td, g.storeId, { final: 'passed' });
    await insertCheck(g, 'data_check', true, DATA_PASSED, null);
    expect(await succeed(g, v)).toMatch(/^23514/);
  });

  it('a job that changed both needs both checks', async () => {
    const g = await gatingJob({ theme: true, data: true });
    const v = await seedVersion(h.td, g.storeId, { final: 'passed' });
    await insertCheck(g, 'theme_gate', true, GATE_PASSED, v);
    expect(await succeed(g, v)).toMatch(/^23514.*build_jobs\.done/);
    await insertCheck(g, 'data_check', true, DATA_PASSED, null);
    expect(await succeed(g, v)).toBe('ok');
  });

  it('a check from before a repair does not carry over to the next round', async () => {
    const storeId = await addStore(h, 'rounds');
    const { job } = await startJob(h, storeId);
    await toState(h, storeId, job.id, 'gating');
    await h.jobs.markProduced({ storeId, jobId: job.id, dataChanged: true });
    const g = { storeId, jobId: job.id };
    await insertCheck(g, 'data_check', true, DATA_PASSED, null);
    // The theme gate (not needed by this job) could still have refused: the job is sent to repair anyway.
    const back = await h.jobs.transition({ storeId, jobId: job.id, from: 'gating', to: 'repairing', reason: 'gate_failed_repairable', owner: 'worker-1' });
    expect(back.ok).toBe(true);
    const again = await h.jobs.transition({ storeId, jobId: job.id, from: 'repairing', to: 'gating', reason: 'engine_done', owner: 'worker-1' });
    expect(again.ok).toBe(true);
    expect(await succeed(g, null)).toMatch(/^23514.*build_jobs\.done/);
    expect(await insertCheck(g, 'data_check', true, DATA_PASSED, null)).toBe('ok');
    expect(await succeed(g, null)).toBe('ok');
  });

  it('a job is born queued: it cannot be inserted as succeeded', async () => {
    const storeId = await addStore(h, 'born');
    const r = await outcome(
      h,
      storeId,
      `INSERT INTO build_jobs (store_id, id, account_id, kind, state, request, last_reason, data_changed, created_at, state_since)
       VALUES ($1, $2, $2, 'edit', 'succeeded', 'x', 'gate_passed', true, $3, $3)`,
      [storeId, newId(), START_ISO],
    );
    expect(r).toMatch(/^23514/);
  });
});

describe('BLD-3: the rows that count as evidence are honest and cannot be changed', () => {
  it('a check that says passed over a failing gate result is refused, and so is the opposite', async () => {
    const g = await gatingJob({ theme: true });
    const v = await seedVersion(h.td, g.storeId, { final: 'passed' });
    expect(await insertCheck(g, 'theme_gate', true, GATE_FAILED, v)).toMatch(/^23514/);
    expect(await insertCheck(g, 'theme_gate', true, { passed: true }, v)).toMatch(/^23514/);
    expect(await insertCheck(g, 'theme_gate', false, GATE_PASSED, v)).toMatch(/^23514/);
    expect(await insertCheck(g, 'data_check', true, DATA_FAILED, null)).toMatch(/^23514/);
    expect(await insertCheck(g, 'theme_gate', true, GATE_PASSED, null)).toMatch(/^23514/);
    expect(await insertCheck(g, 'data_check', true, DATA_PASSED, v)).toMatch(/^23514/);
    expect(await insertCheck(g, 'lint', true, DATA_PASSED, null)).toMatch(/^23514/);
  });

  it('a checker has one result per round', async () => {
    const g = await gatingJob({ data: true });
    expect(await insertCheck(g, 'data_check', false, DATA_FAILED, null)).toBe('ok');
    expect(await insertCheck(g, 'data_check', true, DATA_PASSED, null)).toMatch(/^23505/);
  });

  it('checks are written while the job is gating and never again', async () => {
    const storeId = await addStore(h, 'notgating');
    const { job } = await startJob(h, storeId);
    const g = { storeId, jobId: job.id };
    expect(await insertCheck(g, 'data_check', true, DATA_PASSED, null)).toMatch(/^23514.*job_checks\.not_gating/);
    await toState(h, storeId, job.id, 'gating');
    expect(await insertCheck(g, 'data_check', true, DATA_PASSED, null)).toBe('ok');
    expect(await outcome(h, storeId, 'UPDATE job_checks SET passed = false WHERE store_id = $1', [storeId])).toMatch(/^42501/);
    expect(await outcome(h, storeId, 'DELETE FROM job_checks WHERE store_id = $1', [storeId])).toMatch(/^42501/);
  });
});

describe('BLD-3: the same rule seen from the job service', () => {
  it('names the missing checkers instead of failing, and succeeds once they are recorded', async () => {
    const g = await gatingJob({ theme: true, data: true });
    const v = await seedVersion(h.td, g.storeId, { final: 'passed' });
    const attempt = () =>
      h.jobs.transition({
        storeId: g.storeId,
        jobId: g.jobId,
        from: 'gating',
        to: 'succeeded',
        reason: 'gate_passed',
        owner: 'worker-1',
        resultThemeVersionId: v,
      });
    expect(await attempt()).toEqual({ ok: false, reason: 'checks_missing', missing: ['theme_gate', 'data_check'] });

    const theme = await h.jobs.recordCheck({ storeId: g.storeId, jobId: g.jobId, checker: 'theme_gate', passed: true, result: GATE_PASSED, themeVersionId: v });
    expect(theme).toEqual({ ok: true });
    expect(await attempt()).toEqual({ ok: false, reason: 'checks_missing', missing: ['data_check'] });

    await h.jobs.recordCheck({ storeId: g.storeId, jobId: g.jobId, checker: 'data_check', passed: true, result: DATA_PASSED });
    const done = await attempt();
    expect(done.ok).toBe(true);
    const row = await rawJob(h, g.storeId, g.jobId);
    expect(row.state).toBe('succeeded');
    expect(row.result_theme_version_id).toBe(v);
  });

  it('refuses a job that produced nothing, and a check recorded twice or out of turn', async () => {
    const g = await gatingJob({});
    const r = await h.jobs.transition({ storeId: g.storeId, jobId: g.jobId, from: 'gating', to: 'succeeded', reason: 'gate_passed', owner: 'worker-1' });
    expect(r).toEqual({ ok: false, reason: 'nothing_changed' });

    const storeId = await addStore(h, 'turn');
    const { job } = await startJob(h, storeId);
    const early = await h.jobs.recordCheck({ storeId, jobId: job.id, checker: 'data_check', passed: true, result: DATA_PASSED });
    expect(early).toEqual({ ok: false, reason: 'not_gating' });
    await toState(h, storeId, job.id, 'gating');
    expect(await h.jobs.recordCheck({ storeId, jobId: job.id, checker: 'data_check', passed: true, result: DATA_PASSED })).toEqual({ ok: true });
    expect(await h.jobs.recordCheck({ storeId, jobId: job.id, checker: 'data_check', passed: true, result: DATA_PASSED })).toEqual({
      ok: false,
      reason: 'already_recorded',
    });
  });
});
