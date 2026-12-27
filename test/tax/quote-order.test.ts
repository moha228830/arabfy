// TAX-8 and TAX-10 (spec 18.8): the total the checkout page shows is the total of the order it places, with and without tax in
// the price, for an exempt product and for a store that is not registered; the page and the tracking page carry the tax line.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshIp } from '../orders/kit.ts';
import { CHECKOUT_HOST, formFor, keyOf, seenTotalOf, startPages, type Pages, type Shop } from '../checkout-pages/kit.ts';

let kit: Pages;
const NUMBER = '300000000000003';

beforeAll(async () => {
  kit = await startPages();
});
afterAll(async () => {
  await kit.close();
});

async function taxed(options: { readonly inclusive: boolean; readonly registered?: boolean; readonly exempt?: boolean }): Promise<Shop> {
  const shop = await kit.shop();
  const admin = kit.rig.catalog.stores.td.admin;
  await admin.query(
    `INSERT INTO store_tax_settings (store_id, registered, country, tax_number, rate, prices_include_tax, seller_name_ar, seller_address_ar)
     VALUES ($1, $2, 'SA', $3, '15', $4, 'متجر الاختبار', 'الرياض')`,
    [shop.storeId, options.registered ?? true, options.registered === false ? '' : NUMBER, options.inclusive],
  );
  if (options.exempt === true) await admin.query('INSERT INTO product_tax_classes (store_id, product_id, tax_class) VALUES ($1, $2, $3)', [shop.storeId, shop.variant.productId, 'exempt']);
  return shop;
}

async function placeFromPage(shop: Shop, lang = 'en'): Promise<{ readonly page: string; readonly seen: string; readonly order: Record<string, string>; readonly tracking: string }> {
  const path = await kit.checkout(shop, await kit.cart(shop));
  const page = (await kit.get(CHECKOUT_HOST, path, { 'accept-language': lang })).body;
  const reply = await kit.post(CHECKOUT_HOST, path, formFor(shop, keyOf(page), { seen_total: seenTotalOf(page) }), { ip: freshIp() });
  expect(reply.statusCode).toBe(303);
  const r = await kit.rig.catalog.stores.td.admin.query<Record<string, string>>('SELECT total_minor::text, tax_minor::text, tax_added_minor::text FROM orders WHERE store_id = $1 ORDER BY number DESC LIMIT 1', [shop.storeId]);
  const tracking = (await kit.get(CHECKOUT_HOST, String(reply.headers['location']), { 'accept-language': lang })).body;
  return { page, seen: seenTotalOf(page), order: r.rows[0] ?? {}, tracking };
}

describe('the page total is the order total', () => {
  it('prices that include tax: 45.00 + 10.00 fee = 55.00, of which 7.17 is tax', async () => {
    const out = await placeFromPage(await taxed({ inclusive: true }));
    expect(out.seen).toBe('5500');
    expect(out.order['total_minor']).toBe('5500');
    expect(out.order['tax_minor']).toBe('717');
    expect(out.order['tax_added_minor']).toBe('0');
    expect(out.page).toContain('VAT included');
    expect(out.page).toContain('15%');
    expect(out.tracking).toContain('VAT included');
  });

  it('prices without tax: the tax is added, 55.00 + 8.25 = 63.25', async () => {
    const out = await placeFromPage(await taxed({ inclusive: false }));
    expect(out.seen).toBe('6325');
    expect(out.order['total_minor']).toBe('6325');
    expect(out.order['tax_added_minor']).toBe('825');
    expect(out.page).toContain('8.25');
    expect(out.tracking).toContain('8.25');
  });

  it('shows the line in Arabic when the shopper reads Arabic', async () => {
    const out = await placeFromPage(await taxed({ inclusive: false }), 'ar');
    expect(out.page).toContain('ضريبة القيمة المضافة');
    expect(out.tracking).toContain('ضريبة القيمة المضافة');
  });

  it('an exempt product carries no tax on the product, only on the fee', async () => {
    const out = await placeFromPage(await taxed({ inclusive: false, exempt: true }));
    expect(out.order['tax_added_minor']).toBe('150');
    expect(out.seen).toBe('5650');
    expect(out.order['total_minor']).toBe('5650');
  });

  it('a store that is not registered has no tax line and the plain total', async () => {
    const out = await placeFromPage(await taxed({ inclusive: true, registered: false }));
    expect(out.seen).toBe('5500');
    expect(out.order['tax_minor']).toBe('0');
    expect(out.page).not.toContain('VAT');
    expect(out.tracking).not.toContain('VAT');
  });

  it('a store with no settings row at all has no tax line', async () => {
    const out = await placeFromPage(await kit.shop());
    expect(out.order['tax_minor']).toBe('0');
    expect(out.page).not.toContain('VAT');
  });
});
