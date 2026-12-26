// ABN-3: the recovery link puts the lines of an abandoned cart back into the cart of whoever opens it, the same lines however
// often it is opened; a wrong or expired link is a 404 and shows nothing; the link is not the cart's own key.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseSetCookie } from '../../src/kernel/http/cookies.ts';
import { makeVariant } from './kit.ts';
import { burgerVia } from './addons-support.ts';
import { sessionHash, startPages, type Pages, type Shop } from '../checkout-pages/kit.ts';

let kit: Pages;
let shop: Shop;
const HOUR = 3_600_000;
beforeAll(async () => {
  kit = await startPages();
  shop = await kit.shop();
});
afterAll(async () => {
  await kit.close();
});

const admin = () => kit.rig.catalog.stores.td.admin;

async function abandoned(quantity = 2): Promise<{ cart: string; link: string }> {
  const cart = await kit.cart(shop, quantity);
  await kit.post(shop.host, '/cart/contact', { phone: '0555123456' }, { headers: { cookie: `__Host-cart=${cart}` } });
  kit.rig.clock.advance(HOUR + 1000);
  await kit.rig.service.detectAbandonedCarts();
  const r = await admin().query<{ recovery_token: string }>('SELECT recovery_token FROM carts WHERE token_hash = $1', [sessionHash(cart)]);
  return { cart, link: `/cart/recover/${r.rows[0]?.recovery_token ?? ''}` };
}
const linesOf = async (cookie: string): Promise<{ variantId: string; quantity: number }[]> => {
  const reply = await kit.get(shop.host, '/cart.json', { cookie, accept: 'application/json' });
  const body: { cart: { lines: { variantId: string; quantity: number }[] } } = reply.json();
  return body.cart.lines.map((l) => ({ variantId: l.variantId, quantity: l.quantity }));
};
const cookieOf = (reply: { headers: Record<string, unknown> }): string => {
  const header = reply.headers['set-cookie'];
  if (typeof header !== 'string') throw new Error('no cookie');
  const parsed = parseSetCookie(header);
  return `${parsed.name}=${parsed.value}`;
};

describe('ABN-3: the recovery link', () => {
  it('makes a cart with the same lines for a visitor who has none, and sends them to the cart', async () => {
    const { cart, link } = await abandoned(3);
    const opened = await kit.get(shop.host, link);
    expect(opened.statusCode).toBe(303);
    expect(opened.headers['location']).toBe('/cart');
    const mine = cookieOf(opened);
    // A cart of their own: not the abandoned one's key.
    expect(mine).not.toContain(cart);
    expect(await linesOf(mine)).toEqual([{ variantId: shop.variant.variantId, quantity: 3 }]);
    const marked = await admin().query<{ recovered_at: Date | null }>('SELECT recovered_at FROM carts WHERE token_hash = $1', [sessionHash(cart)]);
    expect(marked.rows[0]?.recovered_at).not.toBeNull();
  });

  it('is the same however often it is opened: the lines are set, never added up', async () => {
    const { link } = await abandoned(2);
    const first = await kit.get(shop.host, link);
    const mine = cookieOf(first);
    await kit.get(shop.host, link, { cookie: mine });
    await kit.get(shop.host, link, { cookie: mine });
    expect(await linesOf(mine)).toEqual([{ variantId: shop.variant.variantId, quantity: 2 }]);
  });

  it('puts the lines into the cart a visitor already has, keeping what else is there', async () => {
    const hat = await makeVariant(kit.rig, shop, { priceMinor: 1000n });
    const { link } = await abandoned(3);
    const existing = await kit.cart(shop, 1);
    await kit.rig.service.addToCart({ subdomain: shop.subdomain, token: existing, variantId: hat.variantId, quantity: 2 });
    const reply = await kit.get(shop.host, link, { cookie: `__Host-cart=${existing}` });
    expect(reply.statusCode).toBe(303);
    expect(await linesOf(`__Host-cart=${existing}`)).toEqual([
      { variantId: shop.variant.variantId, quantity: 3 },
      { variantId: hat.variantId, quantity: 2 },
    ]);
  });

  it('brings back each line with its own add-ons and note, the same variant twice included (CAT-14)', async () => {
    const item = await burgerVia(kit.rig.catalog.catalog, shop.owner, { priceMinor: 4000n });
    const add = (token: string | undefined, addons: readonly string[], note?: string) =>
      kit.rig.service.addToCart({ subdomain: shop.subdomain, token, variantId: item.variantId, quantity: 1, addonOptionIds: addons, ...(note === undefined ? {} : { note }) });
    const first = await add(undefined, [item.option['Large'] ?? '', item.option['Cheese'] ?? '']);
    const cart = first.token ?? '';
    await add(cart, [item.option['Medium'] ?? ''], 'no onion');
    await kit.post(shop.host, '/cart/contact', { phone: '0555123456' }, { headers: { cookie: `__Host-cart=${cart}` } });
    kit.rig.clock.advance(HOUR + 1000);
    await kit.rig.service.detectAbandonedCarts();
    const r = await admin().query<{ recovery_token: string }>('SELECT recovery_token FROM carts WHERE token_hash = $1', [sessionHash(cart)]);
    const opened = await kit.get(shop.host, `/cart/recover/${r.rows[0]?.recovery_token ?? ''}`);
    expect(opened.statusCode).toBe(303);
    const reply = await kit.get(shop.host, '/cart.json', { cookie: cookieOf(opened), accept: 'application/json' });
    const body: { cart: { lines: { variantId: string; unitPriceMinor: string; note?: string }[] } } = reply.json();
    // 4000 + Large 500 + Cheese 300, and 4000 + Medium 0 with its note: two lines, each priced with its own add-ons.
    expect(body.cart.lines.map((l) => [l.variantId, l.unitPriceMinor, l.note ?? ''])).toEqual([
      [item.variantId, '4800', ''],
      [item.variantId, '4000', 'no onion'],
    ]);
    const listed = await kit.rig.service.listAbandonedCarts(shop.owner, { limit: 50 });
    const mine = listed.items.find((c) => c.recoveryPath.endsWith(r.rows[0]?.recovery_token ?? '-'));
    expect(mine?.valueMinor).toBe('8800');
  });

  it('a wrong, malformed or missing link is a 404 that shows nothing', async () => {
    for (const link of ['/cart/recover/AAAAAAAAAAAAAAAAAAAAAA', '/cart/recover/short', '/cart/recover/' + 'x'.repeat(40)]) {
      const reply = await kit.get(shop.host, link);
      expect(reply.statusCode, link).toBe(404);
      expect(reply.headers['set-cookie']).toBeUndefined();
    }
  });

  it('stops working when the cart is gone', async () => {
    const { cart, link } = await abandoned(1);
    await admin().query('DELETE FROM cart_lines WHERE cart_id = (SELECT id FROM carts WHERE token_hash = $1)', [sessionHash(cart)]);
    expect((await kit.get(shop.host, link)).statusCode).toBe(404);
    await admin().query('DELETE FROM carts WHERE token_hash = $1', [sessionHash(cart)]);
    expect((await kit.get(shop.host, link)).statusCode).toBe(404);
  });

  it('another store\'s link opens nothing here', async () => {
    const { link } = await abandoned(1);
    const elsewhere = await kit.shop();
    expect((await kit.get(elsewhere.host, link)).statusCode).toBe(404);
  });
});
