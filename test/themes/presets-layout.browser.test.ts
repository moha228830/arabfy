// DSN-7 draft (spec 11.8): the base theme's default look never scrolls sideways and never shows a broken picture, at 320,
// 390, 768 and 1440 px, in Arabic and English, on the home, product, collection and cart pages. Covers the default look
// only; the presets of section 5 join this file when they exist.
import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCollection, seedProduct } from './db-seed.ts';
import { baseThemeFiles, startHarness, type Harness } from './storefront-kit.ts';

const WIDTHS = [320, 390, 768, 1440] as const;
const MEDIA = ['oud', 'rose', 'amber', 'musk', 'sandal', 'citrus', 'ocean', 'box'];
let h: Harness;
let browser: Browser;
let origin = '';

beforeAll(async () => {
  h = await startHarness({ cart: true, sampleMedia: true });
  await h.app.listen({ port: 0, host: '127.0.0.1' });
  const bound = h.app.server.address();
  const port = typeof bound === 'object' && bound !== null ? bound.port : 0;
  const shop = await h.seedLiveStore('layout-shop', { files: await baseThemeFiles(), nameAr: 'متجر العطور والأزياء الراقية', nameEn: 'Maison of Fine Fragrance and Fashion' });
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
  origin = `http://layout-shop.stores.localhost:${String(port)}`;
  browser = await chromium.launch();
}, 120_000);
afterAll(async () => {
  await browser?.close();
  await h?.close();
});

const PAGES = { home: '/', product: '/products/item-0', collection: '/collections/perfumes', 'all products': '/collections/all', cart: '/cart' } as const;

describe.each(Object.entries(PAGES))('the default look, %s page', (name, path) => {
  it.each(['ar', 'en'] as const)('fits the window at 320, 390, 768 and 1440 with no broken picture (%s)', async (language) => {
    for (const width of WIDTHS) {
      const context = await browser.newContext({ viewport: { width, height: 844 }, locale: language, reducedMotion: 'reduce' });
      const page = await context.newPage();
      await page.goto(`${origin}${path}?lang=${language}`);
      await page.evaluate(() => document.fonts.ready);
      // Lazy pictures load as they come near: walk the page once.
      await page.evaluate(async () => {
        for (let y = 0; y < document.documentElement.scrollHeight; y += 600) {
          window.scrollTo(0, y);
          await new Promise((resolve) => setTimeout(resolve, 40));
        }
        window.scrollTo(0, 0);
      });
      const seen = await page.evaluate(() => ({
        scroll: document.documentElement.scrollWidth,
        window: window.innerWidth,
        broken: [...document.images].filter((image) => image.complete && image.naturalWidth === 0).map((image) => image.getAttribute('src')),
        heading: document.querySelector('h1, h2') !== null,
      }));
      await context.close();
      const where = `${name}/${language}/${String(width)}`;
      expect(seen.scroll, `${where}: scrollWidth`).toBeLessThanOrEqual(seen.window);
      expect(seen.broken, `${where}: broken pictures`).toEqual([]);
      expect(seen.heading, `${where}: has a heading`).toBe(true);
    }
  }, 120_000);
});
