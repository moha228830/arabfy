// EDT-4 (spec 11.4.1): an AI build goes on top of the merchant's manual edit, not over it. Real Postgres, Docker
// workshop and gate (as the runner tests), the scripted engine in place of the model. Also: the job records the head
// it was queued on, and a head that moves while the build runs is never overwritten.
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createFakeBuildEngine } from '../../src/modules/studio/infra/engine/fake/fake-engine.ts';
import { createJobs } from '../../src/modules/studio/application/jobs/service.ts';
import { createPostgresJobStore } from '../../src/modules/studio/infra/jobs/postgres-job-store.ts';
import type { GateTheme } from '../../src/modules/themes/application/gate/types.ts';
import type { ThemeSource } from '../../src/modules/themes/domain/render-types.ts';
import { BASE_THEME_DIR, createRunnerKit, OWNER, type RunnerKit } from './runner-kit.ts';
import { rawJob, startJob } from './jobs-kit.ts';

vi.setConfig({ testTimeout: 240_000, hookTimeout: 120_000 });

let kit: RunnerKit;
beforeAll(async () => {
  kit = await createRunnerKit();
});
afterAll(async () => {
  await kit.close();
});

const SETTINGS = 'config/settings_data.json';
const MERCHANT_COLOUR = '#123456';
const baseFile = (path: string): Promise<string> => readFile(join(BASE_THEME_DIR, path), 'utf8');
const asTheme = (files: ThemeSource): GateTheme => ({ files, binaries: {}, symlinks: [], extraTemplates: [] });
/** settings_data.json as the theme contract shapes it: only `current` is read here. */
const SettingsData = z.object({ current: z.record(z.string(), z.unknown()).default({}) }).loose();
const colourOf = (files: ThemeSource | undefined): unknown => SettingsData.parse(JSON.parse(files?.[SETTINGS] ?? '{}')).current['color_primary'];

/** A store with a first build published, and the merchant's own edit of one setting waiting as the working draft. */
async function storeWithManualEdit(name: string): Promise<{ storeId: string; liveId: string; editId: string }> {
  const storeId = await kit.store(name);
  const hero = await baseFile('sections/hero.liquid');
  const first = kit.runner(createFakeBuildEngine([{ do: 'write', path: 'sections/hero.liquid', content: `${hero}\n<!-- first -->\n` }, { do: 'finish', summary: 'first' }]));
  const claimed = await kit.claimed(storeId);
  const built = await first.run({ storeId, jobId: claimed.job.id });
  if (built.outcome !== 'succeeded') throw new Error(`the first build did not succeed: ${built.outcome}`);
  const liveId = built.versionId;
  const files = (await kit.versions.files(storeId, liveId)) ?? {};
  const data = SettingsData.parse(JSON.parse(files[SETTINGS] ?? '{}'));
  data.current['color_primary'] = MERCHANT_COLOUR;
  const edit = await kit.drafts.saveOnto(storeId, liveId, asTheme({ ...files, [SETTINGS]: `${JSON.stringify(data, null, 2)}\n` }), { source: 'editor', actorKind: 'owner', actorId: 'acc-1' });
  if (!edit.ok || edit.status !== 'passed') throw new Error('the manual edit was not saved');
  return { storeId, liveId, editId: edit.versionId };
}

describe('EDT-4: a build on top of a manual edit keeps the edit', () => {
  it('starts from the head it was queued on and saves a version that still has the merchant\'s setting', async () => {
    const { storeId, liveId, editId } = await storeWithManualEdit('over-edit');
    const hero = await baseFile('sections/hero.liquid');
    const engine = createFakeBuildEngine([{ do: 'write', path: 'sections/hero.liquid', content: `${hero}\n<!-- ai second -->\n` }, { do: 'finish', summary: 'second' }]);
    // The base is the head at queue time: the merchant's edit, not the published version.
    const { job } = await startJob(kit.h, storeId, { kind: 'edit', request: 'غيّر الصورة الرئيسية', baseThemeVersionId: editId });
    await kit.h.jobs.claimJob({ storeId, jobId: job.id, owner: OWNER });

    const result = await kit.runner(engine).run({ storeId, jobId: job.id });

    expect(result.outcome).toBe('succeeded');
    if (result.outcome !== 'succeeded') return;
    expect(result.published).toBe(false);
    const based = await kit.h.td.admin.query<{ base_theme_version_id: string }>('SELECT base_theme_version_id FROM build_jobs WHERE id = $1', [job.id]);
    expect(based.rows[0]?.base_theme_version_id).toBe(editId);
    const made = await kit.versions.files(storeId, result.versionId);
    expect(made?.['sections/hero.liquid']).toContain('<!-- ai second -->');
    // The merchant's setting survived the build.
    expect(colourOf(made)).toBe(MERCHANT_COLOUR);
    const row = await kit.h.td.admin.query<{ parent_id: string; source: string; actor_kind: string; summary: string }>('SELECT parent_id, source, actor_kind, summary FROM theme_versions WHERE id = $1', [result.versionId]);
    expect(row.rows[0]).toEqual({ parent_id: editId, source: 'ai', actor_kind: 'ai_job', summary: 'غيّر الصورة الرئيسية' });
    // The build is the new head; the live theme is untouched until the merchant publishes.
    expect(await kit.drafts.head(storeId)).toMatchObject({ versionId: result.versionId, kind: 'working', publishedId: liveId });
  });

  it('a job queued with no base seeds from the head now, not from the published version', async () => {
    const { storeId, editId } = await storeWithManualEdit('no-base');
    const hero = await baseFile('sections/hero.liquid');
    const engine = createFakeBuildEngine([{ do: 'write', path: 'sections/hero.liquid', content: `${hero}\n<!-- ai no base -->\n` }, { do: 'finish', summary: 'x' }]);
    const { job } = await kit.claimed(storeId, 'غيّر', 'edit');
    const result = await kit.runner(engine).run({ storeId, jobId: job.id });
    expect(result.outcome).toBe('succeeded');
    if (result.outcome !== 'succeeded') return;
    expect(colourOf(await kit.versions.files(storeId, result.versionId))).toBe(MERCHANT_COLOUR);
    const parent = await kit.h.td.admin.query<{ parent_id: string }>('SELECT parent_id FROM theme_versions WHERE id = $1', [result.versionId]);
    expect(parent.rows[0]?.parent_id).toBe(editId);
  });
});

describe('the job records the head when it is queued', () => {
  it('through the jobs service, whoever queues it', async () => {
    const { storeId, editId } = await storeWithManualEdit('records-base');
    const jobs = createJobs({ store: createPostgresJobStore(kit.h.td.db), clock: kit.h.clock, headOf: async (id) => (await kit.drafts.head(id))?.versionId });
    const created = await jobs.createJob({ storeId, accountId: '00000000-0000-7000-8000-0000000000aa', kind: 'edit', request: 'x', scopes: ['theme'], uiLocale: 'en' });
    if (!created.ok) throw new Error('no job');
    expect(created.job.baseThemeVersionId).toBe(editId);
    expect(created.job.uiLocale).toBe('en');
  });
});

describe('a head that moves while the build runs', () => {
  it('is not overwritten: the build fails, its version stays in the history, the other change is the head', async () => {
    const { storeId, editId } = await storeWithManualEdit('moved');
    const hero = await baseFile('sections/hero.liquid');
    const engine = createFakeBuildEngine([{ do: 'write', path: 'sections/hero.liquid', content: `${hero}\n<!-- ai lost -->\n` }, { do: 'finish', summary: 'x' }]);
    const { job } = await startJob(kit.h, storeId, { kind: 'edit', request: 'غيّر', baseThemeVersionId: editId });
    await kit.h.jobs.claimJob({ storeId, jobId: job.id, owner: OWNER });
    // While the job's version is in the gate, the merchant saves another edit from the same head (the code editor does).
    let theirs: string | undefined;
    let busy = false;
    kit.gateHook = async () => {
      if (busy || theirs !== undefined) return;
      busy = true;
      const files = (await kit.versions.files(storeId, editId)) ?? {};
      const saved = await kit.drafts.saveOnto(storeId, editId, asTheme({ ...files, 'locales/en.json': files['locales/en.json'] ?? '{}' }), { source: 'code', actorKind: 'owner', actorId: 'acc-1' });
      theirs = saved.ok ? saved.versionId : undefined;
    };
    try {
      const result = await kit.runner(engine).run({ storeId, jobId: job.id });
      expect(result).toEqual({ outcome: 'failed', failureReason: 'draft_moved' });
    } finally {
      kit.gateHook = undefined;
    }
    expect(theirs).toBeDefined();
    expect((await kit.drafts.head(storeId))?.versionId).toBe(theirs);
    expect(kit.logs.some((line) => line.includes('draft_moved'))).toBe(true);
    // Its own reason, in the row and in the merchant's feed, not the generic engine error.
    expect((await rawJob(kit.h, storeId, job.id)).failure_reason).toBe('draft_moved');
    const steps = (await kit.jobs.events({ storeId, jobId: job.id })).filter((e) => e.kind === 'step');
    expect(JSON.stringify(steps)).toContain('تغيّرت مسودة التصميم أثناء البناء');
  });
});
