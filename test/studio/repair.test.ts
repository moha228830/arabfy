// BLD-7: a theme the engine breaks gets two repairs and then the job fails with
// the design rejected, and the store keeps the version it had. A theme the
// engine can fix goes running → gating → repairing → gating → succeeded. The
// gate is the real one: what is "broken" is a template Liquid cannot read.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createFakeBuildEngine } from '../../src/modules/studio/infra/engine/fake/fake-engine.ts';
import { BASE_THEME_DIR, createRunnerKit, type RunnerKit } from './runner-kit.ts';
import { rawJob } from './jobs-kit.ts';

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

const BROKEN = '{% if %}{% this_tag_is_not_in_the_contract %}';

const versionStates = async (storeId: string): Promise<string[]> =>
  (await kit.h.td.admin.query<{ status: string }>('SELECT status FROM theme_versions WHERE store_id = $1 ORDER BY created_at, id', [storeId])).rows.map((r) => r.status);

const moves = async (storeId: string, jobId: string): Promise<string[]> =>
  (await kit.jobs.events({ storeId, jobId })).filter((e) => e.kind === 'state').map((e) => `${String(e.payload['from'])}>${String(e.payload['to'])}`);

describe('BLD-7: a theme the engine cannot get right', () => {
  it('gets two repairs, then fails as design_rejected, and the store keeps its published version', async () => {
    const storeId = await kit.store('repair-final');
    // The store has a good published theme already: a first build that changed one line.
    const first = await kit.claimed(storeId);
    expect(
      await kit.runner(createFakeBuildEngine([{ do: 'write', path: 'sections/hero.liquid', content: `${hero}\n<!-- v1 -->\n` }, { do: 'finish', summary: 'ok' }])).run({ storeId, jobId: first.job.id }),
    ).toMatchObject({ outcome: 'succeeded', published: true });
    const published = await kit.versions.publishedId(storeId);
    expect(published).toBeDefined();

    const engine = createFakeBuildEngine([{ do: 'write', path: 'sections/hero.liquid', content: BROKEN }, { do: 'finish', summary: 'done' }]);
    const second = await kit.claimed(storeId, 'غيّر الصفحة الرئيسية', 'edit');
    const result = await kit.runner(engine).run({ storeId, jobId: second.job.id });

    expect(result).toEqual({ outcome: 'failed', failureReason: 'design_rejected' });
    const row = await rawJob(kit.h, storeId, second.job.id);
    expect([row.state, row.failure_reason, row.repair_count, row.result_theme_version_id]).toEqual(['failed', 'design_rejected', 2, null]);
    expect(await moves(storeId, second.job.id)).toEqual([
      'queued>running', 'running>gating', 'gating>repairing', 'repairing>gating', 'gating>repairing', 'repairing>gating', 'gating>failed',
    ]);

    // The engine ran three times: the edit, then two repairs that were told what was wrong.
    expect(engine.runs.map((r) => r.mode)).toEqual(['edit', 'repair', 'repair']);
    expect(engine.runs[1]?.instructions).toContain('غيّر الصفحة الرئيسية');
    expect(engine.runs[1]?.instructions).toMatch(/- \[b\d+\] b\d+\./u);

    // The store is exactly as it was: the same version published, the failed ones kept only as failed drafts.
    expect(await kit.versions.publishedId(storeId)).toBe(published);
    expect(await versionStates(storeId)).toEqual(['published', 'failed', 'failed', 'failed']);
    const checks = await kit.h.td.admin.query<{ passed: boolean }>('SELECT passed FROM job_checks WHERE job_id = $1 ORDER BY created_at', [second.job.id]);
    expect(checks.rows.map((c) => c.passed)).toEqual([false, false, false]);
  });

  it('a first build that cannot be fixed leaves the store with no theme at all, never a broken one', async () => {
    const storeId = await kit.store('repair-first');
    const { job } = await kit.claimed(storeId);
    const result = await kit.runner(createFakeBuildEngine([{ do: 'write', path: 'layout/theme.liquid', content: BROKEN }, { do: 'finish', summary: 'x' }])).run({ storeId, jobId: job.id });
    expect(result).toEqual({ outcome: 'failed', failureReason: 'design_rejected' });
    expect(await kit.versions.publishedId(storeId)).toBeUndefined();
  });

  it('a theme the engine fixes on the first repair succeeds, with the repair counted', async () => {
    const storeId = await kit.store('repair-fixed');
    const engine = createFakeBuildEngine((_input, run) => [
      { do: 'write', path: 'sections/hero.liquid', content: run === 0 ? BROKEN : `${hero}\n<!-- fixed -->\n` },
      { do: 'finish', summary: 'done' },
    ]);
    const { job } = await kit.claimed(storeId);
    const result = await kit.runner(engine).run({ storeId, jobId: job.id });

    expect(result.outcome).toBe('succeeded');
    if (result.outcome !== 'succeeded') return;
    expect(result.published).toBe(true);
    const row = await rawJob(kit.h, storeId, job.id);
    expect([row.state, row.repair_count, row.result_theme_version_id]).toEqual(['succeeded', 1, result.versionId]);
    expect(await moves(storeId, job.id)).toEqual(['queued>running', 'running>gating', 'gating>repairing', 'repairing>gating', 'gating>succeeded']);
    expect(engine.runs.map((r) => r.mode)).toEqual(['build', 'repair']);
    expect(await versionStates(storeId)).toEqual(['failed', 'published']);
    expect((await kit.versions.files(storeId, result.versionId))?.['sections/hero.liquid']).toContain('<!-- fixed -->');
  });
});
