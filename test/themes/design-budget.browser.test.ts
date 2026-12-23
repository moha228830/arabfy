// DSN-5 (spec 11.8, docs/spec/design-system.md section 6): the base theme stays small and readable. The stylesheet is at most 60 KB
// and the script 25 KB with no library in either; the library's own stylesheet is at most 30 KB. And on the home page (holding every
// section of the library, filled), the product, the collection and the cart page, in the default look and in the atelier look, in
// both languages, no text fails axe's `color-contrast`. Run in the `browser` service.
import { readFile, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { seedCollection, seedProduct } from './db-seed.ts';
import { libraryHome } from './library-home.ts';
import { baseThemeFiles, startHarness, type Harness } from './storefront-kit.ts';

const ASSETS = fileURLToPath(new URL('../../themes/base/assets/', import.meta.url));
const MEDIA = ['oud', 'rose', 'amber', 'musk', 'sandal', 'citrus'];
const ATELIER = fileURLToPath(new URL('../../themes/base/presets/atelier.json', import.meta.url));
const LOOKS = ['default', 'atelier'] as const;

/** The base theme's settings with the atelier preset's own laid over them, as applying the preset writes them. */
async function atelierSettings(baseSettings: string): Promise<string> {
  const shape = z.object({ current: z.record(z.string(), z.unknown()) });
  const preset = z.object({ settings: z.record(z.string(), z.unknown()) }).parse(JSON.parse(await readFile(ATELIER, 'utf8')));
  return JSON.stringify({ current: { ...shape.parse(JSON.parse(baseSettings)).current, ...preset.settings } });
}
const PAGES = { home: '/', product: '/products/item-0', collection: '/collections/perfumes', cart: '/cart' } as const;

let h: Harness;
let browser: Browser;
let axeSource = '';
const origins: Record<string, string> = {};

beforeAll(async () => {
  h = await startHarness({ cart: true, sampleMedia: true });
  await h.app.listen({ port: 0, host: '127.0.0.1' });
  const bound = h.app.server.address();
  const port = typeof bound === 'object' && bound !== null ? bound.port : 0;
  const base = await baseThemeFiles();
  const handles = MEDIA.map((_, index) => `item-${String(index)}`);
  for (const look of LOOKS) {
    const files: Record<string, string> = { ...base, 'templates/index.json': libraryHome(handles) };
    if (look === 'atelier') files['config/settings_data.json'] = await atelierSettings(base['config/settings_data.json'] ?? '{}');
    const subdomain = `budget-${look}`;
    const shop = await h.seedLiveStore(subdomain, { files, nameAr: 'متجر الأزياء الراقية', nameEn: 'Fine Fashion House' });
    const ids: string[] = [];
    for (const [index, media] of MEDIA.entries()) {
      const seeded = await seedProduct(h.td, shop.id, {
        handle: `item-${String(index)}`,
        titleEn: `Signature ${media} collection`,
        titleAr: `مجموعة ${media} المميزة`,
        descriptionAr: 'وصف المنتج.',
        variants: [{ titleAr: 'افتراضي', titleEn: 'Default', price: 1200 + index * 100, ...(index % 3 === 0 ? { compareAt: 1800 } : {}), available: index === 5 ? 0 : 4 }],
        images: [{ src: `/sample-media/${media}.png` }, { src: `/sample-media/${MEDIA[(index + 1) % MEDIA.length] ?? media}.png` }],
      });
      ids.push(seeded.id);
    }
    await seedCollection(h.td, shop.id, { handle: 'perfumes', titleAr: 'العطور', titleEn: 'Perfumes', image: '/sample-media/rose.png', productIds: ids });
    origins[look] = `http://${subdomain}.stores.localhost:${String(port)}`;
  }
  browser = await chromium.launch();
  axeSource = await readFile(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
}, 180_000);
afterAll(async () => {
  await browser?.close();
  await h?.close();
});

describe('the size budget', () => {
  it('keeps the stylesheet within 60 KB, the library stylesheet within 30 KB and the script within 25 KB', async () => {
    expect((await stat(`${ASSETS}theme.css`)).size).toBeLessThanOrEqual(60 * 1024);
    expect((await stat(`${ASSETS}sections.css`)).size).toBeLessThanOrEqual(30 * 1024);
    expect((await stat(`${ASSETS}theme.js`)).size).toBeLessThanOrEqual(25 * 1024);
  });

  it('uses no library: the script imports nothing and no file names another host', async () => {
    const script = await readFile(`${ASSETS}theme.js`, 'utf8');
    expect(script).not.toMatch(/\bimport\s*[({'"]|\brequire\(|https?:\/\//u);
    for (const name of ['theme.css', 'sections.css']) expect(await readFile(`${ASSETS}${name}`, 'utf8'), name).not.toMatch(/@import|url\(\s*['"]?https?:/u);
    const layout = await readFile(fileURLToPath(new URL('../../themes/base/layout/theme.liquid', import.meta.url)), 'utf8');
    expect(layout.match(/script_tag/gu)?.length).toBe(1);
  });
});

describe.each(LOOKS)('contrast, the %s look', (look) => {
  it.each(Object.entries(PAGES))('passes axe color-contrast on the %s page, in Arabic at 1440 and in English at 390', async (name, path) => {
    for (const [language, width] of [['ar', 1440], ['en', 390]] as const) {
      const context = await browser.newContext({ viewport: { width, height: 900 }, locale: language, reducedMotion: 'reduce' });
      const page = await context.newPage();
      await page.goto(`${origins[look] ?? ''}${path}?lang=${language}`);
      await page.evaluate(() => document.fonts.ready);
      await page.evaluate(axeSource);
      const found = z.array(z.string()).parse(
        await page.evaluate(`axe.run(document, { runOnly: ['color-contrast'] }).then((result) => result.violations.flatMap((violation) => violation.nodes.map((node) => String(node.any[0]?.data?.contrastRatio) + ' ' + node.html.slice(0, 110))))`),
      );
      await context.close();
      expect(found, `${look}/${name}/${language}/${String(width)}`).toEqual([]);
    }
  }, 90_000);
});
