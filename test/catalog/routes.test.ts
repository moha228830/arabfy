// The catalog routes under /v1, asked over HTTP against the real use cases and
// the real database: zod at the edge, the scope of each route, another store's
// id answered as absent, the refusals in the caller's language, and money that
// stays a string of digits.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { mergeMessages } from '../../src/kernel/http/merge-messages.ts';
import { KERNEL_MESSAGES, createMessageCatalog } from '../../src/kernel/http/messages.ts';
import { catalogRoutes } from '../../src/modules/catalog/http/catalog-routes.ts';
import { CATALOG_MESSAGES } from '../../src/modules/catalog/http/messages.ts';
import { createFixture, type Fixture } from '../support/http-fixture.ts';
import { createCatalogRig, makeShop, type CatalogRig, type Shop } from './kit.ts';

let rig: CatalogRig;
let fx: Fixture;
let shop: Shop;
let token: string;

beforeAll(async () => {
  rig = await createCatalogRig();
  shop = await makeShop(rig);
  fx = await createFixture({
    bare: true,
    extra: [catalogRoutes({ catalog: rig.catalog })],
    server: { messages: createMessageCatalog(mergeMessages(KERNEL_MESSAGES, CATALOG_MESSAGES)) },
  });
  token = fx.join({ kind: 'account', id: shop.owner.id }, shop.owner);
});

afterAll(async () => {
  await fx.server.close();
  await rig.stores.td.drop();
});

const option = (n: string) => ({ nameEn: n, nameAr: n, valuesEn: ['1', '2', '3', '4', '5'], valuesAr: ['1', '2', '3', '4', '5'] });
const Product = z.object({ id: z.string(), handle: z.string(), status: z.string(), variants: z.array(z.object({ id: z.string(), priceMinor: z.string() })) });
const ProductPage = z.object({ items: z.array(z.object({ id: z.string() })), total: z.number(), limit: z.number(), offset: z.number() });

async function call(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: object, headers: Record<string, string> = {}, as = token, store = shop.storeId) {
  const response = await fx.server.app.inject({
    method,
    url: `/v1/stores/${store}${path}`,
    headers: { authorization: `Bearer ${as}`, ...headers },
    ...(body === undefined ? {} : { payload: body }),
  });
  return { status: response.statusCode, body: response.body === '' ? undefined : (JSON.parse(response.body) as unknown) };
}

describe('the product flow over HTTP', () => {
  it('makes a product, its options and variants, publishes it, and finds it by handle; money stays a string', async () => {
    const created = await call('POST', '/catalog/products', { titleEn: 'Tee', titleAr: 'تيشيرت', handle: 'tee' });
    expect(created.status).toBe(201);
    const id = Product.parse(created.body).id;
    expect((await call('PUT', `/catalog/products/${id}/options`, { options: [{ nameEn: 'Size', nameAr: 'المقاس', valuesEn: ['S', 'M'], valuesAr: ['ص', 'و'] }] })).status).toBe(200);
    const generated = Product.parse((await call('POST', `/catalog/products/${id}/variants/generate`, { priceMinor: '14999' })).body);
    expect(generated.variants.map((v) => v.priceMinor)).toEqual(['14999', '14999']);
    expect(Product.parse((await call('POST', `/catalog/products/${id}/publish`)).body).status).toBe('active');
    expect(Product.parse((await call('PUT', `/catalog/products/${id}/handle`, { handle: 'tee-2' })).body).handle).toBe('tee-2');
    expect((await call('GET', '/catalog/handles/tee')).body).toEqual({ kind: 'redirect', handle: 'tee-2', status: 301 });
    expect((await call('GET', `/catalog/search?q=${encodeURIComponent('تيشيرت')}`)).body).toMatchObject([{ id }]);
    const active = ProductPage.parse((await call('GET', '/catalog/products?status=active&limit=1')).body);
    expect(active).toMatchObject({ limit: 1, offset: 0 });
    expect(active.total).toBeGreaterThanOrEqual(1);
    expect(active.items.map((p) => p.id)).toContain(id);
  });

  it('refuses a body with an unknown field or a wrong type, naming the path and never the value', async () => {
    const r = await call('POST', '/catalog/products', { titleEn: 'x', color: 'red' });
    expect(r.status).toBe(400);
    expect(r.body).toMatchObject({ code: 'request.invalid' });
    expect((await call('POST', '/catalog/products', { titleEn: 5 })).status).toBe(400);
  });

  it('says the cap in the caller\'s language, with the count', async () => {
    const created = Product.parse((await call('POST', '/catalog/products', { titleEn: 'Many' })).body);
    const r = await call('PUT', `/catalog/products/${created.id}/options`, { options: [option('a'), option('b'), option('c')] }, { 'accept-language': 'ar' });
    expect(r.status).toBe(400);
    expect(r.body).toMatchObject({ code: 'catalog.variant_cap', details: { count: 125, max: 100 }, message: CATALOG_MESSAGES.ar['catalog.variant_cap'] });
  });
});

describe('who may', () => {
  it('a reader reads and cannot write; another store\'s id is 404; a product that is not there is 404', async () => {
    const reader = fx.join({ kind: 'account', id: randomUUID() }, { kind: 'staff', id: randomUUID(), storeId: shop.storeId, scopes: new Set(['read_products', 'read_inventory']) });
    expect((await call('GET', '/catalog/products', undefined, {}, reader)).status).toBe(200);
    expect((await call('POST', '/catalog/products', { titleEn: 'x' }, {}, reader)).status).toBe(403);
    expect((await call('POST', '/inventory/reservations', { orderId: randomUUID(), lines: [{ variantId: randomUUID(), quantity: 1 }] }, {}, reader)).status).toBe(403);
    const other = await makeShop(rig);
    expect((await call('GET', '/catalog/products', undefined, {}, token, other.storeId)).status).toBe(404);
    expect((await call('GET', `/catalog/products/${randomUUID()}`)).body).toMatchObject({ code: 'catalog.product_not_found' });
    expect((await call('GET', '/catalog/products/not-an-id')).status).toBe(404);
  });
});

describe('stock over HTTP', () => {
  it('sets a count, takes it, is refused when it is out with 409 and a message, and gives it back once', async () => {
    const created = Product.parse((await call('POST', '/catalog/products', { titleEn: 'Stocked' })).body);
    const made = Product.parse((await call('POST', `/catalog/products/${created.id}/variants/generate`, { priceMinor: '100' })).body);
    const variantId = made.variants[0]?.id ?? '';
    const levels = await call('PUT', `/inventory/variants/${variantId}/levels`, { available: 1 });
    expect(levels.body).toMatchObject({ total: 1 });
    const orderId = randomUUID();
    const taken = await call('POST', '/inventory/reservations', { orderId, lines: [{ variantId, quantity: 1 }] });
    expect(taken.status).toBe(201);
    const refused = await call('POST', '/inventory/reservations', { orderId: randomUUID(), lines: [{ variantId, quantity: 1 }] }, { 'accept-language': 'en' });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'catalog.out_of_stock', message: CATALOG_MESSAGES.en['catalog.out_of_stock'] });
    expect((await call('POST', `/inventory/reservations/${orderId}/release`)).body).toMatchObject({ lines: [{ variantId, quantity: 1 }] });
    expect((await call('GET', `/inventory/variants/${variantId}`)).body).toMatchObject({ total: 1 });
    expect((await call('GET', '/inventory/locations')).body).toMatchObject([{ isDefault: true }]);
    expect((await call('DELETE', `/inventory/variants/${variantId}/levels`)).body).toMatchObject({ total: null });
  });
});
