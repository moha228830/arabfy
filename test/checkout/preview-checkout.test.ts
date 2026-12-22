// EDT-10 (spec 11.4.1): the cart and the checkout button on a preview address never make a real order, never
// reserve stock, never redeem a coupon and never send a notification. The cart itself works on a preview
// (a merchant tries it), and the checkout is refused by the server, not by a hidden button: the same request
// to a store address still works, so the rule is the host's, not a broken checkout.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { heldUses, seedCoupon } from './kit.ts';
import { startPages, type Pages, type Shop } from '../checkout-pages/kit.ts';

let kit: Pages;
let shop: Shop;
let previewHost: string;
let couponId: string;

const TOKEN = '0123456789abcdef0123';
const FORM = { 'content-type': 'application/x-www-form-urlencoded' };

beforeAll(async () => {
  kit = await startPages();
  shop = await kit.shop({ stock: 7 });
  previewHost = `${TOKEN}--${shop.subdomain}.stores.localhost`;
  couponId = await seedCoupon(kit.rig, shop, { code: 'TEN', kind: 'percent', percent: '10' });
});
afterAll(async () => {
  await kit.close();
});

async function count(table: string): Promise<number> {
  const r = await kit.rig.catalog.stores.td.admin.query<{ n: string }>(`SELECT count(*) AS n FROM ${table} WHERE store_id = $1`, [shop.storeId]);
  return Number(r.rows[0]?.n ?? 0);
}

async function stockLeft(): Promise<number> {
  const r = await kit.rig.catalog.stores.td.admin.query<{ available: number }>('SELECT available FROM catalog_variants WHERE store_id = $1 AND id = $2', [shop.storeId, shop.variant.variantId]);
  return r.rows[0]?.available ?? -1;
}

/** Everything a real checkout would have touched, as numbers to compare before and after. */
async function footprint(): Promise<readonly number[]> {
  const events = await kit.rig.catalog.stores.td.admin.query<{ n: string }>('SELECT count(*) AS n FROM outbox_events');
  return [
    await count('orders'),
    await count('checkout_sessions'),
    await count('coupon_redemptions'),
    await count('notification_mails'),
    await count('panel_notifications'),
    await stockLeft(),
    await heldUses(kit.rig, couponId),
    Number(events.rows[0]?.n ?? 0),
  ];
}

function cookieOf(reply: { readonly headers: Record<string, unknown> }): string {
  const set = reply.headers['set-cookie'];
  const first = Array.isArray(set) ? String(set[0]) : String(set);
  return first.split(';')[0] ?? '';
}

describe('a preview address', () => {
  it('lets the cart work, so a merchant can try adding to it', async () => {
    const body = new URLSearchParams({ id: shop.variant.variantId, quantity: '2' }).toString();
    const added = await kit.app.inject({ method: 'POST', url: '/cart/add', headers: { host: previewHost, ...FORM }, payload: body });
    expect(added.statusCode).toBe(303);
    expect(cookieOf(added)).toMatch(/^__Host-cart=/u);
    const cart = await kit.app.inject({ method: 'GET', url: '/cart.json', headers: { host: previewHost, cookie: cookieOf(added) } });
    expect(JSON.parse(cart.body)).toMatchObject({ cart: { itemCount: 2 } });
  });

  it('refuses the checkout button in the server, in the language of the page, and starts no session', async () => {
    const cookie = `__Host-cart=${await kit.cart(shop, 1)}`;
    const before = await footprint();
    for (const [lang, words] of [['ar', 'هذه معاينة'], ['en', 'This is a preview']] as const) {
      const reply = await kit.app.inject({ method: 'POST', url: '/checkout', headers: { host: previewHost, cookie, ...FORM }, payload: `lang=${lang}` });
      expect(reply.statusCode).toBe(403);
      expect(reply.headers['location']).toBeUndefined();
      expect(reply.body).toContain(words);
      expect(reply.headers['cache-control']).toBe('no-store');
    }
    expect(await footprint()).toEqual(before);
  });

  it('refuses it for a script too, with a code a program can read', async () => {
    const cookie = `__Host-cart=${await kit.cart(shop, 1)}`;
    const reply = await kit.app.inject({ method: 'POST', url: '/checkout', headers: { host: previewHost, cookie, accept: 'application/json', ...FORM }, payload: '' });
    expect(reply.statusCode).toBe(403);
    expect(JSON.parse(reply.body)).toMatchObject({ code: 'checkout.preview_only' });
  });

  it('cannot reach a checkout through the checkout host either: a form from a preview page is refused', async () => {
    const cookie = `__Host-cart=${await kit.cart(shop, 1)}`;
    const before = await footprint();
    const viaStore = await kit.app.inject({
      method: 'POST',
      url: '/checkout',
      headers: { host: `${shop.subdomain}.stores.localhost`, cookie, origin: `http://${previewHost}`, ...FORM },
      payload: '',
    });
    expect(viaStore.statusCode).toBe(403);
    expect(await footprint()).toEqual(before);
  });

  it('refuses the same form from a preview address whatever token it carries: no cart, no session either', async () => {
    const before = await footprint();
    const reply = await kit.app.inject({ method: 'POST', url: '/checkout', headers: { host: `ffffffffffffffffffff--${shop.subdomain}.stores.localhost`, ...FORM }, payload: '' });
    expect(reply.statusCode).toBe(403);
    expect(await footprint()).toEqual(before);
  });
});

describe('the store address, for comparison', () => {
  it('still turns a cart into a checkout session, so the refusal is the preview\'s and not a broken checkout', async () => {
    const before = await count('checkout_sessions');
    const path = await kit.checkout(shop, await kit.cart(shop, 1));
    expect(path).toMatch(/^\/c\//u);
    expect(await count('checkout_sessions')).toBe(before + 1);
  });
});
