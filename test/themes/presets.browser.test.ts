// DSN-3 (spec 11.8): each of the six presets of the base theme passes the WHOLE theme gate, all eleven checks with b7
// (the real add-to-cart, the cart link, the checkout form, the fonts) and b8 (axe) really run, on the sample data, in
// both languages (the gate draws every page in both; b10 judges the words). And each draws an empty store: no
// section is drawn empty, no page fails, in Arabic and in English. Run in the `browser` service.
import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GATE_CHECKS, type GateResult } from '../../src/modules/themes/domain/gate-types.ts';
import { createGateDeps, createPlaywrightChecks, runGate } from '../../src/modules/themes/infra/gate/index.ts';
import { browserTestRenderer, failed } from './fixtures/gate/helpers.ts';
import { PRESET_IDS, presetThemes } from './presets-kit.ts';
import { startHarness, type Harness } from './storefront-kit.ts';

let pool: ReturnType<typeof browserTestRenderer>;
let h: Harness;
let browser: Browser;
let origin = '';
const results = new Map<string, GateResult>();
const PAGES = ['/', '/collections/all', '/cart', '/search', '/pages/about', '/nothing-here'] as const;

beforeAll(async () => {
  pool = browserTestRenderer();
  const deps = createGateDeps({ renderer: pool, browser: createPlaywrightChecks() });
  for (const { preset, input } of await presetThemes()) results.set(preset.id, await runGate(input, deps));
  h = await startHarness();
  await h.app.listen({ port: 0, host: '127.0.0.1' });
  const bound = h.app.server.address();
  origin = `stores.localhost:${String(typeof bound === 'object' && bound !== null ? bound.port : 0)}`;
  for (const { preset, input } of await presetThemes()) await h.seedLiveStore(`empty-${preset.id}`, { files: input.files, nameAr: 'متجر جديد', nameEn: 'New shop' });
  browser = await chromium.launch();
}, 900_000);
afterAll(async () => {
  await browser?.close();
  await h?.close();
  await pool?.close();
});

describe.each(PRESET_IDS)('DSN-3: the %s preset', (id) => {
  it('passes all eleven checks of the gate on the sample data, with b7 and b8 really run', () => {
    const result = results.get(id);
    expect(result?.checks.map((c) => c.id)).toEqual([...GATE_CHECKS]);
    expect(result ? failed(result) : ['missing']).toEqual([]);
    expect(result?.passed).toBe(true);
    for (const check of ['b7', 'b8', 'b10'] as const) expect(result?.checks.find((c) => c.id === check)?.outcome).toBe('pass');
  });

  it.each(['ar', 'en'] as const)('draws an empty store with no failing page and no section drawn empty (%s)', async (language) => {
    for (const path of PAGES) {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: language, reducedMotion: 'reduce' });
      const page = await context.newPage();
      const response = await page.goto(`http://empty-${id}.${origin}${path}?lang=${language}`);
      await page.evaluate(() => document.fonts.ready);
      const seen = await page.evaluate(() => ({
        lang: document.documentElement.lang,
        dir: document.documentElement.dir,
        empty: [...document.querySelectorAll<HTMLElement>('main section')]
          .filter((s) => s.offsetHeight > 0 && (s.textContent ?? '').trim() === '' && s.querySelector('img, svg, form, input, video') === null)
          .map((s) => s.className),
      }));
      await context.close();
      const where = `${id}/${language}${path}`;
      expect(response?.status() === 404 ? path : 'ok', `${where}: status`).toBe(path === '/nothing-here' || path === '/pages/about' ? path : 'ok');
      expect(seen.lang, `${where}: lang`).toBe(language);
      expect(seen.dir, `${where}: dir`).toBe(language === 'ar' ? 'rtl' : 'ltr');
      expect(seen.empty, `${where}: sections drawn empty`).toEqual([]);
    }
  }, 120_000);
});
