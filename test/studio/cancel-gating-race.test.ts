// BLD-16 (the database half): a cancel and a gate success arrive in the same
// instant, on real connections. Exactly one of them wins, the job ends in one
// terminal state, and when the cancel wins nothing is publishable: the job
// names no result version and the theme version stays `passed`, never
// published (spec 12.2 rule 4). Run in a loop so a race that exists shows up.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GATE_PASSED, seedVersion } from '../themes/db-seed.ts';
import { addStore, createHarness, rawJob, revokedAt, startJob, toState, type Harness } from './jobs-kit.ts';

let h: Harness;

beforeAll(async () => {
  h = await createHarness();
});
afterAll(async () => {
  await h.td.drop();
});

interface Scene {
  readonly storeId: string;
  readonly jobId: string;
  readonly versionId: string;
  readonly token: string;
}

/** A job in `gating` whose theme passed the gate, ready for either the success or the cancel. */
async function gatingScene(): Promise<Scene> {
  const storeId = await addStore(h, 'race');
  const { job, token } = await startJob(h, storeId);
  await toState(h, storeId, job.id, 'gating');
  const versionId = await seedVersion(h.td, storeId, { final: 'passed' });
  await h.jobs.markProduced({ storeId, jobId: job.id, themeChanged: true });
  const recorded = await h.jobs.recordCheck({ storeId, jobId: job.id, checker: 'theme_gate', passed: true, result: GATE_PASSED, themeVersionId: versionId });
  expect(recorded).toEqual({ ok: true });
  return { storeId, jobId: job.id, versionId, token };
}

const gate = (s: Scene) =>
  h.jobs.transition({
    storeId: s.storeId,
    jobId: s.jobId,
    from: 'gating',
    to: 'succeeded',
    reason: 'gate_passed',
    owner: 'worker-1',
    resultThemeVersionId: s.versionId,
  });

const cancel = (s: Scene) => h.jobs.cancel({ storeId: s.storeId, jobId: s.jobId });

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function themeStatus(s: Scene): Promise<string | undefined> {
  const r = await h.td.admin.query<{ status: string }>('SELECT status FROM theme_versions WHERE store_id = $1 AND id = $2', [s.storeId, s.versionId]);
  return r.rows[0]?.status;
}

async function terminalEvents(s: Scene): Promise<number> {
  const events = await h.jobs.events({ storeId: s.storeId, jobId: s.jobId });
  return events.filter((e) => e.kind === 'state' && ['succeeded', 'cancelled'].includes(String(e.payload['to']))).length;
}

describe('BLD-16: cancel and gate success at the same instant', () => {
  it('a cancel that comes first wins: nothing is publishable, and the gate is told it lost', async () => {
    const s = await gatingScene();
    expect((await cancel(s)).ok).toBe(true);
    expect(await gate(s)).toEqual({ ok: false, reason: 'lost' });
    const row = await rawJob(h, s.storeId, s.jobId);
    expect([row.state, row.result_theme_version_id]).toEqual(['cancelled', null]);
    expect(await themeStatus(s)).toBe('passed');
  });

  it('a gate success that comes first wins: the cancel is told the job already ended', async () => {
    const s = await gatingScene();
    expect((await gate(s)).ok).toBe(true);
    expect(await cancel(s)).toEqual({ ok: false, reason: 'already_ended' });
    const row = await rawJob(h, s.storeId, s.jobId);
    expect([row.state, row.result_theme_version_id]).toEqual(['succeeded', s.versionId]);
  });

  it('50 races: one terminal state each time, one winner, and no publishable result when the cancel wins', async () => {
    const wins = { cancel: 0, gate: 0 };
    for (let i = 0; i < 50; i += 1) {
      const s = await gatingScene();
      const delay = i % 4;
      const [g, c] = await Promise.all([
        pause(delay === 1 ? 2 : 0).then(() => gate(s)),
        pause(delay === 2 ? 2 : 0).then(() => cancel(s)),
      ]);

      expect(g.ok !== c.ok, `race ${i}: exactly one wins`).toBe(true);
      const row = await rawJob(h, s.storeId, s.jobId);
      expect(await terminalEvents(s), `race ${i}: one terminal event`).toBe(1);
      expect((await revokedAt(h, s.storeId, s.jobId)).every((r) => r !== null), `race ${i}: token revoked`).toBe(true);
      expect(await h.verifier.verify(s.token)).toBeUndefined();

      if (c.ok) {
        wins.cancel += 1;
        expect(g, `race ${i}`).toEqual({ ok: false, reason: 'lost' });
        expect([row.state, row.result_theme_version_id], `race ${i}`).toEqual(['cancelled', null]);
        expect(await themeStatus(s), `race ${i}: the version is a passed draft, not published`).toBe('passed');
        const publishable = await h.td.admin.query('SELECT 1 FROM build_jobs WHERE store_id = $1 AND result_theme_version_id = $2', [s.storeId, s.versionId]);
        expect(publishable.rowCount, `race ${i}: no job offers the version`).toBe(0);
      } else {
        wins.gate += 1;
        expect(c, `race ${i}`).toEqual({ ok: false, reason: 'already_ended' });
        expect([row.state, row.result_theme_version_id], `race ${i}`).toEqual(['succeeded', s.versionId]);
      }
    }
    expect(wins.cancel + wins.gate).toBe(50);
  });
});
