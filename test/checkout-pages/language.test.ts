// The checkout host follows the store's language (spec 10.4, 11.3): `?lang=` beats the browser's Accept-Language,
// the storefront's doors pass it on (the cart's return, the checkout page, the tracking page), and the checkout and
// tracking pages carry it on their own links and forms.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshPhone } from '../orders/kit.ts';
import { CHECKOUT_HOST, formFor, keyOf, startPages, type Pages, type Shop } from './kit.ts';

let kit: Pages;
let shop: Shop;

beforeAll(async () => {
  kit = await startPages();
  shop = await kit.shop();
});
afterAll(async () => {
  await kit.close();
});

const arabicBrowser = { 'accept-language': 'ar' };
const post = (host: string, path: string, fields: Record<string, string>, cookie?: string): ReturnType<Pages['post']> =>
  kit.post(host, path, fields, cookie === undefined ? {} : { headers: { cookie } });

describe('the storefront doors pass the page\'s language on', () => {
  it('POST /checkout with lang=en sends the browser to the checkout page in English', async () => {
    const token = await kit.cart(shop);
    const reply = await post(shop.host, '/checkout', { lang: 'en' }, `__Host-cart=${token}`);
    expect(reply.statusCode).toBe(303);
    expect(String(reply.headers['location'])).toMatch(/\/c\/[^?]+\?lang=en$/u);
  });

  it('keeps the plain address when the form named no language, or one the platform does not write', async () => {
    const token = await kit.cart(shop);
    for (const fields of [{}, { lang: 'fr' }, { lang: '' }]) {
      const reply = await post(shop.host, '/checkout', fields, `__Host-cart=${token}`);
      expect(String(reply.headers['location']), JSON.stringify(fields)).toMatch(/\/c\/[^?]+$/u);
    }
  });

  it('POST /cart/add comes back to the page with the language kept', async () => {
    const reply = await post(shop.host, '/cart/add', { id: shop.variant.variantId, quantity: '1', return_to: '/cart', lang: 'en' });
    expect(reply.statusCode).toBe(303);
    expect(reply.headers['location']).toBe('/cart?lang=en');
    const plain = await post(shop.host, '/cart/add', { id: shop.variant.variantId, quantity: '1', return_to: '/cart?x=1' });
    expect(plain.headers['location']).toBe('/cart?x=1');
    const withQuery = await post(shop.host, '/cart/add', { id: shop.variant.variantId, quantity: '1', return_to: '/cart?x=1', lang: 'en' });
    expect(withQuery.headers['location']).toBe('/cart?x=1&lang=en');
  });
});

describe('the checkout page', () => {
  it('is in the language asked with ?lang, whatever the browser says', async () => {
    const path = await kit.checkout(shop, await kit.cart(shop));
    const en = await kit.get(CHECKOUT_HOST, `${path.split('?')[0]}?lang=en`, arabicBrowser);
    expect(en.body).toContain('<html lang="en" dir="ltr">');
    const ar = await kit.get(CHECKOUT_HOST, `${path.split('?')[0]}?lang=ar`, { 'accept-language': 'en' });
    expect(ar.body).toContain('<html lang="ar" dir="rtl">');
    const browser = await kit.get(CHECKOUT_HOST, path.split('?')[0] ?? '', { 'accept-language': 'en' });
    expect(browser.body).toContain('<html lang="en" dir="ltr">');
  });

  it('carries the language on its choices, its form and its way back, and places the order into the tracking page in the same language', async () => {
    const base = (await kit.checkout(shop, await kit.cart(shop))).split('?')[0] ?? '';
    const page = await kit.get(CHECKOUT_HOST, `${base}?lang=en`, arabicBrowser);
    expect(page.body).toMatch(/href="[^"]*zone_id=[^"]*&amp;lang=en"|<strong aria-current/u);
    expect(page.body).toContain(`action="${base}?lang=en"`);
    expect(page.body).toMatch(/href="[^"]*\/cart\?lang=en"/u);
    const placed = await kit.post(CHECKOUT_HOST, `${base}?lang=en`, formFor(shop, keyOf(page.body), { phone: freshPhone() }), { headers: arabicBrowser });
    expect(placed.statusCode).toBe(303);
    const tracking = String(placed.headers['location']);
    expect(tracking).toMatch(/\/o\/[^/]+\/[^?]+\?lang=en$/u);
    const tracked = await kit.get(CHECKOUT_HOST, tracking, arabicBrowser);
    expect(tracked.body).toContain('<html lang="en" dir="ltr">');
    expect(tracked.body).toContain('href="/track/' + shop.subdomain + '?lang=en"');
  });

  it('shows a failed order in the page\'s language too', async () => {
    const base = (await kit.checkout(shop, await kit.cart(shop))).split('?')[0] ?? '';
    const page = await kit.get(CHECKOUT_HOST, `${base}?lang=en`, arabicBrowser);
    const refused = await kit.post(CHECKOUT_HOST, `${base}?lang=en`, formFor(shop, keyOf(page.body), { name: '' }), { headers: arabicBrowser });
    expect(refused.statusCode).toBeGreaterThanOrEqual(400);
    expect(refused.body).toContain('<html lang="en" dir="ltr">');
  });
});

describe('the lookup page', () => {
  it('follows ?lang and keeps it through its own form', async () => {
    const form = await kit.get(CHECKOUT_HOST, `/track/${shop.subdomain}?lang=en`, arabicBrowser);
    expect(form.body).toContain('<html lang="en" dir="ltr">');
    expect(form.body).toContain(`action="/track/${shop.subdomain}?lang=en"`);
    const miss = await kit.post(CHECKOUT_HOST, `/track/${shop.subdomain}?lang=en`, { number: '999999', phone: freshPhone() }, { headers: arabicBrowser });
    expect(miss.body).toContain('<html lang="en" dir="ltr">');
  });
});
