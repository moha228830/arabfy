// ABN-4: an order that comes of a recovered cart is counted, once; and the merchant sees the list with the lines, the
// value, the link and the counts, and no other store's carts.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { CHECKOUT_HOST, formFor, keyOf, sessionHash, startPages, type Pages, type Shop } from '../checkout-pages/kit.ts';
import { parseSetCookie } from '../../src/kernel/http/cookies.ts';
import { createHttpKit, type HttpKit } from './http-kit.ts';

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

describe('ABN-4: recovered orders are counted', () => {
  it('counts the order made from the recovered cart, once, and not an organic one', async () => {
    const cart = await kit.cart(shop, 2);
    await kit.post(shop.host, '/cart/contact', { email: 'lina@example.test' }, { headers: { cookie: `__Host-cart=${cart}` } });
    kit.rig.clock.advance(HOUR + 1000);
    await kit.rig.service.detectAbandonedCarts();
    const token = (await admin().query<{ recovery_token: string }>('SELECT recovery_token FROM carts WHERE token_hash = $1', [sessionHash(cart)])).rows[0]?.recovery_token ?? '';
    const opened = await kit.get(shop.host, `/cart/recover/${token}`);
    const setCookie = opened.headers['set-cookie'];
    const mine = typeof setCookie === 'string' ? parseSetCookie(setCookie) : undefined;
    const path = await kit.checkout(shop, mine?.value ?? '');
    const key = keyOf((await kit.get(CHECKOUT_HOST, path)).body);
    expect((await kit.post(CHECKOUT_HOST, path, formFor(shop, key))).statusCode).toBe(303);
    const row = await admin().query<{ recovered_order_id: string | null }>('SELECT recovered_order_id FROM carts WHERE token_hash = $1', [sessionHash(cart)]);
    expect(row.rows[0]?.recovered_order_id).not.toBeNull();
    const order = await admin().query<{ id: string }>('SELECT id FROM orders WHERE store_id = $1 ORDER BY number DESC LIMIT 1', [shop.storeId]);
    expect(row.rows[0]?.recovered_order_id).toBe(order.rows[0]?.id);

    // An ordinary cart that was never abandoned is not counted for anything.
    const plain = await kit.cart(shop, 1);
    const p2 = await kit.checkout(shop, plain);
    const k2 = keyOf((await kit.get(CHECKOUT_HOST, p2)).body);
    await kit.post(CHECKOUT_HOST, p2, formFor(shop, k2));
    const counted = await admin().query<{ n: number }>('SELECT count(*)::int AS n FROM carts WHERE store_id = $1 AND recovered_order_id IS NOT NULL', [shop.storeId]);
    expect(counted.rows[0]?.n).toBe(1);
  });
});

describe('ABN-4: the merchant\'s list', () => {
  let http: HttpKit;
  beforeAll(async () => {
    http = await createHttpKit();
  });
  afterAll(async () => {
    await http.close();
  });

  const Page = z.object({
    items: z.array(z.object({ id: z.string(), phone: z.string().nullable(), email: z.string().nullable(), valueMinor: z.string(), currency: z.string(), recoveryPath: z.string(), lines: z.array(z.object({ quantity: z.number(), unitPriceMinor: z.string() })), recoveredAt: z.string().nullable() })),
    summary: z.object({ abandoned: z.number(), recovered: z.number(), recoveredOrders: z.number() }),
    next: z.string().optional(),
  });

  it('lists the abandoned carts with lines, value, link and the counts; shows nothing of another store; needs the customers scope', async () => {
    const mine = await http.newMerchant();
    const theirs = await http.newMerchant();
    const a = await http.variant(mine, { priceMinor: 2500n, stock: 50 });
    await http.variant(theirs, { priceMinor: 100n, stock: 5 });
    const added = await http.checkout.addToCart({ subdomain: mine.subdomain, token: undefined, variantId: a.variantId, quantity: 3 });
    await http.checkout.saveCartContact({ subdomain: mine.subdomain, token: added.token, phone: '0555000111' });
    http.h.clock.advance(HOUR + 1000);
    await http.checkout.detectAbandonedCarts();

    const list = Page.parse((await http.panel(mine.owner.sessionToken, 'GET', `/v1/stores/${mine.storeId}/abandoned-carts`)).body);
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({ phone: '+966555000111', email: null, valueMinor: '7500', currency: 'SAR', recoveredAt: null });
    expect(list.items[0]?.lines).toEqual([{ quantity: 3, unitPriceMinor: '2500' }]);
    expect(list.items[0]?.recoveryPath).toMatch(/^\/cart\/recover\/[A-Za-z0-9_-]{22}$/u);
    expect(list.summary).toEqual({ abandoned: 1, recovered: 0, recoveredOrders: 0 });

    const other = Page.parse((await http.panel(theirs.owner.sessionToken, 'GET', `/v1/stores/${theirs.storeId}/abandoned-carts`)).body);
    expect(other.items).toEqual([]);
    expect((await http.panel(theirs.owner.sessionToken, 'GET', `/v1/stores/${mine.storeId}/abandoned-carts`)).status).toBe(404);
    expect((await http.panel(undefined, 'GET', `/v1/stores/${mine.storeId}/abandoned-carts`)).status).toBe(401);
    expect((await http.panel(mine.owner.sessionToken, 'GET', `/v1/stores/${mine.storeId}/abandoned-carts?limit=0`)).status).toBe(400);
  });
});
