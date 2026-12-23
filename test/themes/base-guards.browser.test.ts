// DSN-13 (spec 11.8): every guard written for a defect of the old themes runs again on the new base theme under every
// preset. Each `describe` names the defect it guards. Guards that are not about a theme's look or markup (the gate's
// own rejects, the engine-written head, the panel's mobile bar) do not apply and are listed in the report, not here.
//   R7-3 / THM-25  a badge or button reads at 4.5:1          (was badge-contrast.browser.test.ts)
//   R4-2           a store name breaks between words only    (was header-name.browser.test.ts)
//   audit 6        the header search hint shows whole        (was header-search.browser.test.ts)
//   R4-7           no quantity field on a sold-out product   (was sold-out-product.test.ts)
//   8b15a2a        a hidden section draws nothing            (was disabled-sections.test.ts)
//   EDT-15         a text setting is per language, and the language check never judges it (bilingual-settings, gate-bilingual-settings)
//   THM-5          a product's own text is escaped           (was escape.test.ts)
//   THM-20         the home page stays inside the 40-load budget
// Run in the `browser` service.
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { BrowserChecks, BrowserRun } from '../../src/modules/themes/application/gate/types.ts';
import { GATE_ORIGIN } from '../../src/modules/themes/infra/gate/csp.ts';
import { serveGate } from '../../src/modules/themes/infra/gate/browser-serve.ts';
import { createGateDeps, runGate } from '../../src/modules/themes/infra/gate/index.ts';
import { createRenderPool } from '../../src/modules/themes/infra/render/index.ts';
import { renderRequest } from '../support/fake-storefront.ts';
import { browserTestRenderer, edit, failedWithoutBrowser, noBrowser, outcomeOf } from './fixtures/gate/helpers.ts';
import { seedProduct } from './db-seed.ts';
import { PRESET_IDS, presetThemes, type PresetTheme } from './presets-kit.ts';
import { startHarness, storeHost, type Harness } from './storefront-kit.ts';

let h: Harness;
let browser: Browser;
let pool: ReturnType<typeof browserTestRenderer>;
let themes: readonly PresetTheme[] = [];
let axeSource = '';
let port = 0;
const MIN = 4.5;
const NAMES = {
  short: { ar: 'متجر الأناقة', en: 'ELEGANCE BOUTIQUE' },
  long: { ar: 'متجر الأناقة والجمال للأزياء الراقية العالمية', en: 'Elegance Boutique International Fashion House' },
} as const;

const Words = z.object({ ar: z.string(), en: z.string() });
const IndexFile = z.object({ sections: z.record(z.string(), z.looseObject({ type: z.string(), settings: z.record(z.string(), z.unknown()) })), order: z.array(z.string()) });
/** The words as a heading: the same words may stand in a footer link, which is not the section. */
const asHeading = (text: string): RegExp => new RegExp(`<h[1-3][^>]*>\\s*${text}\\s*<`, 'u');

const themeOf = (id: string): PresetTheme => {
  const found = themes.find((t) => t.preset.id === id);
  if (found === undefined) throw new Error(`no preset ${id}`);
  return found;
};

beforeAll(async () => {
  themes = await presetThemes();
  pool = browserTestRenderer();
  h = await startHarness();
  await h.app.listen({ port: 0, host: '127.0.0.1' });
  const bound = h.app.server.address();
  port = typeof bound === 'object' && bound !== null ? bound.port : 0;
  browser = await chromium.launch();
  axeSource = await readFile(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
}, 180_000);
afterAll(async () => {
  await browser?.close();
  await h?.close();
  await pool?.close();
});

const Nodes = z.array(z.object({ html: z.string(), ratio: z.number().nullable() }));

/** Every badge and button of the gate's sample pages (a sold-out product, a sale, the cart, the home) under the floor. */
async function weakControls(id: string, width: number): Promise<string[]> {
  let captured: BrowserRun | undefined;
  const spy: BrowserChecks = { run: (run) => { captured = run; return Promise.resolve({ available: true, findings: [], pagesChecked: run.pages.length }); } };
  await runGate(themeOf(id).input, createGateDeps({ renderer: pool, browser: spy }));
  if (captured === undefined) throw new Error('the gate never reached the browser');
  const run = captured;
  const weak: string[] = [];
  // Reduced motion: the cards fade in on scroll, and axe must judge the settled colours, not a frame of the fade.
  const context = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
  try {
    for (const spec of run.pages) {
      const page = await context.newPage();
      await serveGate(context, { run, mediaDir: new URL('../../themes/sample-media/', import.meta.url).pathname, path: spec.path, html: spec.html });
      await page.goto(`${GATE_ORIGIN}${spec.path}`, { waitUntil: 'load' });
      await page.evaluate(axeSource);
      const raw = await page.evaluate(
        "axe.run(document, { runOnly: ['color-contrast'], resultTypes: ['violations'] }).then((r) => JSON.stringify(r.violations.flatMap((v) => v.nodes.map((n) => ({ html: n.html, ratio: n.any[0] && n.any[0].data ? n.any[0].data.contrastRatio : null })))))",
      );
      for (const node of Nodes.parse(JSON.parse(z.string().parse(raw)))) {
        if (/class="[^"]*\b(badge|button)\b/u.test(node.html)) weak.push(`${spec.id}@${String(width)}: ${node.html.slice(0, 100)} (${String(node.ratio)})`);
      }
      await page.close();
    }
  } finally {
    await context.close();
  }
  return weak;
}

describe.each(PRESET_IDS)('R7-3 / THM-25: the %s preset’s badges and buttons', (id) => {
  it(`read at ${String(MIN)} to 1 or better at 390 and 1440`, async () => {
    expect([...(await weakControls(id, 390)), ...(await weakControls(id, 1440))]).toEqual([]);
  }, 240_000);
});

describe.each(PRESET_IDS)('R4-2 and audit 6: the %s preset’s header', (id) => {
  it.each(['ar', 'en'] as const)('keeps every word of a store name whole, clear of the cart, and shows the whole search hint (%s)', async (language) => {
    for (const [size, names] of Object.entries(NAMES)) {
      const shop = await h.seedLiveStore(`gd-${id}-${language}-${size}`, { files: themeOf(id).input.files, nameAr: names.ar, nameEn: names.en });
      for (const width of [320, 390, 1440]) {
        const context = await browser.newContext({ viewport: { width, height: 844 }, locale: language });
        const page = await context.newPage();
        await page.goto(`http://${shop.subdomain}.stores.localhost:${String(port)}/?lang=${language}`);
        await page.evaluate(() => document.fonts.ready);
        const seen = await page.evaluate(() => {
          const name = document.querySelector('.header__name');
          if (name === null) return undefined;
          const split: string[] = [];
          const walker = document.createTreeWalker(name, NodeFilter.SHOW_TEXT);
          for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
            for (const match of (node.textContent ?? '').matchAll(/\S+/gu)) {
              const range = document.createRange();
              range.setStart(node, match.index);
              range.setEnd(node, match.index + match[0].length);
              if (new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size > 1) split.push(match[0]);
            }
          }
          const box = name.getBoundingClientRect();
          const cart = document.querySelector('.header__cart')?.getBoundingClientRect();
          const overlaps = cart !== undefined && cart.left < box.right && box.left < cart.right && cart.top < box.bottom && box.top < cart.bottom;
          const input = document.querySelector<HTMLInputElement>('.header__search input');
          let hint = 0;
          let room = 0;
          if (input !== null) {
            const style = getComputedStyle(input);
            const probe = document.createElement('span');
            probe.style.cssText = `position:absolute;visibility:hidden;white-space:nowrap;font:${style.font};letter-spacing:${style.letterSpacing}`;
            probe.textContent = input.placeholder;
            document.body.append(probe);
            hint = probe.getBoundingClientRect().width;
            probe.remove();
            room = input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
          }
          return { overlaps, split, left: box.left, right: box.right, scroll: document.documentElement.scrollWidth, window: window.innerWidth, hint, room, searchVisible: input !== null && input.getBoundingClientRect().width > 0 };
        });
        await context.close();
        const where = `${id}/${language}/${size}/${String(width)}`;
        expect(seen, `${where}: the header shows the name as text`).toBeDefined();
        expect(seen?.split, `${where}: words broken across lines`).toEqual([]);
        expect(seen?.scroll, `${where}: the page is wider than the window`).toBeLessThanOrEqual(seen?.window ?? 0);
        expect(seen?.overlaps, `${where}: the name runs under the cart icon`).toBe(false);
        expect(seen?.left, `${where}: the name starts left of the window`).toBeGreaterThanOrEqual(0);
        expect(seen?.right, `${where}: the name runs past the window`).toBeLessThanOrEqual(seen?.window ?? 0);
        if (seen?.searchVisible === true) expect(seen.room, `${where}: the search hint needs ${String(seen.hint)}px`).toBeGreaterThanOrEqual(seen.hint);
      }
    }
  }, 240_000);
});

describe.each(PRESET_IDS)('R4-7, THM-5 and 8b15a2a: the %s preset’s pages', (id) => {
  it('has no quantity field on a sold-out product and escapes a product’s own text', async () => {
    const shop = await h.seedLiveStore(`gp-${id}`, { files: themeOf(id).input.files });
    await seedProduct(h.td, shop.id, { handle: 'gone', titleEn: 'Gone <script>alert(1)</script>', titleAr: 'نفد', variants: [{ price: 1000, available: 0 }] });
    await seedProduct(h.td, shop.id, { handle: 'here', titleEn: 'Here', titleAr: 'موجود', variants: [{ price: 1000, available: 5 }] });
    for (const lang of ['ar', 'en']) {
      const gone = await h.get(storeHost(shop.subdomain), `/products/gone?lang=${lang}`);
      expect(gone.statusCode).toBe(200);
      expect(gone.body, `${id}/${lang}: the quantity field of a sold-out product`).not.toContain('name="quantity"');
      expect(gone.body, `${id}/${lang}: markup of a title`).not.toContain('<script>alert(1)</script>');
      expect((await h.get(storeHost(shop.subdomain), `/products/here?lang=${lang}`)).body, `${id}/${lang}: can be bought`).toContain('name="quantity"');
    }
  });

  it('draws nothing for a section the merchant hid, and its words per language when set per language (EDT-15)', async () => {
    const files = themeOf(id).input.files;
    const index = IndexFile.parse(JSON.parse(files['templates/index.json'] ?? '{}'));
    const target = index.order.find((key) => ['image-with-text', 'value-props'].includes(index.sections[key]?.type ?? '') && Words.safeParse(index.sections[key]?.settings['heading']).success);
    const heading = Words.parse(target === undefined ? undefined : index.sections[target]?.settings['heading']);
    if (target === undefined) throw new Error(`${id}: no section with a heading to hide`);
    const shown = await h.seedLiveStore(`gh1-${id}`, { files });
    const hiddenIndex = { ...index, sections: { ...index.sections, [target]: { ...index.sections[target], disabled: true } } };
    const hidden = await h.seedLiveStore(`gh2-${id}`, { files: { ...files, 'templates/index.json': JSON.stringify(hiddenIndex) } });
    for (const [lang, word] of [['ar', heading.ar], ['en', heading.en]] as const) {
      const shownBody = (await h.get(storeHost(shown.subdomain), `/?lang=${lang}`)).body;
      expect(shownBody, `${id}/${lang}: the section’s heading when shown`).toMatch(asHeading(word));
      expect((await h.get(storeHost(hidden.subdomain), `/?lang=${lang}`)).body, `${id}/${lang}: the hidden section’s heading`).not.toMatch(asHeading(word));
      expect(shownBody, `${id}/${lang}: the other language’s words`).not.toMatch(asHeading(lang === 'ar' ? heading.en : heading.ar));
    }
  });

  it('is judged by the language check on its own words only, never on what a merchant typed in a setting (EDT-15)', async () => {
    const input = themeOf(id).input;
    const index = IndexFile.parse(JSON.parse(input.files['templates/index.json'] ?? '{}'));
    const hero = index.sections['hero'];
    if (hero === undefined) throw new Error(`${id}: no hero`);
    const typed = { ...index, sections: { ...index.sections, hero: { ...hero, settings: { ...hero.settings, heading: 'عنوان بالعربية فقط', text: 'Only English words here' } } } };
    const result = await runGate(edit(input, { set: { 'templates/index.json': JSON.stringify(typed) } }), createGateDeps({ renderer: pool, browser: noBrowser }));
    expect(failedWithoutBrowser(result)).toEqual([]);
    expect(outcomeOf(result, 'b10')).toBe('pass');
  }, 120_000);

  it('loads the home page of a store inside the 40-load budget, in both languages (THM-20)', async () => {
    const own = createRenderPool({ size: 1 });
    await own.ready();
    try {
      for (const locale of ['ar', 'en'] as const) {
        const result = await own.render(renderRequest(themeOf(id).input.files, { themeVersionId: `tv_${id}`, template: 'index', path: '/', query: {}, locale, data: { kind: 'sample' } }));
        if (!result.ok) throw new Error(`${id}/${locale}: ${JSON.stringify(result.failure)}`);
        expect(result.queries, `${id}/${locale}: loads`).toBeLessThanOrEqual(40);
      }
    } finally {
      await own.close();
    }
  });
});
