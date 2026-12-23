// DSN-4 (spec 11.8): the base theme's default look and each of the six presets never scroll sideways, never put anything
// off the screen, never show a broken picture and never shift after the load, at 320, 390, 768 and 1440 px, in Arabic and
// English, on the home, product, collection and cart pages.
import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCollection, seedProduct } from './db-seed.ts';
import { presetThemes } from './presets-kit.ts';
import { Layout, READ_LAYOUT, RESET_SHIFT, SHIFT_OBSERVER } from './presets-page-scripts.ts';
import { baseThemeFiles, startHarness, type Harness } from './storefront-kit.ts';

const WIDTHS = [320, 390, 768, 1440] as const;
const MEDIA = ['oud', 'rose', 'amber', 'musk', 'sandal', 'citrus', 'ocean', 'box'];
let h: Harness;
let browser: Browser;
let origin = '';
const LOOKS: string[] = ['default'];
const SHIFT_LIMIT = 0.02;

beforeAll(async () => {
  h = await startHarness({ cart: true, sampleMedia: true });
  await h.app.listen({ port: 0, host: '127.0.0.1' });
  const bound = h.app.server.address();
  const port = typeof bound === 'object' && bound !== null ? bound.port : 0;
  const names = { nameAr: 'متجر العطور والأزياء الراقية', nameEn: 'Maison of Fine Fragrance and Fashion' };
  const looks: [string, Awaited<ReturnType<typeof baseThemeFiles>>][] = [['default', await baseThemeFiles()]];
  for (const { preset, input } of await presetThemes()) looks.push([preset.id, input.files]);
  for (const [look, files] of looks) {
    if (look !== 'default') LOOKS.push(look);
    await seedLook(look, files, names);
  }
  origin = `stores.localhost:${String(port)}`;
  browser = await chromium.launch();
}, 300_000);
afterAll(async () => {
  await browser?.close();
  await h?.close();
});

async function seedLook(look: string, files: Awaited<ReturnType<typeof baseThemeFiles>>, names: { nameAr: string; nameEn: string }): Promise<void> {
  const shop = await h.seedLiveStore(`layout-${look}`, { files, ...names });
  const productIds: string[] = [];
  for (const [index, media] of MEDIA.entries()) {
    const seeded = await seedProduct(h.td, shop.id, {
      handle: `item-${String(index)}`,
      titleEn: `Signature ${media} eau de parfum collection`,
      titleAr: `مجموعة ${media} الفاخرة من ماء العطر`,
      descriptionAr: 'وصف المنتج.',
      variants: [{ titleAr: 'افتراضي', titleEn: 'Default', price: 1200 + index * 100, ...(index % 3 === 0 ? { compareAt: 1800 } : {}), available: index === 5 ? 0 : 4 }],
      images: [{ src: `/sample-media/${media}.png` }, { src: `/sample-media/${MEDIA[(index + 1) % MEDIA.length] ?? media}.png` }],
    });
    productIds.push(seeded.id);
  }
  await seedCollection(h.td, shop.id, { handle: 'perfumes', titleAr: 'العطور', titleEn: 'Perfumes', image: '/sample-media/rose.png', productIds: productIds.slice(0, 5) });
  await seedCollection(h.td, shop.id, { handle: 'gifts', titleAr: 'الهدايا', titleEn: 'Gifts', image: '/sample-media/gift.png', productIds: productIds.slice(3) });
}

const PAGES = { home: '/', product: '/products/item-0', collection: '/collections/perfumes', 'all products': '/collections/all', cart: '/cart' } as const;

describe.each(Object.entries(PAGES))('layout, %s page', (name, path) => {
  it.each(['ar', 'en'] as const)('fits the window in every look at 320, 390, 768 and 1440: no sideways scroll, nothing off the screen, no broken picture, no shift (%s)', async (language) => {
    for (const look of LOOKS) {
      for (const width of WIDTHS) {
        const context = await browser.newContext({ viewport: { width, height: 844 }, locale: language, reducedMotion: 'reduce' });
        const page = await context.newPage();
        await page.addInitScript(SHIFT_OBSERVER);
        await page.goto(`http://layout-${look}.${origin}${path}?lang=${language}`);
        await page.evaluate(() => document.fonts.ready);
        // «After load»: the platform's fonts swap in once (font-display: swap), a shift of up to 0.04 on the first paint that
        // the default look has as well, and the hero's top padding follows the header height that theme.js publishes a moment after the first paint (reported). From here on, once the fonts and pictures are in, nothing may move.
        await page.evaluate(() => new Promise<void>((resolve) => (document.readyState === 'complete' ? resolve() : window.addEventListener('load', () => resolve()))));
        await page.waitForTimeout(600);
        await page.evaluate(RESET_SHIFT);
        // Lazy pictures load as they come near: walk the page once.
        await page.evaluate(async () => {
          for (let y = 0; y < document.documentElement.scrollHeight; y += 600) {
            window.scrollTo(0, y);
            await new Promise((resolve) => setTimeout(resolve, 40));
          }
          window.scrollTo(0, 0);
          await new Promise((resolve) => setTimeout(resolve, 300));
        });
        const seen = Layout.parse(await page.evaluate(READ_LAYOUT));
        await context.close();
        const where = `${look}/${name}/${language}/${String(width)}`;
        expect(seen.scroll, `${where}: scrollWidth`).toBeLessThanOrEqual(seen.window);
        expect(seen.off, `${where}: off the screen`).toEqual([]);
        expect(seen.broken, `${where}: broken pictures`).toEqual([]);
        expect(seen.heading, `${where}: has a heading`).toBe(true);
        expect(seen.shift, `${where}: layout shift (moved: ${seen.who.join(', ')})`).toBeLessThanOrEqual(SHIFT_LIMIT);
      }
    }
  }, 600_000);
});

describe('the header height', () => {
  // The hero and the sticky columns stand on `--header-h`. CSS says the header's real height for every look, so the page
  // does not jump when theme.js measures it a moment after the first paint: read here with scripts off.
  it('states the header height in CSS for every look, before any script runs', async () => {
    for (const look of LOOKS) {
      for (const width of [390, 768, 1440]) {
        const context = await browser.newContext({ viewport: { width, height: 844 }, javaScriptEnabled: false });
        const page = await context.newPage();
        await page.goto(`http://layout-${look}.${origin}/?lang=ar`);
        const probe = await page.locator('[data-header]').evaluate((header) => {
          const box = document.createElement('div');
          box.style.blockSize = 'var(--header-h)';
          document.body.append(box);
          return [header.getBoundingClientRect().height, box.getBoundingClientRect().height];
        });
        await context.close();
        expect(Math.abs((probe[0] ?? 0) - (probe[1] ?? -99)), `${look}/${String(width)}: header ${String(probe[0])}, --header-h ${String(probe[1])}`).toBeLessThanOrEqual(1);
      }
    }
  }, 300_000);
});
