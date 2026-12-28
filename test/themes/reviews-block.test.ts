// REV-5, REV-6 (spec 18.15): every ready theme draws the approved reviews on the product page and stars on the product card,
// in Arabic and English, everything escaped, and tells search engines a rating only when there is one.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPostgresStorefrontWith } from '../../src/modules/themes/infra/data/postgres-storefront.ts';
import { EngineCache, renderTheme } from '../../src/modules/themes/infra/render/render-theme.ts';
import { createFolderCatalog, THEMES_DIR } from '../../src/modules/themes/infra/starters/folder-catalog.ts';
import { startReviews, type ReviewsKit, type Shop } from '../reviews/kit.ts';
import { renderRequest } from '../support/fake-storefront.ts';

const IDS = ['base', 'restaurant', 'boutique'] as const;
const catalog = createFolderCatalog({ dir: THEMES_DIR });
const engines = new EngineCache(4);

let kit: ReviewsKit;
let shop: Shop;
let handle = '';
let bareHandle = '';
let bare: Shop;

beforeAll(async () => {
  kit = await startReviews();
  shop = await kit.pages.shop();
  bare = await kit.pages.shop();
  const handleOf = async (s: Shop): Promise<string> => (await kit.query<{ handle: string }>('SELECT handle FROM catalog_products WHERE store_id = $1', [s.storeId]))[0]?.handle ?? '';
  handle = await handleOf(shop);
  bareHandle = await handleOf(bare);
  const bought = await kit.buy(shop, { name: '<script>alert(3)</script> x' });
  await kit.deliver(shop, bought.orderId);
  await kit.send(await kit.linkPath(shop, bought.orderId), { line: bought.lineId, rating: '4', title: '<script>alert(1)</script>', body: 'نص "<img src=x onerror=y>" & more' });
  const [row] = await kit.query<{ id: string }>('SELECT id FROM product_reviews WHERE order_id = $1', [bought.orderId]);
  await kit.m27b.reviews.approve(shop.owner, row?.id ?? '');
  await kit.m27b.reviews.reply(shop.owner, row?.id ?? '', '<script>alert(2)</script>');
  // A second review that stays waiting is never shown.
  const waiting = await kit.buy(shop);
  await kit.deliver(shop, waiting.orderId);
  await kit.send(await kit.linkPath(shop, waiting.orderId), { line: waiting.lineId, rating: '1', body: 'not-approved-yet' });
});
afterAll(async () => {
  await kit.close();
});

async function render(theme: string, locale: 'ar' | 'en', target: Shop, template: 'product' | 'collection', name: string): Promise<string> {
  const files = (await catalog.load(theme))?.files ?? {};
  const opened = await openPostgresStorefrontWith({ database: kit.pages.rig.catalog.stores.td.name }, target.storeId, locale);
  try {
    const result = await renderTheme(renderRequest(files, { themeVersionId: `${theme}-reviews`, template, locale, handle: name, data: { kind: 'store', storeId: target.storeId }, path: '/' }), opened.data, engines);
    if (!result.ok) throw new Error(`render failed: ${JSON.stringify(result.failure)}`);
    return result.html;
  } finally {
    await opened.close();
  }
}

const jsonLd = (html: string): string[] => [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/gu)].map((m) => m[1] ?? '');

describe.each(IDS)('REV-5: the %s theme', (theme) => {
  for (const locale of ['ar', 'en'] as const) {
    it(`draws the approved review on the product page, escaped, in ${locale}`, async () => {
      const html = await render(theme, locale, shop, 'product', handle);
      expect(html).toContain('class="reviews"');
      expect(html).toContain('★★★★☆');
      expect(html).toContain('&lt;script&gt;alert(1)');
      expect(html).toContain('&lt;script&gt;alert(2)');
      expect(html).toContain('&lt;img src=x onerror=y&gt;');
      expect(html).not.toContain('<script>alert');
      expect(html).not.toContain('<img src=x');
      expect(html).not.toContain('not-approved-yet');
      expect(html).toContain(locale === 'ar' ? 'رد المتجر' : 'Reply from the store');
    });
  }

  it('REV-6: tells search engines the rating only when a product has one', async () => {
    const [data] = jsonLd(await render(theme, 'en', shop, 'product', handle));
    expect(JSON.parse(data ?? 'null')).toMatchObject({ '@type': 'Product', aggregateRating: { ratingValue: '4.0', reviewCount: 1 } });
    const none = await render(theme, 'en', bare, 'product', bareHandle);
    expect(jsonLd(none)).toEqual([]);
    expect(none).not.toContain('aggregateRating');
    expect(none).toContain('No reviews yet.');
  });

  it('shows the stars on the product card of a rated product only', async () => {
    expect(await render(theme, 'en', shop, 'collection', 'all')).toContain('rating__stars');
    expect(await render(theme, 'en', bare, 'collection', 'all')).not.toContain('rating__stars');
  });
});
