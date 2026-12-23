// DSN-7 (spec 11.8): the presets of the base theme (design system section 5) as data of the platform. The loader
// refuses a broken preset at start; applying one writes exactly two files of the working draft through the editor's
// own save, names the preset in the history and never publishes; a new store is offered the six presets and neither
// old theme; a store that is live on boutique or restaurant renders as before.
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OWNER_SCOPES, type Actor } from '../../src/kernel/actor.ts';
import { systemClock } from '../../src/kernel/clock.ts';
import { createThemeVersions } from '../../src/modules/themes/application/save-version.ts';
import { createStarters } from '../../src/modules/themes/application/starters.ts';
import { createUploadStage } from '../../src/modules/themes/application/theme-editor/upload-stage.ts';
import { createThemeEditor, type ThemeEditor } from '../../src/modules/themes/application/theme-editor/service.ts';
import { createWorkingDraft, type WorkingDraft } from '../../src/modules/themes/application/working-draft.ts';
import { createEditorDraft } from '../../src/modules/themes/application/working-draft-editor.ts';
import { withPreset } from '../../src/modules/themes/application/presets.ts';
import { PRESET_FILES, type PresetLibrary } from '../../src/modules/themes/domain/presets.ts';
import type { StarterChoices } from '../../src/modules/themes/domain/starters.ts';
import { createPostgresThemeVersions } from '../../src/modules/themes/infra/data/postgres-theme-versions.ts';
import { createPostgresPublishStore } from '../../src/modules/themes/infra/postgres-publish-store.ts';
import { libraryOf, loadPresets, PresetError } from '../../src/modules/themes/infra/presets/folder-presets.ts';
import { readThemeDirectory } from '../../src/modules/themes/infra/gate/theme-directory.ts';
import { createRenderPool, type RenderPool } from '../../src/modules/themes/infra/render/index.ts';
import { createFolderCatalog, THEMES_DIR } from '../../src/modules/themes/infra/starters/folder-catalog.ts';
import { renderRequest } from '../support/fake-storefront.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';
import { GATE_PASSED, seedStore } from './db-seed.ts';
import { currentSettings } from './starters-kit.ts';

const IDS = ['souq', 'atelier', 'maison', 'volt', 'flora', 'mataam'];
const catalog = createFolderCatalog({ dir: THEMES_DIR });
const CHOICES: StarterChoices = { storeName: { ar: 'متجري' }, palette: { primary: '#123456', secondary: '#654321' }, fonts: { ar: 'Cairo', en: 'Inter' }, defaultLanguage: 'ar', whatsapp: '+97455512345' };

let td: TestDatabase;
let drafts: WorkingDraft;
let presets: PresetLibrary;
let editor: ThemeEditor;
let base: Readonly<Record<string, string>>;
let pool: RenderPool;
let counter = 0;

beforeAll(async () => {
  td = await createTestDatabase();
  presets = await loadPresets({ themesDir: THEMES_DIR });
  base = (await readThemeDirectory(join(THEMES_DIR, 'base'))).files;
  const versions = createThemeVersions({ store: createPostgresThemeVersions(td.db), gate: () => Promise.resolve(GATE_PASSED) });
  drafts = createWorkingDraft({ versions, store: createPostgresPublishStore(td.db), recheck: () => Promise.resolve({ passed: true }) });
  const door = createEditorDraft({ drafts, versions });
  editor = createThemeEditor({
    heads: door,
    draft: door,
    presets,
    previews: { open: () => Promise.resolve(undefined) },
    jobs: { hasActiveJob: () => Promise.resolve(false) },
    stage: createUploadStage({ clock: systemClock }),
  });
  pool = createRenderPool({ size: 2 });
  await pool.ready();
}, 120_000);
afterAll(async () => {
  await pool?.close();
  await td.drop();
});

/** A store that is live on `themeId`, the way a first start leaves it. */
async function liveOn(themeId: string): Promise<{ storeId: string; liveId: string; actor: Actor }> {
  counter += 1;
  const storeId = (await seedStore(td, `pre-${String(counter)}-${String(Date.now() % 100000)}`)).id;
  const shipped = await catalog.load(themeId);
  if (shipped === undefined) throw new Error(`no theme ${themeId}`);
  const saved = await drafts.saveOnto(storeId, undefined, shipped, { source: 'starter', actorKind: 'owner', actorId: 'acc-1' });
  if (!saved.ok) throw new Error('first save refused');
  await drafts.publish(storeId, saved.versionId);
  return { storeId, liveId: saved.versionId, actor: { kind: 'owner', id: 'acc-1', storeId, scopes: OWNER_SCOPES } };
}

describe('DSN-7: the loader', () => {
  it('reads the six presets of the base theme, the default first, each fit to ship', () => {
    expect(presets.list().map((p) => p.id)).toEqual(IDS);
    for (const p of presets.list()) {
      expect(p.name.ar).not.toBe('');
      expect(p.name.en).not.toBe('');
      expect(p.home.sections.length).toBeGreaterThanOrEqual(5);
    }
  });

  it('refuses a preset that names a setting the theme does not have, and says which', () => {
    const souq = presets.get('souq');
    if (souq === undefined) throw new Error('no souq');
    const broken = { ...souq, settings: { ...souq.settings, color_nonexistent: '#ffffff' } };
    expect(() => libraryOf([broken], base)).toThrow(/souq.*setting_unknown.*color_nonexistent/u);
  });

  it('refuses a preset that names a section type the theme does not have', () => {
    const souq = presets.get('souq');
    if (souq === undefined) throw new Error('no souq');
    const sections = [...souq.home.sections, { id: 'ghost', type: 'no-such-section', settings: {} }];
    expect(() => libraryOf([{ ...souq, home: { sections } }], base)).toThrow(/section_type_unknown.*ghost/u);
  });

  it('refuses a preset that leaves part of the look unset, or whose palette does not read', () => {
    const souq = presets.get('souq');
    if (souq === undefined) throw new Error('no souq');
    const { radius: _radius, ...rest } = souq.settings;
    expect(() => libraryOf([{ ...souq, settings: rest }], base)).toThrow(/missing look setting.*radius/u);
    expect(() => libraryOf([{ ...souq, settings: { ...souq.settings, color_muted: '#f0f0ec' } }], base)).toThrow(/contrast/u);
  });

  it('refuses a malformed file at start, with its name', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'presets-'));
    try {
      await cp(join(THEMES_DIR, 'base'), join(dir, 'base'), { recursive: true });
      const file = join(dir, 'base', 'presets', 'souq.json');
      const good: unknown = JSON.parse(await readFile(file, 'utf8'));
      await writeFile(file, JSON.stringify({ ...(typeof good === 'object' && good !== null ? good : {}), surprise: true }));
      await expect(loadPresets({ themesDir: dir })).rejects.toThrow(PresetError);
      await expect(loadPresets({ themesDir: dir })).rejects.toThrow(/souq\.json is malformed/u);
      await writeFile(file, '{ not json');
      await expect(loadPresets({ themesDir: dir })).rejects.toThrow(/souq\.json is not valid JSON/u);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it('keeps the presets out of the theme a store gets: the folder is the platform’s, not the theme’s', async () => {
    expect(Object.keys(base).filter((path) => path.startsWith('presets/'))).toEqual([]);
    expect(Object.keys((await catalog.load('base'))?.files ?? {}).filter((path) => path.startsWith('presets/'))).toEqual([]);
  });
});

describe('DSN-7: what a preset writes', () => {
  it('writes the two files and no other, leaving the store’s own settings alone', () => {
    const own = JSON.stringify({ current: { ...currentSettings(base), logo: '/assets/mine.png', brand_name_ar: 'اسمي', whatsapp_number: '+97455512345' } });
    for (const id of IDS) {
      const preset = presets.get(id);
      if (preset === undefined) throw new Error(id);
      const files: Record<string, string> = { ...base, 'config/settings_data.json': own };
      const next = withPreset(files, preset);
      expect(Object.keys(next).toSorted()).toEqual(Object.keys(files).toSorted());
      const changed = Object.keys(files).filter((path) => files[path] !== next[path]);
      expect(changed.every((path) => (PRESET_FILES as readonly string[]).includes(path))).toBe(true);
      const settings = currentSettings(next);
      expect(settings).toMatchObject({ ...preset.settings, logo: '/assets/mine.png', brand_name_ar: 'اسمي', whatsapp_number: '+97455512345' });
      expect(Object.keys(JSON.parse(next['templates/index.json'] ?? '{}').order)).toHaveLength(preset.home.sections.length);
    }
  });

  it('souq is today’s default look: applying it to the base theme changes nothing', () => {
    const souq = presets.get('souq');
    if (souq === undefined) throw new Error('no souq');
    const next = withPreset(base, souq);
    expect(JSON.parse(next['config/settings_data.json'] ?? '')).toEqual(JSON.parse(base['config/settings_data.json'] ?? ''));
    expect(JSON.parse(next['templates/index.json'] ?? '')).toEqual(JSON.parse(base['templates/index.json'] ?? ''));
  });

  it('the six looks differ from each other in colours and in the home page', () => {
    const list = presets.list();
    expect(new Set(list.map((p) => p.settings['color_primary'])).size).toBe(6);
    expect(new Set(list.map((p) => p.settings['color_background'])).size).toBe(6);
    expect(new Set(list.map((p) => JSON.stringify(p.home.sections.map((s) => s.type)))).size).toBeGreaterThanOrEqual(5);
  });
});

describe('DSN-7: applying a preset to a store that has a design', () => {
  it('makes a working draft of two changed files, names the preset in the history, and leaves the live theme alone', async () => {
    const { storeId, liveId, actor } = await liveOn('base');
    const saved = await editor.applyPreset(actor, { base: liveId, preset: 'maison' });
    expect(saved).toMatchObject({ status: 'passed', problems: [] });

    const head = await drafts.head(storeId);
    expect(head).toMatchObject({ versionId: saved.versionId, kind: 'working', publishedId: liveId });
    const [before, after] = await Promise.all([td.admin.query<{ path: string; content: string }>('SELECT path, content FROM theme_files WHERE store_id = $1 AND version_id = $2', [storeId, liveId]), td.admin.query<{ path: string; content: string }>('SELECT path, content FROM theme_files WHERE store_id = $1 AND version_id = $2', [storeId, saved.versionId])]);
    const old = new Map(before.rows.map((r) => [r.path, r.content]));
    const changed = after.rows.filter((r) => old.get(r.path) !== r.content).map((r) => r.path).toSorted();
    expect(changed).toEqual([...PRESET_FILES].toSorted());
    expect(after.rows.length).toBe(before.rows.length);

    const history = await drafts.history(storeId);
    expect(history[0]).toMatchObject({ working: true, provenance: { source: 'starter', actorKind: 'owner', actorId: 'acc-1', summary: 'preset:maison' } });
    const status = await td.admin.query<{ status: string }>('SELECT status FROM theme_versions WHERE store_id = $1 AND id = $2', [storeId, liveId]);
    expect(status.rows[0]?.status).toBe('published');
  });

  it('refuses a stale base with the draft-moved answer and writes nothing', async () => {
    const { storeId, liveId, actor } = await liveOn('base');
    await editor.applyPreset(actor, { base: liveId, preset: 'volt' });
    const count = async (): Promise<number> => Number((await td.admin.query<{ n: string }>('SELECT count(*) AS n FROM theme_versions WHERE store_id = $1', [storeId])).rows[0]?.n);
    const before = await count();
    await expect(editor.applyPreset(actor, { base: liveId, preset: 'flora' })).rejects.toMatchObject({ kind: 'conflict', code: 'theme.draft_moved' });
    expect(await count()).toBe(before);
  });

  it('refuses a preset that does not exist, and a store that may not write themes', async () => {
    const { liveId, actor } = await liveOn('base');
    await expect(editor.applyPreset(actor, { base: liveId, preset: 'boutique' })).rejects.toMatchObject({ kind: 'not_found', code: 'theme_editor.preset_not_found' });
    await expect(editor.applyPreset({ ...actor, kind: 'staff', scopes: new Set(['read_themes' as const]) }, { base: liveId, preset: 'souq' })).rejects.toMatchObject({ kind: 'forbidden' });
  });

  it('is told apart from a store whose own design cannot take it (a custom theme without the sections)', async () => {
    const { liveId, actor } = await liveOn('boutique');
    await expect(editor.applyPreset(actor, { base: liveId, preset: 'maison' })).rejects.toMatchObject({ kind: 'invalid', code: 'theme_editor.edit_invalid' });
  });
});

describe('DSN-7: what a new store is offered', () => {
  it('is the six presets, never boutique or restaurant, and each starts a store on its own look', async () => {
    const starters = createStarters({ catalog, drafts, presets });
    expect(starters.list().map((s) => s.id)).toEqual(IDS);
    for (const s of starters.list()) expect(s.priceUnits).toBe(0);
    for (const old of ['boutique', 'restaurant', 'base']) {
      counter += 1;
      const s = await seedStore(td, `old-${String(counter)}-${String(Date.now() % 100000)}`);
      expect(await starters.applyStarter({ storeId: s.id, starterId: old, choices: CHOICES, actor: { kind: 'account', id: 'acc-1' } })).toEqual({ ok: false, reason: 'unknown_starter' });
    }
    counter += 1;
    const fresh = await seedStore(td, `new-${String(counter)}-${String(Date.now() % 100000)}`);
    const result = await starters.applyStarter({ storeId: fresh.id, starterId: 'flora', choices: CHOICES, actor: { kind: 'account', id: 'acc-1' } });
    expect(result).toMatchObject({ ok: true, published: true });
    if (!result.ok) return;
    const rows = await td.admin.query<{ path: string; content: string }>('SELECT path, content FROM theme_files WHERE store_id = $1 AND version_id = $2', [fresh.id, result.themeVersionId]);
    const files = Object.fromEntries(rows.rows.map((r) => [r.path, r.content]));
    const shipped = (await catalog.load('base'))?.files ?? {};
    expect(Object.keys(files).toSorted()).toEqual(Object.keys(shipped).toSorted());
    expect(Object.keys(files).filter((path) => files[path] !== shipped[path]).toSorted()).toEqual([...PRESET_FILES].toSorted());
    const settings = currentSettings(files);
    // The form's own choices are applied on the preset, not dropped: the merchant's fonts, and his colours (fitted to the page; DSN-14).
    expect(settings['color_primary']).not.toBe(presets.get('flora')?.settings['color_primary']);
    expect(settings['font_ar']).toBe(CHOICES.fonts.ar);
    expect(settings['font_en']).toBe(CHOICES.fonts.en);
    expect(settings['whatsapp_number']).toBe('+97455512345');
    const history = await drafts.history(fresh.id);
    expect(history[0]?.provenance).toMatchObject({ source: 'starter', summary: 'preset:flora' });
  });

  it('still resolves the old theme folders for the stores that are live on them, and they render as before', async () => {
    for (const id of ['boutique', 'restaurant']) {
      const theme = await catalog.load(id);
      expect(Object.keys(theme?.files ?? {})).toContain('templates/index.json');
      expect(Object.keys(theme?.files ?? {}).filter((path) => path.startsWith('presets/'))).toEqual([]);
      for (const locale of ['ar', 'en'] as const) {
        const result = await pool.render(renderRequest(theme?.files ?? {}, { themeVersionId: `tv_${id}`, template: 'index', path: '/', query: {}, locale, data: { kind: 'sample' } }));
        if (!result.ok) throw new Error(`${id}/${locale}: ${JSON.stringify(result.failure)}`);
        expect(result.html).toContain('<main id="main"');
      }
    }
  });
});
