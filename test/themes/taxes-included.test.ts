// A theme can tell whether the prices of the shop already hold the tax (spec 18.8): `shop.taxes_included` and `cart.taxes_included`,
// true only for a store that is registered for tax with prices that include it; false for one that is not registered, and for exclusive
// prices. The theme prints «شامل الضريبة» from it. There is no `cart.total_tax`: delivery is not known on the cart page.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { baseThemeFiles, startHarness, storeHost, type Harness } from './storefront-kit.ts';

let h: Harness;

const SECTION = `<p class="tax">{% if shop.taxes_included %}شامل الضريبة{% else %}بدون ضريبة مضمّنة{% endif %}|{% if cart.taxes_included %}cart-incl{% else %}cart-excl{% endif %}</p>
{% schema %}{"name":"Tax","settings":[]}{% endschema %}`;

async function files(): Promise<Record<string, string>> {
  return {
    ...(await baseThemeFiles()),
    'sections/taxline.liquid': SECTION,
    'templates/index.json': JSON.stringify({ sections: { main: { type: 'taxline', settings: {} } }, order: ['main'] }),
  };
}

async function shopWith(name: string, tax: { readonly registered: boolean; readonly inclusive: boolean } | undefined): Promise<string> {
  const store = await h.seedLiveStore(name, { files: await files() });
  if (tax !== undefined) {
    await h.td.admin.query(
      `INSERT INTO store_tax_settings (store_id, registered, country, tax_number, rate, prices_include_tax, seller_name_ar, seller_address_ar)
       VALUES ($1, $2, 'SA', $3, '15', $4, 'متجر', 'الرياض')`,
      [store.id, tax.registered, tax.registered ? '300000000000003' : '', tax.inclusive],
    );
  }
  return name;
}

beforeAll(async () => {
  h = await startHarness();
});
afterAll(async () => {
  await h.close();
});

describe('taxes_included', () => {
  it('is true for a registered store whose prices include the tax, in the shop and in the cart, and the theme prints it', async () => {
    const res = await h.get(storeHost(await shopWith('tax-incl', { registered: true, inclusive: true })), '/');
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('شامل الضريبة|cart-incl');
  });

  it('is false when the prices do not include the tax', async () => {
    const res = await h.get(storeHost(await shopWith('tax-excl', { registered: true, inclusive: false })), '/');
    expect(res.body).toContain('بدون ضريبة مضمّنة|cart-excl');
  });

  it('is false for a store that is not registered, and for one that never saved tax settings', async () => {
    const off = await h.get(storeHost(await shopWith('tax-off', { registered: false, inclusive: true })), '/');
    expect(off.body).toContain('بدون ضريبة مضمّنة|cart-excl');
    const none = await h.get(storeHost(await shopWith('tax-none', undefined)), '/');
    expect(none.body).toContain('بدون ضريبة مضمّنة|cart-excl');
  });

  it('a page kept for the store changes when its tax settings do (the revision moves with them)', async () => {
    const name = await shopWith('tax-moves', { registered: true, inclusive: true });
    expect((await h.get(storeHost(name), '/')).body).toContain('شامل الضريبة|cart-incl');
    await h.td.admin.query("UPDATE store_tax_settings SET prices_include_tax = false WHERE store_id = (SELECT id FROM stores WHERE subdomain = $1)", [name]);
    expect((await h.get(storeHost(name), '/')).body).toContain('بدون ضريبة مضمّنة|cart-excl');
  });

  it('never gives a theme a total_tax on the cart', async () => {
    const res = await h.get(storeHost(await shopWith('tax-nototal', { registered: true, inclusive: true })), '/');
    expect(res.body).not.toContain('total_tax');
  });
});
