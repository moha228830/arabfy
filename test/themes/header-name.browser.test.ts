// Audit round 4 (item 2): at 390 px the boutique theme broke the English store name letter by letter
// («ELEGANC / E / BOUTIQU / E») beside the cart icon. In a real browser, in every ready theme, in both
// languages and at 320, 390 and 1440 px, a store name (short and very long) breaks between words only,
// is never cut off, and the header makes the page no wider than the window.
import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFolderCatalog, THEMES_DIR } from '../../src/modules/themes/infra/starters/folder-catalog.ts';
import { startHarness, type Harness } from './storefront-kit.ts';

const IDS = ['base', 'restaurant', 'boutique'] as const;
const WIDTHS = [320, 390, 1440] as const;
const NAMES = {
  short: { ar: 'متجر الأناقة', en: 'ELEGANCE BOUTIQUE' },
  long: { ar: 'متجر الأناقة والجمال للأزياء الراقية العالمية', en: 'Elegance Boutique International Fashion House' },
  // One word longer than the line (34 Latin letters; 26 Arabic letters at 320 px): the last resort breaks inside it, the page never scrolls sideways.
  oneWord: { ar: 'متجرالأناقةوالجمالللأزياءالراقية', en: 'Elegantboutiqueinternationalfashionhouse' },
} as const;
const catalog = createFolderCatalog({ dir: THEMES_DIR });
let h: Harness;
let browser: Browser;
let port = 0;

beforeAll(async () => {
  h = await startHarness();
  await h.app.listen({ port: 0, host: '127.0.0.1' });
  const bound = h.app.server.address();
  port = typeof bound === 'object' && bound !== null ? bound.port : 0;
  browser = await chromium.launch();
}, 120_000);
afterAll(async () => {
  await browser?.close();
  await h?.close();
});

describe.each(IDS)('the %s theme header', (id) => {
  it.each(['ar', 'en'] as const)('keeps every word of the store name whole at 320, 390 and 1440 (%s)', async (language) => {
    const theme = await catalog.load(id);
    if (theme === undefined) throw new Error(`no theme ${id}`);
    for (const [size, names] of Object.entries(NAMES)) {
      const shop = await h.seedLiveStore(`hn-${id}-${language}-${size.toLowerCase()}`, { files: theme.files, nameAr: names.ar, nameEn: names.en });
      for (const width of WIDTHS) {
        const context = await browser.newContext({ viewport: { width, height: 844 }, locale: language });
        const page = await context.newPage();
        await page.goto(`http://${shop.subdomain}.stores.localhost:${String(port)}/?lang=${language}`);
        await page.evaluate(() => document.fonts.ready);
        const seen = await page.evaluate(() => {
          const name = document.querySelector('.header__name');
          if (name === null) return undefined;
          // Each word on its own: a word that sits on two lines has two boxes.
          const split: string[] = [];
          const walker = document.createTreeWalker(name, NodeFilter.SHOW_TEXT);
          for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
            const text = node.textContent ?? '';
            for (const match of text.matchAll(/\S+/gu)) {
              const range = document.createRange();
              range.setStart(node, match.index);
              range.setEnd(node, match.index + match[0].length);
              const lines = new Set([...range.getClientRects()].map((r) => Math.round(r.top)));
              if (lines.size > 1) split.push(match[0]);
            }
          }
          const box = name.getBoundingClientRect();
          const cart = document.querySelector('.header__cart')?.getBoundingClientRect();
          const overlaps = cart !== undefined && cart.left < box.right && box.left < cart.right && cart.top < box.bottom && box.top < cart.bottom;
          return { overlaps, split, left: box.left, right: box.right, text: name.textContent ?? '', scroll: document.documentElement.scrollWidth, window: window.innerWidth };
        });
        await context.close();
        const where = `${id}/${language}/${size}/${String(width)}`;
        expect(seen, `${where}: the header shows the name as text`).toBeDefined();
        // A word that is itself wider than the line may be broken as a last resort; every other word stays whole.
        if (size !== 'oneWord') expect(seen?.split, `${where}: words broken across lines in «${seen?.text ?? ''}»`).toEqual([]);
        expect(seen?.scroll, `${where}: the page is wider than the window`).toBeLessThanOrEqual(seen?.window ?? 0);
        expect(seen?.overlaps, `${where}: the name runs under the cart icon`).toBe(false);
        expect(seen?.left, `${where}: the name starts left of the window`).toBeGreaterThanOrEqual(0);
        expect(seen?.right, `${where}: the name runs past the window`).toBeLessThanOrEqual(seen?.window ?? 0);
      }
    }
  }, 120_000);
});
