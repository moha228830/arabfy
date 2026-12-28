// REV-10 (spec 18.15): in every ready theme the approved reviews are really drawn on the product page and the stars on
// the product card, at phone and desktop widths, in Arabic and English, with no sideways scroll and no script run.
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPostgresStorefrontWith } from '../../src/modules/themes/infra/data/postgres-storefront.ts';
import { EngineCache, renderTheme } from '../../src/modules/themes/infra/render/render-theme.ts';
import { createFolderCatalog, THEMES_DIR } from '../../src/modules/themes/infra/starters/folder-catalog.ts';
import { startReviews, type ReviewsKit, type Shop } from '../reviews/kit.ts';
import { renderRequest } from '../support/fake-storefront.ts';

const IDS = ['base', 'restaurant', 'boutique'] as const;
const WIDTHS = [390, 1440] as const;
const catalog = createFolderCatalog({ dir: THEMES_DIR });
const engines = new EngineCache(4);

let kit: ReviewsKit;
let shop: Shop;
let handle = '';
let browser: Browser;
let page: Page;

beforeAll(async () => {
  kit = await startReviews();
  shop = await kit.pages.shop();
  handle = (await kit.query<{ handle: string }>('SELECT handle FROM catalog_products WHERE store_id = $1', [shop.storeId]))[0]?.handle ?? '';
  const bought = await kit.buy(shop);
  await kit.deliver(shop, bought.orderId);
  await kit.send(await kit.linkPath(shop, bought.orderId), { line: bought.lineId, rating: '4', title: '<script>window.hacked=1</script>', body: `طويل${'جدا'.repeat(60)}` });
  const [row] = await kit.query<{ id: string }>('SELECT id FROM product_reviews WHERE order_id = $1', [bought.orderId]);
  await kit.m27b.reviews.approve(shop.owner, row?.id ?? '');
  browser = await chromium.launch();
  page = await browser.newPage();
}, 180_000);
afterAll(async () => {
  await browser.close();
  await kit.close();
});

/** Renders a page of the theme and opens it with the theme's own style sheets. */
async function open(theme: string, locale: 'ar' | 'en', template: 'product' | 'collection', name: string, width: number): Promise<void> {
  const files = (await catalog.load(theme))?.files ?? {};
  const opened = await openPostgresStorefrontWith({ database: kit.pages.rig.catalog.stores.td.name }, shop.storeId, locale);
  let html = '';
  try {
    const result = await renderTheme(renderRequest(files, { themeVersionId: `${theme}-reviews-browser`, template, locale, handle: name, data: { kind: 'store', storeId: shop.storeId }, path: '/' }), opened.data, engines);
    if (!result.ok) throw new Error(`render failed: ${JSON.stringify(result.failure)}`);
    html = result.html;
  } finally {
    await opened.close();
  }
  await page.unrouteAll();
  await page.route('**/*', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html });
    const sheet = /\/([^/]+\.css)$/u.exec(path)?.[1];
    const css = sheet === undefined ? undefined : files[`assets/${sheet}`];
    return css === undefined ? route.fulfill({ status: 404, body: '' }) : route.fulfill({ status: 200, contentType: 'text/css', body: Buffer.from(css) });
  });
  await page.setViewportSize({ width, height: 900 });
  await page.goto('http://shop.test/');
}

const sideways = (): Promise<number> => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

describe.each(IDS)('REV-10: the %s theme in a real browser', (theme) => {
  for (const locale of ['ar', 'en'] as const) {
    for (const width of WIDTHS) {
      it(`draws the reviews and the card's stars in ${locale} at ${String(width)}px`, async () => {
        await open(theme, locale, 'product', handle, width);
        const reviews = page.locator('section.reviews');
        expect(await reviews.isVisible()).toBe(true);
        expect(await reviews.innerText()).toContain('★★★★☆');
        expect(await page.evaluate('window.hacked')).toBeUndefined();
        // The style sheet really applied: the list is not a bulleted browser default.
        expect(await reviews.locator('.reviews__list').evaluate((node) => getComputedStyle(node).listStyleType)).toBe('none');
        expect(await sideways()).toBeLessThanOrEqual(0);
        await open(theme, locale, 'collection', 'all', width);
        expect(await page.locator('.rating__stars').first().isVisible()).toBe(true);
        expect(await sideways()).toBeLessThanOrEqual(0);
      });
    }
  }
});
