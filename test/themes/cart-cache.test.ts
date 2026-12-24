// A cart is one shopper's. The page cache is every shopper's (spec 11.6), so a page
// rendered for a request that carries a cart with items is never stored in it and
// never served from it; /cart is never kept. A request with no cart, or an empty
// one, is not served from it either (SCL-11: a request that carries a cart cookie is
// private); a request with no cookie keeps using the cache.
import { SHARED_PAGE_CACHE } from '../../src/kernel/http/shared-cache.ts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { badgeOf, seedShopWithProduct, Shopper, startCartHarness, type ShopWithProduct } from './cart-kit.ts';
import type { Harness } from './storefront-kit.ts';

let h: Harness;
let shop: ShopWithProduct;

beforeAll(async () => {
  h = await startCartHarness();
  shop = await seedShopWithProduct(h, 'cartcache');
});

afterAll(async () => {
  await h.close();
});

const PAGES = ['/', '/products/oud'] as const;

describe('the page cache and the cart', () => {
  it('never serves one shopper\'s cart to another, whoever asked first', async () => {
    const a = new Shopper(h, shop.subdomain);
    const b = new Shopper(h, shop.subdomain);
    // B (no cart) asks first: the page is rendered and kept.
    for (const path of PAGES) expect(badgeOf(await b.get(path))).toBe(0);
    const afterB = h.calls.renders;

    await a.add(shop.variantId, 1);
    for (const path of PAGES) expect(badgeOf(await a.get(path))).toBe(1);
    // A's pages were rendered for A, not taken from B's entry...
    expect(h.calls.renders).toBe(afterB + PAGES.length);
    // ...and asking again renders again: A's page was not kept.
    for (const path of PAGES) expect(badgeOf(await a.get(path))).toBe(1);
    expect(h.calls.renders).toBe(afterB + 2 * PAGES.length);

    // B still hits what B left in the cache, and still sees an empty cart.
    for (const path of PAGES) expect(badgeOf(await b.get(path))).toBe(0);
    expect(h.calls.renders).toBe(afterB + 2 * PAGES.length);
  });

  it('does not keep a page rendered for a cart with items, so a shopper with no cart renders it fresh', async () => {
    const other = await seedShopWithProduct(h, 'cartcache2');
    const a = new Shopper(h, other.subdomain);
    await a.add(other.variantId, 2);
    for (const path of PAGES) expect(badgeOf(await a.get(path))).toBe(2);
    const before = h.calls.renders;
    const b = new Shopper(h, other.subdomain);
    for (const path of PAGES) expect(badgeOf(await b.get(path))).toBe(0);
    // B's first visit missed (A left nothing); the second one hits.
    expect(h.calls.renders).toBe(before + PAGES.length);
    for (const path of PAGES) expect(badgeOf(await b.get(path))).toBe(0);
    expect(h.calls.renders).toBe(before + PAGES.length);
  });

  it('a cookie that names an empty cart is answered by a render of its own, and a request with no cookie keeps using the cache', async () => {
    const other = await seedShopWithProduct(h, 'cartcache3');
    const stranger = new Shopper(h, other.subdomain, '__Host-cart=AAAAAAAAAAAAAAAAAAAAAA');
    expect(badgeOf(await stranger.get('/'))).toBe(0);
    const before = h.calls.renders;
    expect(badgeOf(await stranger.get('/'))).toBe(0);
    expect(h.calls.renders).toBe(before + 1);
    const plain = new Shopper(h, other.subdomain);
    expect(badgeOf(await plain.get('/'))).toBe(0);
    const rendered = h.calls.renders;
    expect(badgeOf(await plain.get('/'))).toBe(0);
    expect(h.calls.renders).toBe(rendered);
  });

  it('says a cart page is private and not to be stored, and renders it every time', async () => {
    const other = await seedShopWithProduct(h, 'cartcache4');
    const a = new Shopper(h, other.subdomain);
    const empty = await new Shopper(h, other.subdomain).get('/cart');
    expect(empty.statusCode).toBe(200);
    expect(empty.headers['cache-control']).toBe('private, no-store');
    expect(empty.headers['etag']).toBeUndefined();
    const before = h.calls.renders;
    await new Shopper(h, other.subdomain).get('/cart');
    expect(h.calls.renders).toBe(before + 1);

    await a.add(other.variantId);
    const full = await a.get('/cart');
    expect(full.headers['cache-control']).toBe('private, no-store');
    expect(full.headers['etag']).toBeUndefined();
  });

  it('says a page rendered for a cart with items is private too, and carries no validator', async () => {
    const other = await seedShopWithProduct(h, 'cartcache5');
    const a = new Shopper(h, other.subdomain);
    expect((await a.get('/')).headers['cache-control']).toBe(SHARED_PAGE_CACHE);
    await a.add(other.variantId);
    const page = await a.get('/');
    expect(page.headers['cache-control']).toBe('private, no-store');
    expect(page.headers['etag']).toBeUndefined();
  });
});
