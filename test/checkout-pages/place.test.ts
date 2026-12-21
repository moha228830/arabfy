// Placing the order from the checkout page (spec 10.2): the whole path cart -> session -> order ->
// tracking page, a double submit that makes one order, a price the browser sends that is never read,
// and the refusals the shopper reads in their own language with what they typed still in the form.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCoupon } from '../checkout/kit.ts';
import { freshIp, freshPhone } from '../orders/kit.ts';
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

async function open(target: Shop, quantity = 1): Promise<{ readonly path: string; readonly key: string }> {
  const path = await kit.checkout(target, await kit.cart(target, quantity));
  return { path, key: keyOf((await kit.get(CHECKOUT_HOST, path)).body) };
}

async function totalOf(orderCountBefore: number, target: Shop): Promise<string | undefined> {
  expect(await kit.orderCount(target)).toBe(orderCountBefore + 1);
  const r = await kit.rig.catalog.stores.td.admin.query<{ total_minor: string }>('SELECT total_minor::text FROM orders WHERE store_id = $1 ORDER BY number DESC LIMIT 1', [target.storeId]);
  return r.rows[0]?.total_minor;
}

describe('the happy path', () => {
  it('makes the order from the session, with the price the server reads, and shows the tracking page', async () => {
    const { path, key } = await open(shop, 2);
    const before = await kit.orderCount(shop);
    const reply = await kit.post(CHECKOUT_HOST, path, formFor(shop, key, { price: '1', total: '1', unit_price: '1', subtotal: '1', delivery: '0' }), { ip: freshIp() });
    expect(reply.statusCode).toBe(303);
    const location = String(reply.headers['location']);
    expect(location).toMatch(new RegExp(`^/o/${shop.subdomain}/[A-Za-z0-9_-]{22}$`, 'u'));
    // 2 x 45.00 + the zone's 10.00 fee; the browser's 1 is nowhere.
    expect(await totalOf(before, shop)).toBe('10000');

    const tracking = await kit.get(CHECKOUT_HOST, location, { 'accept-language': 'en' });
    expect(tracking.statusCode).toBe(200);
    expect(tracking.body).toContain('Shirt');
    expect(tracking.body).toContain('100.00');
    expect(tracking.body).toContain('Riyadh');
    expect(tracking.body).not.toContain('Secret Street');
  });

  it('empties the cart: the store host sees nothing left to check out', async () => {
    const cart = await kit.cart(shop);
    const path = await kit.checkout(shop, cart);
    const key = keyOf((await kit.get(CHECKOUT_HOST, path)).body);
    expect((await kit.post(CHECKOUT_HOST, path, formFor(shop, key))).statusCode).toBe(303);
    const again = await kit.post(shop.host, '/checkout', {}, { headers: { cookie: `__Host-cart=${cart}` } });
    expect(again.headers['location']).toBe('/cart');
  });

  it('takes the key from the Idempotency-Key header when it is sent, and from the hidden field otherwise', async () => {
    const { path } = await open(shop);
    const body = formFor(shop, '');
    const { idempotency_key: _unused, ...withoutField } = body;
    const neither = await kit.post(CHECKOUT_HOST, path, withoutField);
    expect(neither.statusCode).toBe(400);
    expect(neither.body).toContain('Idempotency');
    const header = await kit.post(CHECKOUT_HOST, path, withoutField, { headers: { 'idempotency-key': 'header-key-0123456789' } });
    expect(header.statusCode).toBe(303);
  });

  it('shows the payment instructions the merchant wrote after a manual payment, and only then', async () => {
    const manual = await kit.shop({ manual: 'حوّل إلى الحساب 123 ثم أرسل الإيصال' });
    const { path, key } = await open(manual);
    const page = await kit.get(CHECKOUT_HOST, path);
    expect(page.body).toContain('name="pick_method" value="manual"');
    const reply = await kit.post(CHECKOUT_HOST, path, formFor(manual, key, { payment_method: 'manual' }));
    expect(reply.statusCode).toBe(303);
    const tracking = await kit.get(CHECKOUT_HOST, String(reply.headers['location']));
    expect(tracking.body).toContain('حوّل إلى الحساب 123');
    // A store with no instructions offers cash on delivery only, and refuses a manual order.
    const plain = await open(shop);
    expect((await kit.get(CHECKOUT_HOST, plain.path)).body).not.toContain('name="pick_method" value="manual"');
    const refused = await kit.post(CHECKOUT_HOST, plain.path, formFor(shop, plain.key, { payment_method: 'manual' }));
    expect(refused.statusCode).toBe(400);
  });
});

async function trackingOf(target: Shop, suffix: string): Promise<string> {
  const { path, key } = await open(target);
  const reply = await kit.post(CHECKOUT_HOST, path, formFor(target, key, { payment_method: 'manual' }));
  expect(reply.statusCode).toBe(303);
  return (await kit.get(CHECKOUT_HOST, `${String(reply.headers['location'])}${suffix}`)).body;
}

describe('manual payment instructions in two languages (audit round 5)', () => {
  it('shows each language its own words', async () => {
    const both = await kit.shop({ manual: 'حوّل إلى الحساب 123', manualEn: 'Transfer to account 456' });
    const english = await trackingOf(both, '?lang=en');
    expect(english).toContain('Transfer to account 456');
    expect(english).not.toContain('حوّل إلى الحساب 123');
    const arabic = await trackingOf(both, '?lang=ar');
    expect(arabic).toContain('حوّل إلى الحساب 123');
    expect(arabic).not.toContain('Transfer to account 456');
  });

  it('falls back to the other language when one is left empty, and offers manual payment with either', async () => {
    const arabicOnly = await kit.shop({ manual: 'حوّل إلى الحساب 123' });
    expect(await trackingOf(arabicOnly, '?lang=en')).toContain('حوّل إلى الحساب 123');
    const englishOnly = await kit.shop({ manualEn: 'Transfer to account 456' });
    const { path } = await open(englishOnly);
    expect((await kit.get(CHECKOUT_HOST, path)).body).toContain('name="pick_method" value="manual"');
    expect(await trackingOf(englishOnly, '?lang=ar')).toContain('Transfer to account 456');
  });
});

describe('a double submit', () => {
  it('makes one order and answers the second submit with the same redirect', async () => {
    const { path, key } = await open(shop);
    const before = await kit.orderCount(shop);
    const body = formFor(shop, key);
    const [first, second] = await Promise.all([kit.post(CHECKOUT_HOST, path, body, { ip: '10.9.9.9' }), kit.post(CHECKOUT_HOST, path, body, { ip: '10.9.9.9' })]);
    expect([first.statusCode, second.statusCode]).toEqual([303, 303]);
    expect(first.headers['location']).toBe(second.headers['location']);
    const third = await kit.post(CHECKOUT_HOST, path, body, { ip: '10.9.9.9' });
    expect(third.headers['location']).toBe(first.headers['location']);
    expect(await kit.orderCount(shop)).toBe(before + 1);
  });

  it('answers the same key with a different order with 422, and makes no order', async () => {
    const { path, key } = await open(shop);
    const first = await kit.post(CHECKOUT_HOST, path, formFor(shop, key, { phone: freshPhone() }));
    expect(first.statusCode).toBe(303);
    const before = await kit.orderCount(shop);
    const changed = await kit.post(CHECKOUT_HOST, path, formFor(shop, key, { phone: freshPhone(), name: 'غيره' }));
    expect(changed.statusCode).toBe(422);
    expect(await kit.orderCount(shop)).toBe(before);
  });
});

describe('the refusals', () => {
  it('re-renders with the message in Arabic, the typed values kept, and lets the shopper try again with the same key', async () => {
    const { path, key } = await open(shop);
    const bad = await kit.post(CHECKOUT_HOST, path, formFor(shop, key, { phone: '123', name: 'منى' }));
    expect(bad.statusCode).toBe(400);
    expect(bad.body).toContain('رقم الجوال غير صالح');
    expect(bad.body).toContain('value="منى"');
    expect(bad.body).toContain(`value="${key}"`);
    expect(bad.body).toContain('dir="rtl"');
    const before = await kit.orderCount(shop);
    const fixed = await kit.post(CHECKOUT_HOST, path, formFor(shop, key, { phone: freshPhone(), name: 'منى' }));
    expect(fixed.statusCode).toBe(303);
    expect(await kit.orderCount(shop)).toBe(before + 1);
  });

  it('says it in English when the browser asks for English, and escapes what was typed', async () => {
    const { path, key } = await open(shop);
    const bad = await kit.post(CHECKOUT_HOST, path, formFor(shop, key, { phone: '123', name: '"><b>x</b>' }), { headers: { 'accept-language': 'en' } });
    expect(bad.body).toContain('The phone number is not valid');
    expect(bad.body).not.toContain('<b>x</b>');
    expect(bad.body).toContain('&lt;b&gt;x&lt;/b&gt;');
  });

  it('refuses a coupon the store does not have, with the coupon message', async () => {
    const { path, key } = await open(shop);
    const bad = await kit.post(CHECKOUT_HOST, path, formFor(shop, key, { coupon: 'NOPE' }));
    expect(bad.statusCode).toBe(400);
    expect(bad.body).toContain('كود الخصم غير صحيح');
  });

  it('applies a coupon the store has, and the discount is the server\'s', async () => {
    await seedCoupon(kit.rig, shop, { code: 'TEN', kind: 'percent', percent: '10' });
    const { path, key } = await open(shop, 2);
    const before = await kit.orderCount(shop);
    expect((await kit.post(CHECKOUT_HOST, path, formFor(shop, key, { coupon: 'ten', discount: '9999' }))).statusCode).toBe(303);
    // 90.00 - 9.00 + 10.00 delivery
    expect(await totalOf(before, shop)).toBe('9100');
  });

  it('says so when the store has no delivery zone, on the page and on a post', async () => {
    const closed = await kit.shop({ zones: false });
    const path = await kit.checkout(closed, await kit.cart(closed));
    const key = 'a-key-the-form-never-had-0123';
    const page = await kit.get(CHECKOUT_HOST, path);
    expect(page.body).toContain('لم يحدّد مناطق توصيل');
    expect(page.body).not.toContain('<form');
    const reply = await kit.post(CHECKOUT_HOST, path, formFor(closed, key));
    expect(reply.statusCode).toBe(400);
    expect(reply.body).toContain('لم يحدّد مناطق توصيل');
  });

  it('refuses a zone that is not the store\'s', async () => {
    const { path, key } = await open(shop);
    const other = await kit.shop();
    const reply = await kit.post(CHECKOUT_HOST, path, formFor(shop, key, { zone_id: other.zoneId }));
    expect(reply.statusCode).toBe(400);
    expect(reply.body).toContain('منطقة التوصيل غير موجودة');
  });

  it('tells the shopper a product sold out, and keeps the session for another try', async () => {
    // The cart holds a line to the stock it sees, so the refusal is the race: another shopper buys one while this one reads the page.
    const scarce = await kit.shop({ stock: 2 });
    const { path, key } = await open(scarce, 2);
    const rival = await open(scarce, 1);
    expect((await kit.post(CHECKOUT_HOST, rival.path, formFor(scarce, rival.key))).statusCode).toBe(303);
    const reply = await kit.post(CHECKOUT_HOST, path, formFor(scarce, key));
    expect(reply.statusCode).toBe(409);
    expect(reply.body).toContain('نفد أحد المنتجات');
    expect(await kit.orderCount(scarce)).toBe(1);
    expect((await kit.get(CHECKOUT_HOST, path)).statusCode).toBe(200);
  });

  it('judges a post by Sec-Fetch-Site when the browser sends it: its own origin passes even as Origin: null (no-referrer), another site never', async () => {
    const same = await open(shop);
    const ok = await kit.post(CHECKOUT_HOST, same.path, formFor(shop, same.key), { headers: { origin: 'null', 'sec-fetch-site': 'same-origin' } });
    expect(ok.statusCode).toBe(303);
    const other = await open(shop);
    for (const site of ['cross-site', 'same-site', 'none']) {
      const refused = await kit.post(CHECKOUT_HOST, other.path, formFor(shop, other.key), { headers: { origin: 'null', 'sec-fetch-site': site } });
      expect(refused.statusCode, site).toBe(403);
    }
  });

  it('refuses a form posted from another site', async () => {
    const { path, key } = await open(shop);
    const reply = await kit.post(CHECKOUT_HOST, path, formFor(shop, key), { headers: { origin: 'http://shopa.stores.localhost' } });
    expect(reply.statusCode).toBe(403);
  });
});
