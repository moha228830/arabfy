// Audit round 5 (item 5): 50 of a product were added to the cart and the checkout page showed the total of 50, to be refused
// only on «أكّد الطلب». The cart holds a line to what an order may hold, so the page's total is the total of what can be bought.
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CHECKOUT_HOST, seenTotalOf, startPages, type Pages } from './kit.ts';

const CartJson = z.object({ cart: z.object({ lines: z.array(z.object({ quantity: z.number() })), notices: z.array(z.object({ code: z.string(), message: z.string() })) }) });

let kit: Pages;

beforeAll(async () => {
  kit = await startPages();
});
afterAll(async () => {
  await kit.close();
});

describe('a quantity above the per-line cap', () => {
  it('is brought down to the cap in the cart, and the checkout page totals what an order may hold', async () => {
    const shop = await kit.shop({ stock: 100 });
    const token = await kit.cart(shop, 50);
    // The cart page reads the cart once (it says so), then the checkout starts from it.
    const path = await kit.checkout(shop, token);
    const page = await kit.get(CHECKOUT_HOST, path);
    expect(page.statusCode).toBe(200);
    // 10 at 4500 and the zone's fee of 1000, not 50 at 4500.
    expect(seenTotalOf(page.body)).toBe('46000');
  });

  it('is said in the cart page after the redirect, in the theme\'s words, once', async () => {
    const shop = await kit.shop({ stock: 100 });
    const added = await kit.post(shop.host, '/cart/add', { id: shop.variant.variantId, quantity: '50' });
    expect(added.statusCode).toBe(303);
    const cookie = String(added.headers['set-cookie']).split(';')[0] ?? '';
    const json = await kit.get(shop.host, '/cart.json', { cookie, accept: 'application/json', 'accept-language': 'ar' });
    const body = CartJson.parse(JSON.parse(json.body));
    expect(body.cart.lines[0]?.quantity).toBe(10);
    expect(body.cart.notices.map((n) => n.code)).toEqual(['checkout.cart_quantity_capped']);
    expect(body.cart.notices[0]?.message).toContain('خُفّضت');
  });
});
