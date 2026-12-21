// The runner's happy path (BLD-1's orchestration, with a scripted engine):
// claim, workshop filled with the base theme, engine, pull, a saved version, the
// full gate, `succeeded`, and the first build is published. Real Postgres, real
// Docker workshop, real gate.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createFakeBuildEngine } from '../../src/modules/studio/infra/engine/fake/fake-engine.ts';
import { BASE_THEME_DIR, createRunnerKit, type RunnerKit } from './runner-kit.ts';
import { rawJob, revokedAt } from './jobs-kit.ts';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 120_000 });

let kit: RunnerKit;
beforeAll(async () => {
  kit = await createRunnerKit();
});
afterAll(async () => {
  await kit.close();
});

const baseFile = (path: string): Promise<string> => readFile(join(BASE_THEME_DIR, path), 'utf8');

const status = async (storeId: string, versionId: string): Promise<string | undefined> =>
  (await kit.h.td.admin.query<{ status: string }>('SELECT status FROM theme_versions WHERE store_id = $1 AND id = $2', [storeId, versionId])).rows[0]?.status;

describe('a first build, from the claim to a published theme', () => {
  it('goes running → gating → succeeded, saves a passed version built on the base theme, and publishes it', async () => {
    const storeId = await kit.store('happy');
    const hero = await baseFile('sections/hero.liquid');
    const engine = createFakeBuildEngine([
      { do: 'say', text: 'building the home page' },
      { do: 'write', path: 'sections/hero.liquid', content: `${hero}\n<!-- coffee -->\n` },
      { do: 'finish', summary: 'done' },
    ]);
    const runner = kit.runner(engine);
    const { job, token } = await kit.claimed(storeId);

    const result = await runner.run({ storeId, jobId: job.id });

    expect(result.outcome).toBe('succeeded');
    if (result.outcome !== 'succeeded') return;
    expect(result.published).toBe(true);
    expect(kit.gated.at(-1)?.input.storeId).toBe(storeId);
    expect(kit.gated.at(-1)?.result.passed).toBe(true);
    const row = await rawJob(kit.h, storeId, job.id);
    expect([row.state, row.result_theme_version_id, row.theme_changed, row.repair_count]).toEqual(['succeeded', result.versionId, true, 0]);
    expect(await status(storeId, result.versionId)).toBe('published');

    // The version holds the whole theme: the base theme's files plus the engine's edit.
    const saved = await kit.versions.files(storeId, result.versionId);
    expect(saved?.['sections/hero.liquid']).toContain('<!-- coffee -->');
    expect(saved?.['layout/theme.liquid']).toBe(await baseFile('layout/theme.liquid'));

    // The states the job went through, in order, and the one gate check recorded for it.
    const events = await kit.jobs.events({ storeId, jobId: job.id });
    const moves = events.filter((e) => e.kind === 'state').map((e) => `${String(e.payload['from'])}>${String(e.payload['to'])}`);
    expect(moves).toEqual(['queued>running', 'running>gating', 'gating>succeeded']);
    const checks = await kit.h.td.admin.query<{ checker: string; passed: boolean; theme_version_id: string }>('SELECT checker, passed, theme_version_id FROM job_checks WHERE job_id = $1', [job.id]);
    expect(checks.rows).toEqual([{ checker: 'theme_gate', passed: true, theme_version_id: result.versionId }]);
    expect(events.some((e) => e.kind === 'step' && e.payload['text'] === 'building the home page')).toBe(true);

    // Every door the run opened is shut: the token is revoked, the workshop is gone.
    expect((await revokedAt(kit.h, storeId, job.id)).every((r) => r !== null)).toBe(true);
    expect(await kit.h.verifier.verify(token)).toBeUndefined();
    expect(await kit.provider.sweep()).toBe(0);
  });

  it('gives the engine its own workshop\'s doors and a live token of the job, not the creator\'s', async () => {
    const storeId = await kit.store('doors');
    // Nothing written: the run ends at once as 'nothing changed', which is all this test needs of it.
    const engine = createFakeBuildEngine([{ do: 'finish', summary: 'x' }]);
    const runner = kit.runner(engine);
    const { job, token } = await kit.claimed(storeId, 'متجر عطور');
    await runner.run({ storeId, jobId: job.id });
    const input = engine.runs[0];
    expect(input?.mode).toBe('build');
    expect(input?.instructions).toBe('متجر عطور');
    expect(input?.themeRoot).toBe('/work/theme');
    expect(input?.doors.modelId).toBe('test/pinned-model');
    expect(input?.doors.relayUrl).toMatch(/^http:\/\/\d+\.\d+\.\d+\.\d+:8080\/v1$/u);
    expect(input?.doors.toolsUrl).toMatch(/^http:\/\/\d+\.\d+\.\d+\.\d+:8081\/tools$/u);
    expect(input?.doors.token).toMatch(new RegExp(`^${storeId}\\.`, 'u'));
    expect(input?.doors.token).not.toBe(token);
  });
});

describe('a build that changes nothing', () => {
  it('fails with nothing_changed, runs no gate, and leaves the store without a theme', async () => {
    const storeId = await kit.store('nothing');
    const gates = kit.gated.length;
    const runner = kit.runner(createFakeBuildEngine([{ do: 'finish', summary: 'looked around' }]));
    const { job } = await kit.claimed(storeId);
    expect(await runner.run({ storeId, jobId: job.id })).toEqual({ outcome: 'failed', failureReason: 'nothing_changed' });
    const row = await rawJob(kit.h, storeId, job.id);
    expect([row.state, row.failure_reason]).toEqual(['failed', 'nothing_changed']);
    expect(kit.gated).toHaveLength(gates);
    expect(await kit.versions.publishedId(storeId)).toBeUndefined();
  });
});
