// THM-6 (spec 11.6): after a price change the next page shows the new price.
// The page cache is keyed by the store's revision, and the database moves the
// revision with the change, so no writer can leave a stale page behind. The
// database half (every change that alters a page) is revision-triggers.test.ts.
import { SHARED_PAGE_CACHE } from '../../src/kernel/http/shared-cache.ts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedProduct } from './db-seed.ts';
import { revisionOf, runAsApp } from './revision-kit.ts';
import { startHarness, storeHost, type Harness } from './storefront-kit.ts';

let h: Harness;
let shopId: string;
let variantId: string;
let productId: string;
const host = storeHost('cache-shop');

beforeAll(async () => {
  h = await startHarness({ pageCacheBytes: 4 * 1024 * 1024 });
  const shop = await h.seedLiveStore('cache-shop');
  shopId = shop.id;
  const oud = await seedProduct(h.td, shop.id, { handle: 'oud', titleEn: 'Genuine Oud', variants: [{ price: 12_500 }], images: [{ src: '/sample-media/oud.png' }] });
  productId = oud.id;
  variantId = oud.variantIds[0] ?? '';
});

afterAll(async () => {
  await h.close();
});

describe('THM-6: a changed price shows on the next page', () => {
  it('serves the second request from the cache when nothing changed, and the new price as soon as it changes', async () => {
    const first = await h.get(host, '/products/oud');
    expect(first.statusCode).toBe(200);
    expect(first.body).toContain('125.00');
    const rendered = h.calls.renders;

    const again = await h.get(host, '/products/oud');
    expect(again.body).toBe(first.body);
    expect(h.calls.renders).toBe(rendered);

    await runAsApp(h.td, shopId, 'UPDATE catalog_variants SET price_amount = 99900 WHERE id = $1', [variantId]);
    const after = await h.get(host, '/products/oud');
    expect(after.statusCode).toBe(200);
    expect(after.body).toContain('999.00');
    expect(after.body).not.toContain('125.00');
    expect(h.calls.renders).toBeGreaterThan(rendered);
  });

  it('shows the new price on every page that carries it, the home page too', async () => {
    const pages = ['/', '/products/oud'];
    for (const path of pages) await h.get(host, path);
    await runAsApp(h.td, shopId, 'UPDATE catalog_variants SET price_amount = 5500 WHERE id = $1', [variantId]);
    for (const path of pages) {
      const res = await h.get(host, path);
      expect(res.body, path).not.toContain('999.00');
    }
    expect((await h.get(host, '/products/oud')).body).toContain('55.00');
  });

  it('shows a product archived by the merchant as gone, at once', async () => {
    expect((await h.get(host, '/products/oud')).statusCode).toBe(200);
    await runAsApp(h.td, shopId, `UPDATE catalog_products SET status = 'archived' WHERE id = $1`, [productId]);
    expect((await h.get(host, '/products/oud')).statusCode).toBe(404);
    await runAsApp(h.td, shopId, `UPDATE catalog_products SET status = 'active' WHERE id = $1`, [productId]);
    expect((await h.get(host, '/products/oud')).statusCode).toBe(200);
  });

  it('a request that changed nothing is a hit, and one with an unknown query parameter shares the page', async () => {
    await h.get(host, '/products/oud');
    const rendered = h.calls.renders;
    await h.get(host, '/products/oud?utm_source=ad');
    await h.get(host, '/products/oud?utm_source=other&fbclid=1');
    expect(h.calls.renders).toBe(rendered);
  });

  it('never stores a search page: it renders again for the same query', async () => {
    await h.get(host, '/search?q=oud');
    const rendered = h.calls.renders;
    await h.get(host, '/search?q=oud');
    expect(h.calls.renders).toBe(rendered + 1);
  });

  it("does not show one store's page to another store's visitor", async () => {
    const other = await h.seedLiveStore('cache-other');
    await seedProduct(h.td, other.id, { handle: 'oud', titleEn: 'Other Oud', variants: [{ price: 700 }] });
    const mine = await h.get(host, '/products/oud');
    const theirs = await h.get(storeHost('cache-other'), '/products/oud');
    expect(mine.body).not.toBe(theirs.body);
    expect(theirs.body).toContain('7.00');
    expect(await revisionOf(h.td, other.id)).toBeGreaterThan(0);
  });

  it('keeps cached pages without a Set-Cookie and with the revalidating policy', async () => {
    await h.get(host, '/products/oud');
    const hit = await h.get(host, '/products/oud');
    expect(hit.headers['set-cookie']).toBeUndefined();
    expect(hit.headers['cache-control']).toBe(SHARED_PAGE_CACHE);
    expect(hit.headers['etag']).toBeDefined();
  });
});
