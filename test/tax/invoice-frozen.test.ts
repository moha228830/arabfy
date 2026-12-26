// INV-3: an invoice is its own frozen copy: a later product rename, a change of the store's seller, and the erasure of the shopper
// (spec 18.6, CUS-6) leave it as it was issued.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTaxKit, type TaxKit } from './kit.ts';

let kit: TaxKit;
beforeAll(async () => {
  kit = await createTaxKit();
});
afterAll(async () => {
  await kit.close();
});

describe('INV-3: the frozen copy', () => {
  it('survives a rename of the product and a new seller name in the settings', async () => {
    const shop = await kit.newShop({ registered: true });
    const placed = await kit.place(shop);
    await kit.pay(shop, placed.orderId);
    const before = (await kit.tax.documentsOfOrder(shop.merchant.actor, placed.orderId)).invoice;
    await kit.admin.query("UPDATE catalog_products SET title_ar = 'اسم جديد', title_en = 'New name' WHERE id = $1", [shop.productId]);
    const settings = await kit.tax.settings(shop.merchant.actor);
    await kit.tax.saveSettings(shop.merchant.actor, { ...settings, sellerNameAr: 'اسم تاجر آخر', rate: '5' });
    const after = (await kit.tax.documentsOfOrder(shop.merchant.actor, placed.orderId)).invoice;
    expect(after).toEqual(before);
    expect(after?.lines[0]?.titleAr).not.toBe('اسم جديد');
    expect(after?.seller.nameAr).toBe('مؤسسة النور للتجارة');
    expect(after?.rate).toBe('15');
  });

  it('survives the erasure of the shopper: the order and the customer are wiped, the invoice keeps its buyer', async () => {
    const shop = await kit.newShop({ registered: true });
    const placed = await kit.place(shop);
    await kit.pay(shop, placed.orderId);
    const before = (await kit.tax.documentsOfOrder(shop.merchant.actor, placed.orderId)).invoice;
    const phone = (await kit.orders.getOrder(shop.merchant.actor, placed.orderId)).customer.phone;
    await kit.orders.eraseShopper(shop.merchant.actor, { phone });
    const order = await kit.orders.getOrder(shop.merchant.actor, placed.orderId);
    expect(order.customer.phone).toBe('+00000000');
    const after = (await kit.tax.documentsOfOrder(shop.merchant.actor, placed.orderId)).invoice;
    expect(after).toEqual(before);
    expect(after?.buyer).toMatchObject({ name: 'سعد العتيبي', phone });
    expect(after?.buyer.address).toContain('الرياض');
  });
});
