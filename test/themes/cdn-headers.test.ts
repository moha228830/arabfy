// SCL-2 (spec 16, fair use and the CDN): what a shared cache in front of the stores may keep.
// A public store page is kept for a short time (`s-maxage`, with `stale-while-revalidate`) and
// says what it varies on. A page with a cart in it, the cart, checkout and tracking pages, a
// preview, an engine-written error, and any response that sets a cookie are `private, no-store`.
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { installSharedCacheGuard } from '../../src/kernel/http/shared-cache.ts';
import { createPoliciesKit, type PoliciesKit } from '../content/policies-kit.ts';
import { CHECKOUT_HOST, startPages, type Pages, type Shop } from '../checkout-pages/kit.ts';
import { seedCollection, seedPage } from './db-seed.ts';
import { seedShopWithProduct, Shopper, startCartHarness, type ShopWithProduct } from './cart-kit.ts';
import { previewHost, storeHost, type Harness } from './storefront-kit.ts';

const PRIVATE = 'private, no-store';

/** The directives of a Cache-Control header, by name. */
function directives(header: unknown): Map<string, string | true> {
  const found = new Map<string, string | true>();
  const text = Array.isArray(header) ? header.map(String).join(',') : typeof header === 'string' || typeof header === 'number' ? String(header) : '';
  for (const part of text.split(',')) {
    const [name = '', value] = part.trim().toLowerCase().split('=');
    if (name !== '') found.set(name, value ?? true);
  }
  return found;
}

/** Kept by a shared cache for seconds, and told to refresh in the background. */
function expectSharedCacheable(header: unknown): void {
  const d = directives(header);
  expect(d.has('public'), String(header)).toBe(true);
  expect(d.has('private') || d.has('no-store') || d.has('no-cache'), String(header)).toBe(false);
  const seconds = Number(d.get('s-maxage'));
  expect(seconds, `s-maxage of ${String(header)}`).toBeGreaterThanOrEqual(30);
  expect(seconds, `s-maxage of ${String(header)}`).toBeLessThanOrEqual(300);
  expect(Number(d.get('stale-while-revalidate')), String(header)).toBeGreaterThan(0);
  // A browser asks again every time (the ETag answers 304); only the shared cache keeps it.
  expect(d.get('max-age')).toBe('0');
}

let h: Harness;
let shop: ShopWithProduct;

beforeAll(async () => {
  h = await startCartHarness();
  shop = await seedShopWithProduct(h, 'cdn-shop');
  await seedCollection(h.td, shop.storeId, { handle: 'perfumes', titleAr: 'عطور', titleEn: 'Perfumes', productIds: [shop.productId] });
  await seedPage(h.td, shop.storeId, { handle: 'about' });
});

afterAll(async () => {
  await h.close();
});

describe('SCL-2: public store pages', () => {
  it.each(['/', '/collections/perfumes', '/products/oud', '/pages/about', '/search?q=oud'])('%s is kept by a shared cache for a short time', async (path) => {
    const res = await h.get(storeHost('cdn-shop'), path);
    expect(res.statusCode).toBe(200);
    expectSharedCacheable(res.headers['cache-control']);
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('says what the page varies on: the cookie that would put a cart in it', async () => {
    const res = await h.get(storeHost('cdn-shop'), '/products/oud');
    const vary = (res.headers['vary'] ?? '').toLowerCase();
    expect(vary).toContain('cookie');
    expect(vary).not.toContain('*');
  });

  it('keeps the same policy on a page the process had cached, and on a 304', async () => {
    const first = await h.get(storeHost('cdn-shop'), '/products/oud');
    const again = await h.get(storeHost('cdn-shop'), '/products/oud', { 'if-none-match': String(first.headers['etag']) });
    expect(again.statusCode).toBe(304);
    expectSharedCacheable(again.headers['cache-control']);
    expect((again.headers['vary'] ?? '').toLowerCase()).toContain('cookie');
  });

  it('does not offer a page that is not there to the shared cache for a minute', async () => {
    const res = await h.get(storeHost('cdn-shop'), '/products/missing');
    expect(res.statusCode).toBe(404);
    expect(directives(res.headers['cache-control']).has('s-maxage')).toBe(false);
  });

  it('keeps a theme file of one version for good', async () => {
    const other = await h.seedLiveStore('cdn-assets');
    const file = await h.get(storeHost('cdn-assets'), `/assets/${other.versionId}/theme.css`);
    expect(file.statusCode).toBe(200);
    expect(String(file.headers['cache-control'])).toContain('immutable');
    expect(directives(file.headers['cache-control']).has('private')).toBe(false);
  });
});

describe('SCL-2: pages that are one shopper\'s or nobody\'s', () => {
  it('the cart page is private, whether the cart is empty or full', async () => {
    const shopper = new Shopper(h, 'cdn-shop');
    expect((await shopper.get('/cart')).headers['cache-control']).toBe(PRIVATE);
    await shopper.add(shop.variantId);
    expect((await shopper.get('/cart')).headers['cache-control']).toBe(PRIVATE);
  });

  it('a page asked for with a cart cookie is private, an empty cart included, so a cache never hands one shopper another\'s badge', async () => {
    const stranger = new Shopper(h, 'cdn-shop', '__Host-cart=AAAAAAAAAAAAAAAAAAAAAA');
    for (const path of ['/', '/products/oud', '/collections/perfumes']) {
      expect((await stranger.get(path)).headers['cache-control'], path).toBe(PRIVATE);
    }
    const full = new Shopper(h, 'cdn-shop');
    await full.add(shop.variantId);
    expect((await full.get('/')).headers['cache-control']).toBe(PRIVATE);
  });

  it('the cart\'s doors are private, and one that sets the cart cookie says so', async () => {
    const shopper = new Shopper(h, 'cdn-shop');
    const add = await h.app.inject({
      method: 'POST',
      url: '/cart/add',
      headers: { host: storeHost('cdn-shop'), 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({ form_type: 'cart_add', id: shop.variantId, quantity: '1' }).toString(),
    });
    expect(add.headers['set-cookie']).toBeDefined();
    expect(add.headers['cache-control']).toBe('no-store');
    expect(directives(add.headers['cache-control']).has('public')).toBe(false);
    expect((await shopper.get('/cart.json')).headers['cache-control']).toBe('no-store');
  });

  it('a preview address and its files are never kept, not even for a minute', async () => {
    const store = await h.seedLiveStore('cdn-preview');
    const { token } = await h.previews.create({ storeId: store.id, versionId: store.versionId });
    const host = previewHost(token, 'cdn-preview');
    for (const path of ['/', '/products/none', `/assets/${store.versionId}/theme.css`]) {
      const res = await h.get(host, path);
      expect(res.headers['cache-control'], path).toBe(PRIVATE);
    }
  });

  it('a store that is not shown and an address that is no store are never kept', async () => {
    await h.seedLiveStore('cdn-suspended', { status: 'suspended' });
    for (const host of [storeHost('cdn-suspended'), storeHost('nobody-here'), 'stranger.example']) {
      const res = await h.get(host, '/');
      const d = directives(res.headers['cache-control']);
      expect(d.has('s-maxage'), host).toBe(false);
      expect(d.has('no-store') || d.has('no-cache'), host).toBe(true);
    }
  });
});

async function guardedApp(): Promise<ReturnType<typeof Fastify>> {
  const server = Fastify({ logger: false });
  installSharedCacheGuard(server);
  server.get('/public', (_request, reply) => reply.header('cache-control', 'public, s-maxage=60').send('p'));
  server.get('/cookie', (_request, reply) => reply.header('cache-control', 'public, s-maxage=60').header('set-cookie', 'a=b; Path=/').send('c'));
  server.get('/cookies', (_request, reply) => reply.header('set-cookie', ['a=b', 'c=d']).send('c'));
  server.get('/silent', (_request, reply) => reply.send('s'));
  await server.ready();
  return server;
}

describe('SCL-2: the guard in front of every response of the store host', () => {
  it('turns any response that sets a cookie into private, no-store, whatever the route said', async () => {
    const server = await guardedApp();
    for (const url of ['/cookie', '/cookies']) expect((await server.inject({ url })).headers['cache-control'], url).toBe(PRIVATE);
    await server.close();
  });

  it('leaves a public response without a cookie as the route wrote it', async () => {
    const server = await guardedApp();
    expect((await server.inject({ url: '/public' })).headers['cache-control']).toBe('public, s-maxage=60');
    await server.close();
  });

  it('keeps nothing a route did not say anything about', async () => {
    const server = await guardedApp();
    expect((await server.inject({ url: '/silent' })).headers['cache-control']).toBe(PRIVATE);
    await server.close();
  });
});

describe('SCL-2: the checkout host, tracking and the store\'s forms', () => {
  let kit: Pages;
  let store: Shop;

  beforeAll(async () => {
    kit = await startPages();
    store = await kit.shop();
  });
  afterAll(async () => {
    await kit.close();
  });

  it('starting a checkout, the checkout page, and both tracking pages are private and not stored', async () => {
    const cart = await kit.cart(store);
    const started = await kit.app.inject({ method: 'POST', url: '/checkout', headers: { host: store.host, cookie: `__Host-cart=${cart}`, 'content-type': 'application/x-www-form-urlencoded' }, payload: '' });
    expect(started.headers['cache-control']).toBe('no-store');
    const path = await kit.checkout(store, cart);
    expect((await kit.get(CHECKOUT_HOST, path)).headers['cache-control']).toBe('no-store');
    expect((await kit.get(CHECKOUT_HOST, `/track/${store.subdomain}`)).headers['cache-control']).toBe('no-store');
    expect((await kit.get(CHECKOUT_HOST, `/o/${store.subdomain}/${'a'.repeat(22)}`)).headers['cache-control']).toBe('no-store');
    expect((await kit.post(CHECKOUT_HOST, `/track/${store.subdomain}`, { number: '1', phone: '0500000000' })).headers['cache-control']).toBe('no-store');
  });
});

describe('SCL-2: the store\'s policy pages', () => {
  let kit: PoliciesKit;
  let subdomain = '';

  beforeAll(async () => {
    kit = await createPoliciesKit();
    const made = await kit.base.newStore();
    subdomain = made.subdomain;
    await kit.activate(made.id);
  });
  afterAll(async () => {
    await kit.close();
  });

  it('a policy page is kept by a shared cache for a short time and varies on the language; a refusal is not kept', async () => {
    const page = await kit.get(kit.storefront, `${subdomain}.stores.localhost`, '/policies/return');
    expect(page.status).toBe(200);
    expectSharedCacheable(page.headers['cache-control']);
    expect(String(page.headers['vary']).toLowerCase()).toContain('accept-language');
    const missing = await kit.get(kit.storefront, `${subdomain}.stores.localhost`, '/policies/nonsense');
    expect(missing.status).toBe(404);
    expect(directives(missing.headers['cache-control']).has('s-maxage')).toBe(false);
  });
});
