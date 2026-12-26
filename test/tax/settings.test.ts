// TAX-5: the tax settings a store may keep: the country follows the currency, the number has its country's shape, the defaults.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTaxKit, base, type TaxKit } from './kit.ts';

let kit: TaxKit;
beforeAll(async () => {
  kit = await createTaxKit();
});
afterAll(async () => {
  await kit.close();
});

const sa = { registered: true, country: 'SA', taxNumber: '300000000000003', rate: '15', pricesIncludeTax: true, taxShipping: true, taxCodFee: true, sellerNameAr: 'مؤسسة النور', sellerNameEn: '', sellerAddressAr: 'الرياض', sellerAddressEn: '' };
const eg = { ...sa, country: 'EG', taxNumber: '123456789', rate: '14' };

describe('TAX-5: the settings', () => {
  it('a store that never saved anything is not registered, with the defaults of its country', async () => {
    const saudi = await kit.newShop();
    const egypt = await kit.newShop({ currency: 'EGP' });
    expect((await kit.panel(saudi, 'GET', `${base(saudi)}/tax/settings`)).body).toMatchObject({ registered: false, country: 'SA', rate: '15', pricesIncludeTax: true });
    expect((await kit.panel(egypt, 'GET', `${base(egypt)}/tax/settings`)).body).toMatchObject({ registered: false, country: 'EG', rate: '14' });
  });

  it('saves and reads back a Saudi and an Egyptian registration', async () => {
    const saudi = await kit.newShop();
    const egypt = await kit.newShop({ currency: 'EGP' });
    expect((await kit.panel(saudi, 'PUT', `${base(saudi)}/tax/settings`, sa)).status).toBe(200);
    expect((await kit.panel(saudi, 'GET', `${base(saudi)}/tax/settings`)).body).toMatchObject({ registered: true, taxNumber: '300000000000003' });
    expect((await kit.panel(egypt, 'PUT', `${base(egypt)}/tax/settings`, eg)).status).toBe(200);
  });

  it('refuses a number of the wrong shape, a number of another country, and a seller without a name', async () => {
    const saudi = await kit.newShop();
    const put = (body: object) => kit.panel(saudi, 'PUT', `${base(saudi)}/tax/settings`, body);
    expect((await put({ ...sa, taxNumber: '200000000000003' })).body).toMatchObject({ code: 'tax.number_invalid' });
    expect((await put({ ...sa, taxNumber: '30000000000003' })).body).toMatchObject({ code: 'tax.number_invalid' });
    // The country of a registered store is its currency's, whatever the client sent: an Egyptian number is not a Saudi one.
    expect((await put(eg)).body).toMatchObject({ code: 'tax.number_invalid' });
    expect((await put({ ...sa, sellerNameAr: ' ' })).body).toMatchObject({ code: 'tax.seller_required' });
    expect((await put({ ...sa, rate: '101' })).body).toMatchObject({ code: 'tax.rate_invalid' });
    expect((await put({ ...sa, rate: '1.234' })).body).toMatchObject({ code: 'tax.rate_invalid' });
    expect((await put({ ...sa, surprise: 1 })).status).toBe(400);
    expect((await kit.panel(saudi, 'GET', `${base(saudi)}/tax/settings`)).body).toMatchObject({ registered: false });
  });

  it('refuses registration in a currency tax is not charged in', async () => {
    const shop = await kit.newShop();
    await kit.admin.query("UPDATE stores SET currency = 'KWD' WHERE id = $1", [shop.merchant.storeId]);
    await kit.admin.query("UPDATE store_profile SET currency = 'KWD' WHERE store_id = $1", [shop.merchant.storeId]);
    expect((await kit.panel(shop, 'PUT', `${base(shop)}/tax/settings`, sa)).body).toMatchObject({ code: 'tax.currency_unsupported' });
  });

  it('the database refuses a registered store without a number even when the code is bypassed', async () => {
    const shop = await kit.newShop();
    await expect(kit.admin.query("INSERT INTO store_tax_settings (store_id, registered, country, seller_name_ar, seller_address_ar) VALUES ($1, true, 'SA', 'x', 'y')", [shop.merchant.storeId])).rejects.toThrow(/store_tax_settings_registered_check/u);
  });
});
