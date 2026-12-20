// The store host's cart door (spec 10.1, theme-liquid): the actions the theme's
// `{% form 'cart_add' %}` and `{% form 'cart_update' %}` post to, the JSON a script
// reads, the `__Host-cart` cookie, the Origin check. Asked the way a browser asks.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { parseSetCookie } from '../../src/kernel/http/cookies.ts';
import { createHttpKit, URLS, type HttpKit, type Merchant, type Reply } from './http-kit.ts';

let kit: HttpKit;
let shop: Merchant;

beforeAll(async () => {
  kit = await createHttpKit();
  shop = await kit.newMerchant();
});

afterAll(async () => {
  await kit.close();
});

const JSON_ACCEPT = { accept: 'application/json' } as const;
const CartBody = z.object({
  cart: z.object({
    currency: z.string(),
    itemCount: z.number(),
    subtotalMinor: z.string(),
    lines: z.array(z.object({ variantId: z.string(), quantity: z.number(), unitPriceMinor: z.string(), lineTotalMinor: z.string() })),
    notices: z.array(z.object({ code: z.string(), message: z.string() })),
  }),
});

function cookieOf(reply: Reply): { readonly header: string; readonly pair: string } {
  const header = reply.headers['set-cookie'];
  if (typeof header !== 'string') throw new Error('no cookie was set');
  return { header, pair: header.split(';')[0] ?? '' };
}

describe('POST /cart/add', () => {
  it('adds the variant the theme\'s form names in `id`, sets the cart cookie and sends the browser to the cart', async () => {
    const v = await kit.variant(shop, { priceMinor: 4500n });
    const r = await kit.post(shop.host, '/cart/add', { form_type: 'cart_add', id: v.variantId, quantity: '2' });
    expect(r.status).toBe(303);
    expect(r.headers['location']).toBe('/cart');
    expect(r.headers['cache-control']).toBe('no-store');

    const cookie = parseSetCookie(cookieOf(r).header);
    expect(cookie.name).toBe('__Host-cart');
    expect(cookie.value).toMatch(/^[A-Za-z0-9_-]{22}$/u);
    expect([...cookie.attributes.keys()].toSorted()).toEqual(['httponly', 'max-age', 'path', 'samesite', 'secure']);
    expect(cookie.attributes.get('samesite')).toBe('Lax');
    expect(cookie.attributes.get('path')).toBe('/');
    expect(cookie.attributes.get('max-age')).toBe(String(30 * 24 * 60 * 60));
    expect(cookie.attributes.has('domain')).toBe(false);

    const read = await kit.get(shop.host, '/cart.json', { cookie: cookieOf(r).pair });
    expect(read.status).toBe(200);
    expect(CartBody.parse(read.body).cart).toMatchObject({ itemCount: 2, subtotalMinor: '9000', lines: [{ variantId: v.variantId, quantity: 2, unitPriceMinor: '4500', lineTotalMinor: '9000' }] });
  });

  it('answers JSON to a script, with the cart and no redirect', async () => {
    const v = await kit.variant(shop, { priceMinor: 100n });
    const r = await kit.post(shop.host, '/cart/add', { id: v.variantId }, { headers: JSON_ACCEPT });
    expect(r.status).toBe(200);
    expect(CartBody.parse(r.body).cart.lines).toMatchObject([{ variantId: v.variantId, quantity: 1 }]);
    expect(cookieOf(r).pair).toMatch(/^__Host-cart=/u);
  });

  it('takes a JSON body as well, and adds to the cart the cookie names', async () => {
    const a = await kit.variant(shop, { priceMinor: 100n });
    const b = await kit.variant(shop, { priceMinor: 200n });
    const first = await kit.post(shop.host, '/cart/add', { id: a.variantId, quantity: 1 }, { json: true });
    const second = await kit.post(shop.host, '/cart/add', { id: b.variantId, quantity: 3 }, { json: true, headers: { cookie: cookieOf(first).pair } });
    expect(CartBody.parse(second.body).cart.lines.map((l) => [l.variantId, l.quantity])).toEqual([[a.variantId, 1], [b.variantId, 3]]);
  });

  it('ignores every price and total the browser sends (ORD-1)', async () => {
    const v = await kit.variant(shop, { priceMinor: 20000n });
    const r = await kit.post(shop.host, '/cart/add', {
      id: v.variantId,
      quantity: '1',
      price: '1',
      unit_price: '1',
      unitPriceMinor: '1',
      line_price: '1',
      total: '1',
      total_price: '1',
      subtotalMinor: '1',
    }, { headers: JSON_ACCEPT });
    expect(CartBody.parse(r.body).cart).toMatchObject({ subtotalMinor: '20000', lines: [{ unitPriceMinor: '20000', lineTotalMinor: '20000' }] });
  });

  it('refuses what cannot be bought with the status of the refusal and a message in the shopper\'s language', async () => {
    const soldOut = await kit.variant(shop, { priceMinor: 100n, stock: 0 });
    const r = await kit.post(shop.host, '/cart/add', { id: soldOut.variantId }, { headers: { ...JSON_ACCEPT, 'accept-language': 'en' } });
    expect(r.status).toBe(409);
    expect(r.body).toEqual({ code: 'checkout.sold_out', message: 'This item is sold out' });
    const ar = await kit.post(shop.host, '/cart/add', { id: soldOut.variantId }, { headers: JSON_ACCEPT });
    expect(ar.body).toEqual({ code: 'checkout.sold_out', message: 'نفد هذا الصنف' });
    expect(ar.headers['set-cookie']).toBeUndefined();
  });

  it('refuses a missing id, a bad quantity and an unknown variant', async () => {
    const v = await kit.variant(shop, { priceMinor: 100n });
    const codes = async (fields: Record<string, string>): Promise<[number, unknown]> => {
      const r = await kit.post(shop.host, '/cart/add', fields, { headers: JSON_ACCEPT });
      return [r.status, z.object({ code: z.string() }).parse(r.body).code];
    };
    expect(await codes({})).toEqual([400, 'checkout.variant_unknown']);
    expect(await codes({ id: v.variantId, quantity: 'abc' })).toEqual([400, 'checkout.quantity_invalid']);
    expect(await codes({ id: v.variantId, quantity: '0' })).toEqual([400, 'checkout.quantity_invalid']);
    expect(await codes({ id: v.variantId, quantity: '1.5' })).toEqual([400, 'checkout.quantity_invalid']);
    expect(await codes({ id: '99999999-9999-4999-8999-999999999999' })).toEqual([400, 'checkout.variant_unknown']);
  });

  it('treats a cookie that is not a cart token as no cookie, and starts a new cart', async () => {
    const v = await kit.variant(shop, { priceMinor: 100n });
    const r = await kit.post(shop.host, '/cart/add', { id: v.variantId }, { headers: { ...JSON_ACCEPT, cookie: '__Host-cart=%27%3B%20DROP; other=1' } });
    expect(r.status).toBe(200);
    expect(cookieOf(r).pair).toMatch(/^__Host-cart=[A-Za-z0-9_-]{22}$/u);
  });
});

describe('where the browser is sent back to', () => {
  it('takes a path on the store, and nothing else', async () => {
    const v = await kit.variant(shop, { priceMinor: 100n });
    const back = async (to: string): Promise<unknown> => (await kit.post(shop.host, '/cart/add', { id: v.variantId, return_to: to })).headers['location'];
    expect(await back('/products/shirt')).toBe('/products/shirt');
    expect(await back('/collections/all?page=2')).toBe('/collections/all?page=2');
    for (const hostile of ['//evil.test', 'https://evil.test/', '/\\evil.test', 'javascript:alert(1)', '/a b', 'products']) expect(await back(hostile), hostile).toBe('/cart');
  });
});

describe('the Origin check', () => {
  it('refuses a cart changed from a page of another site, and changes nothing', async () => {
    const v = await kit.variant(shop, { priceMinor: 100n });
    const before = await kit.h.td.admin.query<{ n: string }>('SELECT count(*) AS n FROM cart_lines WHERE variant_id = $1', [v.variantId]);
    for (const origin of ['http://evil.test', 'null', `http://other-shop.${URLS.storesDomain}`, `https://${shop.host}`]) {
      const r = await kit.post(shop.host, '/cart/add', { id: v.variantId }, { headers: { origin } });
      expect(r.status, origin).toBe(403);
      expect(r.headers['set-cookie']).toBeUndefined();
    }
    const after = await kit.h.td.admin.query<{ n: string }>('SELECT count(*) AS n FROM cart_lines WHERE variant_id = $1', [v.variantId]);
    expect(after.rows[0]?.n).toBe(before.rows[0]?.n);
  });

  it('accepts the store\'s own origin, and a request with no Origin', async () => {
    const v = await kit.variant(shop, { priceMinor: 100n });
    expect((await kit.post(shop.host, '/cart/add', { id: v.variantId }, { headers: { origin: `http://${shop.host}` } })).status).toBe(303);
    expect((await kit.post(shop.host, '/cart/add', { id: v.variantId })).status).toBe(303);
  });
});

describe('the host', () => {
  it('answers only on a store host', async () => {
    const v = await kit.variant(shop, { priceMinor: 100n });
    for (const host of [URLS.platformDomain, `admin.${URLS.platformDomain}`, `checkout.${URLS.storesDomain}`, `media.${URLS.storesDomain}`, 'stranger.example.com']) {
      expect((await kit.post(host, '/cart/add', { id: v.variantId })).status, host).toBe(404);
      expect((await kit.get(host, '/cart.json')).status, host).toBe(404);
    }
  });

  it('keeps a cart in its own store: the same cookie on another store\'s host is no cart', async () => {
    const other = await kit.newMerchant();
    const v = await kit.variant(shop, { priceMinor: 100n });
    const added = await kit.post(shop.host, '/cart/add', { id: v.variantId }, { headers: JSON_ACCEPT });
    const there = await kit.get(other.host, '/cart.json', { cookie: cookieOf(added).pair });
    expect(CartBody.parse(there.body).cart.lines).toEqual([]);
    expect(there.headers['set-cookie']).toBeUndefined();
  });
});

async function cartOfTwo(): Promise<{ cookie: string; ids: [string, string] }> {
  const a = await kit.variant(shop, { priceMinor: 100n });
  const b = await kit.variant(shop, { priceMinor: 200n });
  const first = await kit.post(shop.host, '/cart/add', { id: a.variantId });
  const cookie = cookieOf(first).pair;
  await kit.post(shop.host, '/cart/add', { id: b.variantId }, { headers: { cookie } });
  return { cookie, ids: [a.variantId, b.variantId] };
}

describe('POST /cart/update and /cart/change', () => {
  it('updates one quantity per line from the repeated `updates[]` of the theme\'s form', async () => {
    const { cookie, ids } = await cartOfTwo();
    const r = await kit.post(shop.host, '/cart/update', { form_type: 'cart_update', 'updates[]': ['4', '0'] }, { headers: { cookie } });
    expect(r.status).toBe(303);
    expect(r.headers['location']).toBe('/cart');
    const read = await kit.get(shop.host, '/cart.json', { cookie });
    expect(CartBody.parse(read.body).cart.lines.map((l) => [l.variantId, l.quantity])).toEqual([[ids[0], 4]]);
  });

  it('refuses a stale update, whose list is not the cart\'s length, with 409', async () => {
    const { cookie } = await cartOfTwo();
    const r = await kit.post(shop.host, '/cart/update', { 'updates[]': ['1'] }, { headers: { ...JSON_ACCEPT, cookie } });
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ code: 'checkout.cart_changed' });
  });

  it('changes a line by variant id or by position, and 0 removes it', async () => {
    const { cookie, ids } = await cartOfTwo();
    const byId = await kit.post(shop.host, '/cart/change', { id: ids[1], quantity: '6' }, { headers: { ...JSON_ACCEPT, cookie } });
    expect(CartBody.parse(byId.body).cart.lines.map((l) => l.quantity)).toEqual([1, 6]);
    const byLine = await kit.post(shop.host, '/cart/change', { line: 1, quantity: 0 }, { json: true, headers: { ...JSON_ACCEPT, cookie } });
    expect(CartBody.parse(byLine.body).cart.lines.map((l) => l.variantId)).toEqual([ids[1]]);
  });

  it('says 404 for a line that is not there and for a shopper with no cart', async () => {
    const { cookie } = await cartOfTwo();
    const missing = await kit.post(shop.host, '/cart/change', { line: 9, quantity: '1' }, { headers: { ...JSON_ACCEPT, cookie } });
    expect([missing.status, missing.body]).toEqual([404, expect.objectContaining({ code: 'checkout.line_not_found' })]);
    const none = await kit.post(shop.host, '/cart/change', { line: 1, quantity: '1' }, { headers: JSON_ACCEPT });
    expect(none.status).toBe(404);
  });
});

describe('GET /cart.json', () => {
  it('answers an empty cart to a shopper with no cookie, sets no cookie, and is never cached', async () => {
    const r = await kit.get(shop.host, '/cart.json');
    expect(r.status).toBe(200);
    expect(CartBody.parse(r.body).cart).toMatchObject({ itemCount: 0, lines: [], subtotalMinor: '0', currency: 'SAR' });
    expect(r.headers['set-cookie']).toBeUndefined();
    expect(r.headers['cache-control']).toBe('no-store');
  });

  it('words a removed line for the shopper in their language', async () => {
    const v = await kit.variant(shop, { priceMinor: 100n });
    const added = await kit.post(shop.host, '/cart/add', { id: v.variantId });
    await kit.catalog.archiveProduct(shop.actor, v.productId);
    const read = await kit.get(shop.host, '/cart.json', { cookie: cookieOf(added).pair, 'accept-language': 'en' });
    expect(CartBody.parse(read.body).cart.notices).toEqual([{ code: 'checkout.cart_line_removed_unavailable', variantId: v.variantId, titleAr: 'قميص', titleEn: 'Shirt', message: 'An item was removed from the cart because it is no longer available' }].map(({ code, message }) => ({ code, message })));
  });
});
