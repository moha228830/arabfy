// ABN-6: the cart page of each starter theme carries the form that leaves the shopper's phone (spec 18.6), and that form,
// posted as the page draws it, saves the phone on the shopper's cart: without it no cart could ever be counted as abandoned.
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedShopWithProduct, Shopper, startCartHarness } from './cart-kit.ts';
import type { Harness } from './storefront-kit.ts';

let h: Harness;

beforeAll(async () => {
  h = await startCartHarness();
});

afterAll(async () => {
  await h.close();
});

/** The fields of the first form posting to `action`, as a browser would send them (hidden fields included). */
function formFields(html: string, action: string): URLSearchParams {
  const form = new RegExp(`<form[^>]*action="${action}"[^>]*>([\\s\\S]*?)</form>`, 'u').exec(html);
  if (form === null) throw new Error(`no form posting to ${action}`);
  const fields = new URLSearchParams();
  for (const input of (form[1] ?? '').matchAll(/<input[^>]*>/gu)) {
    const name = /name="([^"]+)"/u.exec(input[0])?.[1];
    if (name !== undefined) fields.set(name, /value="([^"]*)"/u.exec(input[0])?.[1] ?? '');
  }
  return fields;
}

describe('ABN-6: the cart page asks for a phone to remind the shopper', () => {
  it('is in the cart section of every starter theme, as a cart_contact form with a phone field', async () => {
    for (const theme of ['base', 'restaurant', 'boutique']) {
      const cart = await readFile(new URL(`../../themes/${theme}/sections/main-cart.liquid`, import.meta.url), 'utf8');
      expect(cart, theme).toContain("{% form 'cart_contact' %}");
      expect(cart, theme).toMatch(/<input[^>]*name="phone"[^>]*type="tel"|<input[^>]*type="tel"[^>]*name="phone"/u);
    }
  });

  it('saves the phone typed into the form on the shopper’s cart', async () => {
    const shop = await seedShopWithProduct(h, 'cc-form');
    const shopper = new Shopper(h, shop.subdomain);
    await shopper.add(shop.variantId, 1);
    const page = await shopper.get('/cart');
    expect(page.statusCode).toBe(200);
    const fields = formFields(page.body, '/cart/contact');
    expect(fields.has('phone')).toBe(true);
    fields.set('phone', '33123456'); // the harness's stores are in QAR: a Qatari mobile
    const posted = await h.app.inject({
      method: 'POST',
      url: '/cart/contact',
      headers: { host: shopper.host, origin: `http://${shopper.host}`, 'content-type': 'application/x-www-form-urlencoded', cookie: shopper.cookieHeader ?? '' },
      payload: fields.toString(),
    });
    expect(posted.statusCode, posted.body).toBe(303);
    expect(posted.headers['location']).toMatch(/^\/cart/u);
    const saved = await h.td.admin.query<{ phone: string | null }>('SELECT phone FROM carts WHERE store_id = $1', [shop.storeId]);
    expect(saved.rows.map((r) => r.phone)).toEqual(['+97433123456']);
  });
});
