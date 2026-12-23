// THM-9, the part that needs no browser: the ready themes (spec 12.1, decision 8
// of 22) and "start from a theme". The real-browser half, with the add-to-cart
// click and the checkout form, is in starters.browser.test.ts.
//
// Here: the list; each ready theme passes the gate's nine non-browser checks;
// choices reach the theme only through the fixed allow-list; a store with a
// theme is refused; a gate failure publishes nothing; the whole thing against
// the real tables.
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createStarters } from '../../src/modules/themes/application/starters.ts';
import { createThemeVersions, type ThemeVersions } from '../../src/modules/themes/application/save-version.ts';
import { createWorkingDraft } from '../../src/modules/themes/application/working-draft.ts';
import type { GateInput } from '../../src/modules/themes/application/gate/types.ts';
import type { GateResult } from '../../src/modules/themes/domain/gate-types.ts';
import { checkChoices, settingsFor } from '../../src/modules/themes/domain/starter-choices.ts';
import { STARTER_THEMES } from '../../src/modules/themes/domain/starter-catalog.ts';
import { STARTER_FONTS, type ApplyStarterInput, type StarterChoices, type Starters } from '../../src/modules/themes/domain/starters.ts';
import { createGateDeps, runGate } from '../../src/modules/themes/infra/gate/index.ts';
import { createFolderCatalog, THEMES_DIR } from '../../src/modules/themes/infra/starters/folder-catalog.ts';
import { createRenderPool, type RenderPool } from '../../src/modules/themes/infra/render/index.ts';
import { createPostgresThemeVersions } from '../../src/modules/themes/infra/data/postgres-theme-versions.ts';
import { createPostgresPublishStore } from '../../src/modules/themes/infra/postgres-publish-store.ts';
import { codesOf, failedWithoutBrowser, noBrowser, outcomeOf } from './fixtures/gate/helpers.ts';
import { GATE_FAILED, GATE_PASSED, seedStore, statusOf, type SeededStore } from './db-seed.ts';
import { currentSettings, selectOptions } from './starters-kit.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';

const IDS = ['base', 'restaurant', 'boutique'] as const;
const catalog = createFolderCatalog({ dir: THEMES_DIR });
const ACTOR = { kind: 'account', id: 'acc-1' } as const;
const CHOICES: StarterChoices = {
  storeName: { ar: 'مطعم الندى', en: 'Al Nada' },
  palette: { primary: '#1f6f4a', secondary: '#c2410c' },
  fonts: { ar: 'Cairo', en: 'Montserrat' },
  defaultLanguage: 'ar',
  whatsapp: '+97455512345',
  hours: { ar: 'يوميًا ١٠ ص - ١١ م', en: 'Daily 10am - 11pm' },
};

let td: TestDatabase;
let pool: RenderPool;
let versions: ThemeVersions;
let gateAnswer: GateResult;
let gateSeen: GateInput[];
let starters: Starters;

beforeAll(async () => {
  td = await createTestDatabase();
  pool = createRenderPool({ size: 2 });
  await pool.ready();
  versions = createThemeVersions({
    store: createPostgresThemeVersions(td.db),
    gate: (input) => {
      gateSeen.push(input);
      return Promise.resolve(gateAnswer);
    },
  });
  const drafts = createWorkingDraft({ versions, store: createPostgresPublishStore(td.db), recheck: () => Promise.resolve({ passed: true }) });
  starters = createStarters({ catalog, drafts });
}, 120_000);
afterAll(async () => {
  await pool.close();
  await td.drop();
});

async function fresh(name: string): Promise<SeededStore> {
  gateAnswer = GATE_PASSED;
  gateSeen = [];
  return seedStore(td, name);
}
/** What a form could still send, whatever the types say: JSON comes back untyped. */
const fromForm = (patch: Record<string, unknown>): StarterChoices => z.custom<StarterChoices>().parse(JSON.parse(JSON.stringify({ ...CHOICES, ...patch })));
const input = (storeId: string, starterId: string, choices: StarterChoices = CHOICES): ApplyStarterInput => ({ storeId, starterId, choices, actor: ACTOR });
const settingsOf = currentSettings;
const bad = (patch: Record<string, unknown>): string[] => checkChoices(fromForm(patch));

describe('THM-9: the list of ready themes', () => {
  it('has base, restaurant and boutique, each free, named in both languages, with its own category', () => {
    const list = starters.list();
    expect(list.map((s) => s.id)).toEqual([...IDS]);
    for (const s of list) {
      expect(s.priceUnits).toBe(0);
      expect(s.name.ar).not.toBe('');
      expect(s.name.en).not.toBe('');
      expect(s.description.ar).not.toBe('');
      expect(s.description.en).not.toBe('');
    }
    expect(new Set(list.map((s) => s.category)).size).toBe(3);
    expect(STARTER_THEMES.map((s) => s.id)).toEqual([...IDS]);
  });
});

describe.each(IDS)('THM-9: the %s theme without the browser', (id) => {
  it('passes the nine checks that need no browser, on the sample data', async () => {
    const theme = await catalog.load(id);
    if (theme === undefined) throw new Error(`no theme ${id}`);
    const gateInput: GateInput = theme;
    const result = await runGate(gateInput, createGateDeps({ renderer: pool, browser: noBrowser }));
    expect(failedWithoutBrowser(result)).toEqual([]);
    expect(codesOf(result, 'b7')).toEqual(['infra.browser_unavailable']);
    for (const check of ['b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'b9', 'b10', 'b11'] as const) expect(outcomeOf(result, check)).toBe('pass');
  });

  it('is a full contract theme: every required template and both languages', async () => {
    const files = Object.keys((await catalog.load(id))?.files ?? {});
    for (const t of ['index', 'product', 'collection', 'cart', 'page', 'search', '404']) expect(files).toContain(`templates/${t}.json`);
    expect(files).toEqual(expect.arrayContaining(['locales/ar.json', 'locales/en.json', 'layout/theme.liquid', 'config/settings_schema.json', 'config/settings_data.json']));
  });

  it('reads every platform font and names no other site', async () => {
    const files = (await catalog.load(id))?.files ?? {};
    // A theme offers at least the platform's starter fonts; the base theme offers all ten, for the body and the headings.
    expect(selectOptions(files, 'font_ar')[0]).toBe('system');
    expect(selectOptions(files, 'font_ar')).toEqual(expect.arrayContaining([...STARTER_FONTS.ar]));
    expect(selectOptions(files, 'font_en')[0]).toBe('system');
    expect(selectOptions(files, 'font_en')).toEqual(expect.arrayContaining([...STARTER_FONTS.en]));
    const layout = files['layout/theme.liquid'] ?? '';
    expect(layout).toContain('/_fonts/');
    expect(layout).not.toMatch(/https?:\/\/|fonts\.googleapis|fonts\.gstatic/u);
  });
});

describe('THM-9: the three themes differ', () => {
  it('have their own styles, their own colours and their own home page', async () => {
    const loaded = await Promise.all(IDS.map(async (id) => (await catalog.load(id))?.files ?? {}));
    const css = loaded.map((f) => f['assets/theme.css']);
    const colours = loaded.map((f) => settingsOf(f)['color_primary']);
    const homes = loaded.map((f) => f['templates/index.json']);
    expect(new Set(css).size).toBe(3);
    expect(new Set(colours).size).toBe(3);
    expect(new Set(homes).size).toBe(3);
  });
});

describe('the fixed allow-list from choices to settings', () => {
  it('maps palette, fonts, hours and WhatsApp to named settings and nothing else', () => {
    expect(settingsFor(CHOICES)).toEqual({
      color_primary: '#1f6f4a',
      color_on_primary: '#ffffff',
      color_accent: '#c2410c',
      font_ar: 'Cairo',
      font_en: 'Montserrat',
      hours_ar: 'يوميًا ١٠ ص - ١١ م',
      hours_en: 'Daily 10am - 11pm',
      whatsapp_number: '+97455512345',
    });
  });

  it('picks dark text on a light brand colour so the button stays readable', () => {
    expect(settingsFor({ ...CHOICES, palette: { primary: '#f5e6a8', secondary: '#c2410c' } })['color_on_primary']).toBe('#161616');
  });

  it('refuses what is not on the lists: a bad colour, a font off the list, a bad number, markup in a name, a huge text', () => {
    expect(checkChoices(CHOICES)).toEqual([]);
    expect(bad({ palette: { primary: 'red', secondary: '#ffffff' } })).not.toEqual([]);
    expect(bad({ palette: { primary: '#FFF000', secondary: '#ffffff' } })).not.toEqual([]);
    expect(bad({ fonts: { ar: 'Comic Sans', en: 'Inter' } })).not.toEqual([]);
    expect(bad({ fonts: { ar: 'Inter', en: 'Inter' } })).not.toEqual([]);
    expect(bad({ whatsapp: '0555 123' })).not.toEqual([]);
    expect(bad({ storeName: { ar: '<script>alert(1)</script>' } })).not.toEqual([]);
    expect(bad({ hours: { ar: 'x'.repeat(300) } })).not.toEqual([]);
    expect(bad({ logoMediaId: '../../etc' })).not.toEqual([]);
  });
});

describe('applying a starter to a store', () => {
  it.each(IDS)('copies %s into the store as the first version, writes the choices into the settings only, and publishes it', async (id) => {
    const s = await fresh(`start-${id}`);
    const result = await starters.applyStarter(input(s.id, id));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(await statusOf(td, s.id, result.themeVersionId)).toBe('published');
    expect(await versions.publishedId(s.id)).toBe(result.themeVersionId);

    const shipped = (await catalog.load(id))?.files ?? {};
    const saved = await versions.files(s.id, result.themeVersionId);
    expect(saved).toBeDefined();
    // Only config/settings_data.json differs from the shipped theme: nothing from the form reaches a template.
    const changed = Object.keys({ ...shipped, ...saved }).filter((path) => shipped[path] !== saved?.[path]);
    expect(changed).toEqual(['config/settings_data.json']);
    const current = settingsOf(saved ?? {});
    expect(current).toMatchObject(settingsFor(CHOICES));
    expect(current['sections']).toEqual(settingsOf(shipped)['sections']); // untouched
    expect(gateSeen).toHaveLength(1);
    expect(gateSeen[0]?.storeId).toBe(s.id);
  });

  it('does not copy the logo into the logo setting: the profile holds it (an override stays the merchant’s)', async () => {
    const s = await fresh('start-logo');
    const r = await starters.applyStarter(input(s.id, 'base', { ...CHOICES, logoMediaId: 'med_abc123' }));
    expect(r.ok).toBe(true);
    const saved = r.ok ? await versions.files(s.id, r.themeVersionId) : undefined;
    expect(settingsOf(saved ?? {})['logo']).toBe('');
  });

  it('leaves out what the merchant left out: no hours, no WhatsApp', async () => {
    const s = await fresh('start-min');
    const choices: StarterChoices = { storeName: { ar: 'متجري' }, ...(CHOICES.palette === undefined ? {} : { palette: CHOICES.palette }), fonts: CHOICES.fonts, defaultLanguage: 'en' };
    const r = await starters.applyStarter(input(s.id, 'boutique', choices));
    expect(r.ok).toBe(true);
    const saved = r.ok ? await versions.files(s.id, r.themeVersionId) : undefined;
    const current = settingsOf(saved ?? {});
    // The name is the profile's (shop.name), not a copy that would outlive a rename.
    expect(current['brand_name_ar']).toBe('');
    expect(current['brand_name_en']).toBe('');
    expect(current['whatsapp_number']).toBe('');
  });

  // Spec 11.4.1 changed this: a store that is live used to be refused (`store_has_theme`); now a ready theme on a
  // live store is a working draft, and the live theme changes only when the merchant publishes (EDT-6, working-draft.test.ts).
  it('on a store that is live, makes a working draft and leaves the published theme as it was', async () => {
    const s = await fresh('start-twice');
    const first = await starters.applyStarter(input(s.id, 'base'));
    expect(first).toMatchObject({ ok: true, published: true });
    const second = await starters.applyStarter({ ...input(s.id, 'restaurant'), confirmReplace: true });
    expect(second).toMatchObject({ ok: true, published: false });
    const firstId = first.ok ? first.themeVersionId : '';
    const secondId = second.ok ? second.themeVersionId : '';
    expect(await statusOf(td, s.id, firstId)).toBe('published');
    expect(await statusOf(td, s.id, secondId)).toBe('passed');
  });

  // Spec 11.4.1: «البدء من قالب لمتجر منشور ينشئ مسودة عمل من القالب بعد تحذير صريح». The warning is the caller's to show;
  // the answer to it travels as `confirmReplace`, and without it nothing is checked, saved or replaced.
  it('on a store that is live, asks for the merchant confirmation first and writes nothing without it', async () => {
    const s = await fresh('start-confirm');
    const first = await starters.applyStarter(input(s.id, 'base'));
    const gateRunsBefore = gateSeen.length;
    const versionsBefore = await td.admin.query<{ n: string }>('SELECT count(*)::text AS n FROM theme_versions WHERE store_id = $1', [s.id]);

    expect(await starters.applyStarter(input(s.id, 'restaurant'))).toEqual({ ok: false, reason: 'confirm_required' });
    expect(await starters.applyStarter({ ...input(s.id, 'restaurant'), confirmReplace: false })).toEqual({ ok: false, reason: 'confirm_required' });

    expect(gateSeen).toHaveLength(gateRunsBefore);
    const versionsAfter = await td.admin.query<{ n: string }>('SELECT count(*)::text AS n FROM theme_versions WHERE store_id = $1', [s.id]);
    expect(versionsAfter.rows[0]?.n).toBe(versionsBefore.rows[0]?.n);
    expect(await versions.publishedId(s.id)).toBe(first.ok ? first.themeVersionId : '');
  });

  it('does not ask a store that has nothing live yet: its first theme goes live as before', async () => {
    const s = await fresh('start-first');
    expect(await starters.applyStarter(input(s.id, 'base'))).toMatchObject({ ok: true, published: true });
  });

  it('refuses an unknown starter, including one that tries to leave the themes folder', async () => {
    const s = await fresh('start-unknown');
    for (const id of ['nope', '../base', '_fonts', 'base/../restaurant', '']) {
      expect(await starters.applyStarter(input(s.id, id))).toEqual({ ok: false, reason: 'unknown_starter' });
    }
    expect(gateSeen).toHaveLength(0);
  });

  it('publishes nothing when the gate fails, and the store can start again', async () => {
    const s = await fresh('start-gate');
    gateAnswer = GATE_FAILED;
    expect(await starters.applyStarter(input(s.id, 'base'))).toEqual({ ok: false, reason: 'gate_failed' });
    expect(await versions.publishedId(s.id)).toBeUndefined();
    gateAnswer = GATE_PASSED;
    expect((await starters.applyStarter(input(s.id, 'base'))).ok).toBe(true);
  });

  it('throws on choices off the lists instead of writing them (the caller validates first)', async () => {
    const s = await fresh('start-invalid');
    await expect(starters.applyStarter(input(s.id, 'base', fromForm({ fonts: { ar: 'Comic Sans', en: 'Inter' } })))).rejects.toMatchObject({ kind: 'invalid' });
    expect(gateSeen).toHaveLength(0);
  });
});
