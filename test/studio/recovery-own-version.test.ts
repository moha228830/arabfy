// A job that already saved a passing theme and then failed its data check goes on from ITS OWN version after a
// worker recovery (spec 11.4.1, 12.2): the base it saves onto is derived from the job's recorded gate verdicts,
// not from memory that a dead worker took with it. Before, the recovered run started from the version the job was
// queued on, found the working draft moved (by the job itself) and ended `draft_moved`. Real Postgres, Docker
// workshop and gate, as the runner tests; the scripted engine and a scripted data check stand in.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createFakeBuildEngine } from '../../src/modules/studio/infra/engine/fake/fake-engine.ts';
import type { DataReport, JobDataCheck } from '../../src/modules/studio/application/runner/ports.ts';
import { BASE_THEME_DIR, createRunnerKit, OWNER, type RunnerKit } from './runner-kit.ts';
import { rawJob, startJob } from './jobs-kit.ts';

vi.setConfig({ testTimeout: 240_000, hookTimeout: 120_000 });

let kit: RunnerKit;
let hero: string;
beforeAll(async () => {
  kit = await createRunnerKit();
  hero = await readFile(join(BASE_THEME_DIR, 'sections/hero.liquid'), 'utf8');
});
afterAll(async () => {
  await kit.close();
});

const PROBLEM: DataReport = { drafts: 1, problems: [{ code: 'product.no_price', entity: 'product', id: 'p1', label: 'عطر' }] };
const FINE: DataReport = { drafts: 1, problems: [] };

describe('a recovery after the theme passed and the data check failed', () => {
  it('goes on from the job\'s own version, keeps its work, and succeeds instead of meeting draft_moved', async () => {
    const storeId = await kit.store('recover-own');
    // The store has a published first build, so the next job is queued on a base that is not the head it will make.
    const first = await kit.claimed(storeId);
    const built = await kit.runner(createFakeBuildEngine([{ do: 'write', path: 'sections/hero.liquid', content: `${hero}\n<!-- first -->\n` }, { do: 'finish', summary: 'first' }])).run({ storeId, jobId: first.job.id });
    if (built.outcome !== 'succeeded') throw new Error('the first build did not succeed');
    const { job } = await startJob(kit.h, storeId, { kind: 'edit', request: 'غيّر الصفحة', baseThemeVersionId: built.versionId });
    await kit.h.jobs.claimJob({ storeId, jobId: job.id, owner: OWNER });

    // Round one: the theme passes, the data does not, and the engine is then asked to repair (and its worker dies there).
    let checks = 0;
    const data: JobDataCheck = { inspect: () => Promise.resolve((checks += 1) === 1 ? PROBLEM : FINE) };
    const stuck = createFakeBuildEngine((_input, run) =>
      run === 0 ? [{ do: 'write', path: 'sections/hero.liquid', content: `${hero}\n<!-- second -->\n` }, { do: 'finish', summary: 'x' }] : [{ do: 'wait', ms: 120_000 }, { do: 'finish', summary: 'never' }],
    );
    const dying = kit.runner(stuck, { data }).run({ storeId, jobId: job.id });
    await vi.waitFor(async () => expect((await rawJob(kit.h, storeId, job.id)).state).toBe('repairing'), { timeout: 90_000, interval: 100 });
    await vi.waitFor(() => expect(stuck.runs).toHaveLength(2), { timeout: 30_000, interval: 50 });
    // What the sweeper does to a job whose worker stopped beating: the lease is freed and one attempt is counted.
    await kit.h.td.admin.query(`UPDATE build_jobs SET lease_owner = NULL, heartbeat_at = NULL, attempt = attempt + 1, last_reason = 'recovered' WHERE id = $1`, [job.id]);
    expect((await dying).outcome).toBe('stopped');
    const ownVersion = (await kit.drafts.head(storeId))?.versionId;
    expect(ownVersion).not.toBe(built.versionId);

    // The recovery: another worker takes the job, and its repair (the data is fine now) must finish it.
    expect(await kit.h.jobs.claimJob({ storeId, jobId: job.id, owner: OWNER })).toBeDefined();
    const engine = createFakeBuildEngine([{ do: 'finish', summary: 'repaired' }]);
    const result = await kit.runner(engine, { data }).run({ storeId, jobId: job.id });

    expect(result.outcome).toBe('succeeded');
    if (result.outcome !== 'succeeded') return;
    // It started from its own version: the first round's work is in the workshop and in the version it saved.
    expect((await kit.versions.files(storeId, result.versionId))?.['sections/hero.liquid']).toContain('<!-- second -->');
    const parent = await kit.h.td.admin.query<{ parent_id: string }>('SELECT parent_id FROM theme_versions WHERE id = $1', [result.versionId]);
    expect(parent.rows[0]?.parent_id).toBe(ownVersion);
    expect(kit.logs.some((line) => line.includes('draft_moved'))).toBe(false);
  });
});
