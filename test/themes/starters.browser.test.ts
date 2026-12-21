// THM-9, the half that needs a real browser: every ready theme passes the whole
// gate, all eleven checks. b7 loads the pages at 390 and 1440, presses the real
// add-to-cart button of a product page (the request must reach /cart/add), finds
// the cart link and the checkout form, and loads the platform fonts from the
// store's own address; b8 runs axe. Then the same for a store that started from
// the theme with a merchant's own colours and fonts.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GATE_CHECKS, type GateResult } from '../../src/modules/themes/domain/gate-types.ts';
import type { ApplyStarterInput } from '../../src/modules/themes/domain/starters.ts';
import { createStarters } from '../../src/modules/themes/application/starters.ts';
import type { GateInput } from '../../src/modules/themes/application/gate/types.ts';
import { createGateDeps, createPlaywrightChecks, runGate } from '../../src/modules/themes/infra/gate/index.ts';
import { createFolderCatalog, THEMES_DIR } from '../../src/modules/themes/infra/starters/folder-catalog.ts';
import { browserTestRenderer, failed } from './fixtures/gate/helpers.ts';
import { currentSettings } from './starters-kit.ts';

const IDS = ['base', 'restaurant', 'boutique'] as const;
const catalog = createFolderCatalog({ dir: THEMES_DIR });
let pool: ReturnType<typeof browserTestRenderer>;
const results = new Map<string, GateResult>();
const seen: GateInput[] = [];

const choices: ApplyStarterInput['choices'] = {
  storeName: { ar: 'متجر الورد', en: 'Rose Shop' },
  palette: { primary: '#1f3a6f', secondary: '#9a3412' },
  fonts: { ar: 'IBM Plex Sans Arabic', en: 'Poppins' },
  defaultLanguage: 'ar',
  whatsapp: '+97455512345',
  hours: { ar: 'كل يوم ٩ ص - ١٠ م', en: 'Every day 9am - 10pm' },
};

beforeAll(async () => {
  pool = browserTestRenderer();
  const deps = createGateDeps({ renderer: pool, browser: createPlaywrightChecks() });
  for (const id of IDS) {
    const theme = await catalog.load(id);
    if (theme === undefined) throw new Error(`no theme ${id}`);
    results.set(id, await runGate(theme, deps));
  }
  // A start with the merchant's choices: the version the store would save, gated for real.
  for (const id of IDS) {
    const starters = createStarters({
      catalog,
      drafts: {
        head: () => Promise.resolve(undefined),
        saveOnto: async (_store, _base, theme) => {
          const input: GateInput = { ...theme, storeId: undefined };
          seen.push(input);
          const result = await runGate(input, deps);
          results.set(`start:${id}`, result);
          return { ok: true as const, versionId: `v-${id}`, status: result.passed ? ('passed' as const) : ('failed' as const), problems: [], result };
        },
        publish: (_store, versionId) => Promise.resolve({ ok: true as const, versionId, supersededId: undefined }),
      },
    });
    const applied = await starters.applyStarter({ storeId: 'store-x', starterId: id, choices, actor: { kind: 'account', id: 'a' } });
    if (!applied.ok) results.set(`refused:${id}`, { passed: false, contractVersion: 1, checks: [], ms: 0 });
  }
}, 600_000);
afterAll(async () => {
  await pool.close();
});

describe.each(IDS)('THM-9: the %s theme in a real browser', (id) => {
  it('passes all eleven checks, with b7 and b8 really run', () => {
    const result = results.get(id);
    expect(result?.checks.map((c) => c.id)).toEqual([...GATE_CHECKS]);
    expect(result ? failed(result) : ['missing']).toEqual([]);
    expect(result?.passed).toBe(true);
    for (const check of ['b7', 'b8'] as const) expect(result?.checks.find((c) => c.id === check)?.outcome).toBe('pass');
  });

  it('starts from the theme with a merchant\'s colours, fonts, name and hours and still passes the full gate', () => {
    const started = results.get(`start:${id}`);
    expect(started ? failed(started) : ['missing']).toEqual([]);
    expect(started?.passed).toBe(true);
    expect(results.has(`refused:${id}`)).toBe(false);
    const input = seen.find((_, i) => IDS[i] === id);
    const current = currentSettings(input?.files ?? {});
    expect(current['font_ar']).toBe('IBM Plex Sans Arabic');
    expect(current['color_primary']).toBe('#1f3a6f');
  });
});
