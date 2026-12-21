// EDT-2: every path a theme version travels carries its binaries. A picture the AI made must still be there after an
// edit build, an editor save, a restore and a start from a template: each of them makes a new version, and a version
// that forgot the images would put broken pictures on a live store. Real Postgres and Docker workshop, real gate
// (b7 is the stand-in, as in the runner tests); the pictures' own serving is in theme-binaries.test.ts.
import { createPostgresPublishStore } from '../../src/modules/themes/infra/postgres-publish-store.ts';
import { createWorkingDraft } from '../../src/modules/themes/application/working-draft.ts';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createFakeBuildEngine } from '../../src/modules/studio/infra/engine/fake/fake-engine.ts';
import { createThemeEditorSave } from '../../src/modules/themes/application/editor-save.ts';
import { createStarters } from '../../src/modules/themes/application/starters.ts';
import { loadStoredTheme } from '../../src/modules/themes/application/stored-theme.ts';
import { createFolderCatalog } from '../../src/modules/themes/infra/starters/folder-catalog.ts';
import { BASE_THEME_DIR, createRunnerKit, type RunnerKit } from '../studio/runner-kit.ts';
import { readFile } from 'node:fs/promises';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 120_000 });

const HERO = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 9, 9, 9, 1]);
const ABOUT = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 7]);

let kit: RunnerKit;
beforeAll(async () => {
  kit = await createRunnerKit();
});
afterAll(async () => {
  await kit.close();
});

const same = (a: Uint8Array | undefined, b: Uint8Array): boolean => a !== undefined && Buffer.from(a).equals(Buffer.from(b));

async function buildWithImages(storeId: string): Promise<string> {
  const hero = await readFile(join(BASE_THEME_DIR, 'sections/hero.liquid'), 'utf8');
  const engine = createFakeBuildEngine([
    { do: 'write', path: 'assets/hero.jpg', content: HERO },
    { do: 'write', path: 'assets/about.png', content: ABOUT },
    { do: 'write', path: 'sections/hero.liquid', content: `${hero}\n<!-- v1 -->\n` },
    { do: 'finish', summary: 'done' },
  ]);
  const { job } = await kit.claimed(storeId);
  const result = await kit.runner(engine).run({ storeId, jobId: job.id });
  expect(result.outcome).toBe('succeeded');
  if (result.outcome !== 'succeeded') throw new Error('the first build did not succeed');
  return result.versionId;
}

describe('a build', () => {
  it('stores the pictures the engine made with the version it passes (EDT-1, through the runner)', async () => {
    const storeId = await kit.store('carry-build');
    const versionId = await buildWithImages(storeId);
    const stored = await kit.versions.binaries(storeId, versionId);
    expect(Object.keys(stored ?? {}).toSorted()).toEqual(['assets/about.png', 'assets/hero.jpg']);
    expect(same(stored?.['assets/hero.jpg'], HERO)).toBe(true);
    expect(kit.gated.at(-1)?.input.binaryContents).toBeDefined();
  });

  it('an edit build seeded from that version still has the pictures, though it touched only text', async () => {
    const storeId = await kit.store('carry-edit');
    const first = await buildWithImages(storeId);
    const hero = (await kit.versions.files(storeId, first))?.['sections/hero.liquid'] ?? '';
    const engine = createFakeBuildEngine([
      // The picture must be in the workshop for the engine to see it.
      { do: 'exec', argv: ['test', '-f', 'assets/hero.jpg'] },
      { do: 'write', path: 'sections/hero.liquid', content: `${hero}\n<!-- v2 -->\n` },
      { do: 'finish', summary: 'done' },
    ]);
    const { job } = await kit.claimed(storeId, 'غيّر النص', 'edit');
    const result = await kit.runner(engine).run({ storeId, jobId: job.id });
    expect(result.outcome).toBe('succeeded');
    if (result.outcome !== 'succeeded') return;
    expect(result.versionId).not.toBe(first);
    const stored = await kit.versions.binaries(storeId, result.versionId);
    expect(same(stored?.['assets/hero.jpg'], HERO)).toBe(true);
    expect(same(stored?.['assets/about.png'], ABOUT)).toBe(true);
  });

  it('an edit build whose only change is a new picture is a change, not "nothing changed"', async () => {
    const storeId = await kit.store('carry-image-only');
    await buildWithImages(storeId);
    const engine = createFakeBuildEngine([
      { do: 'write', path: 'assets/hero.jpg', content: Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 5, 5, 5]) },
      { do: 'finish', summary: 'done' },
    ]);
    const { job } = await kit.claimed(storeId, 'غيّر الصورة', 'edit');
    const result = await kit.runner(engine).run({ storeId, jobId: job.id });
    expect(result.outcome).toBe('succeeded');
    if (result.outcome !== 'succeeded') return;
    expect((await kit.versions.binaries(storeId, result.versionId))?.['assets/hero.jpg']?.byteLength).toBe(7);
  });
});

describe('an editor save and a restore', () => {
  it("the editor's save of a version's own files keeps its pictures", async () => {
    const storeId = await kit.store('carry-editor');
    const first = await buildWithImages(storeId);
    const parent = await loadStoredTheme(kit.versions, storeId, first);
    expect(parent).toBeDefined();
    if (parent === undefined) return;
    const editor = createThemeEditorSave({ versions: kit.versions, jobs: { hasActiveJob: () => Promise.resolve(false) } });
    const edited = { ...parent, files: { ...parent.files, 'config/settings_data.json': '{"current":{"x":"1"}}' } };
    const saved = await editor.save({ storeId, parentId: first, theme: edited });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    const stored = await kit.versions.binaries(storeId, saved.saved.versionId);
    expect(same(stored?.['assets/hero.jpg'], HERO)).toBe(true);
    // The gate that judged it saw the pictures too, and the describing meta says what they are.
    expect(kit.gated.at(-1)?.input.binaries['assets/hero.jpg']).toEqual({ bytes: HERO.byteLength, sniff: 'jpeg' });
  });

  it('restoring an earlier version makes a new one with that version\'s pictures, not the latest ones', async () => {
    const storeId = await kit.store('carry-restore');
    const first = await buildWithImages(storeId);
    const parent = await loadStoredTheme(kit.versions, storeId, first);
    if (parent === undefined) throw new Error('no parent');
    const editor = createThemeEditorSave({ versions: kit.versions, jobs: { hasActiveJob: () => Promise.resolve(false) } });
    const later = await editor.save({ storeId, parentId: first, theme: { ...parent, binaryContents: { 'assets/hero.jpg': Uint8Array.from([0xff, 0xd8, 0xff, 1]) } } });
    if (!later.ok) throw new Error('save refused');
    // Restore = save the earlier version's own theme as a new version.
    const earlier = await loadStoredTheme(kit.versions, storeId, first);
    if (earlier === undefined) throw new Error('no earlier');
    const restored = await editor.save({ storeId, parentId: first, theme: earlier });
    if (!restored.ok) throw new Error('restore refused');
    expect(restored.saved.versionId).not.toBe(first);
    expect(same((await kit.versions.binaries(storeId, restored.saved.versionId))?.['assets/hero.jpg'], HERO)).toBe(true);
  });

  it('a version the store does not have loads as nothing', async () => {
    const storeId = await kit.store('carry-missing');
    expect(await loadStoredTheme(kit.versions, storeId, '00000000-0000-7000-8000-000000000000')).toBeUndefined();
  });
});

describe('a start from a template', () => {
  it('keeps the pictures the template ships, and a stray file is never a database error', async () => {
    const root = await mkdtemp(join(tmpdir(), 'starter-'));
    try {
      await mkdir(join(root, 'base'), { recursive: true });
      await cp(BASE_THEME_DIR, join(root, 'base'), { recursive: true });
      await mkdir(join(root, 'base', 'assets'), { recursive: true });
      await writeFile(join(root, 'base', 'assets', 'logo.png'), ABOUT);
      await writeFile(join(root, 'base', 'assets', '.DS_Store'), Buffer.from([1]));
      const storeId = await kit.store('carry-starter');
      const starters = createStarters({
        catalog: createFolderCatalog({ dir: root }),
        drafts: createWorkingDraft({ versions: kit.versions, store: createPostgresPublishStore(kit.h.td.db), recheck: () => Promise.resolve({ passed: true }) }),
      });
      await starters.applyStarter({
        storeId,
        starterId: 'base',
        choices: { storeName: { ar: 'متجر' }, palette: { primary: '#1f6f4a', secondary: '#c2410c' }, fonts: { ar: 'Cairo', en: 'Montserrat' }, defaultLanguage: 'ar' },
        actor: { kind: 'account', id: 'a' },
      });
      // Whatever the gate said, the version was written with the picture the template ships.
      const row = await kit.h.td.admin.query<{ id: string }>('SELECT id FROM theme_versions WHERE store_id = $1', [storeId]);
      const stored = await kit.versions.binaries(storeId, row.rows[0]?.id ?? '');
      expect(Object.keys(stored ?? {})).toEqual(['assets/logo.png']);
      expect(same(stored?.['assets/logo.png'], ABOUT)).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
