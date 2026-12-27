// RPT-6 (spec 18.10): per product, variant, collection (of the product when the order was counted first) and discount code, per
// carrier, new and returning customers and the top customers, whose names are read at read time («عميل محذوف» once erased).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createReportKit, type ReportKit, type TaxShop } from './kit.ts';

let kit: ReportKit;
beforeAll(async () => {
  kit = await createReportKit();
});
afterAll(async () => {
  await kit.close();
});

async function collection(shop: TaxShop, title: string, productId: string): Promise<string> {
  const id = randomUUID();
  await kit.admin.query('INSERT INTO catalog_collections (store_id, id, title_ar, title_en, handle) VALUES ($1, $2, $3, $3, $4)', [shop.merchant.storeId, id, title, `c-${id.slice(0, 8)}`]);
  await kit.admin.query('INSERT INTO catalog_collection_products (store_id, collection_id, product_id, position) VALUES ($1, $2, $3, 0)', [shop.merchant.storeId, id, productId]);
  return id;
}

describe('the breakdowns', () => {
  it('per product, variant, collection and code', async () => {
    const shop = await kit.newShop({ priceMinor: 10000n });
    const other = await kit.addVariant(shop, 5000n);
    await kit.admin.query("INSERT INTO coupons (store_id, id, code, kind, percent) VALUES ($1, gen_random_uuid(), 'TEN', 'percent', '10')", [shop.merchant.storeId]);
    const collectionId = await collection(shop, 'Summer', shop.productId);
    kit.at('2030-04-10T09:00:00Z');
    const placed = await kit.place(shop, { lines: [{ variantId: shop.variantId, quantity: 2 }, { variantId: other.variantId, quantity: 1 }], coupon: 'TEN' });
    await kit.pay(shop, placed.orderId);
    await kit.settle();
    // the product leaves the collection after the order was counted: the report keeps the collection it was sold in
    await kit.admin.query('DELETE FROM catalog_collection_products WHERE store_id = $1', [shop.merchant.storeId]);
    const order = await kit.orders.getOrder(shop.merchant.actor, placed.orderId);
    await kit.orders.refundOrder(shop.merchant.actor, placed.orderId, { lines: [{ lineId: order.lines.find((l) => l.variantId === shop.variantId)?.id ?? '', quantity: 1 }] });

    const products = await kit.report(shop, 'products', '2030-04-01', '2030-04-30');
    expect(products.rows.map((r) => [r['id'], r['units'], r['gross'], r['discounts'], r['refunded'], r['net']])).toEqual([
      [shop.productId, '2', '20000', '2000', '10000', '8000'],
      [other.productId, '1', '5000', '500', '0', '4500'],
    ]);
    const variants = await kit.report(shop, 'variants', '2030-04-01', '2030-04-30');
    expect(variants.rows.map((r) => [r['id'], r['net']])).toEqual([[shop.variantId, '8000'], [other.variantId, '4500']]);
    const collections = await kit.report(shop, 'collections', '2030-04-01', '2030-04-30', { lang: 'en' });
    expect(collections.rows).toEqual([expect.objectContaining({ id: collectionId, name: 'Summer', units: '2', gross: '20000', net: '8000' })]);
    const codes = await kit.report(shop, 'discounts', '2030-04-01', '2030-04-30');
    expect(codes.rows).toEqual([expect.objectContaining({ name: 'TEN', orders: '1', discounts: '2500' })]);
  });

  it('per carrier: parcels, cash collected and settled', async () => {
    const shop = await kit.newShop({ priceMinor: 10000n, deliveryMinor: 1000n });
    kit.at('2030-05-10T09:00:00Z');
    const placed = await kit.place(shop);
    await kit.pay(shop, placed.orderId);
    await kit.admin.query("UPDATE shipments SET carrier_app = 'smsa' WHERE order_id = $1", [placed.orderId]);
    const owed = await kit.orders.carrierSettlements(shop.merchant.actor);
    const carrier = owed.carriers[0];
    await kit.orders.recordSettlement(shop.merchant.actor, { carrierApp: carrier?.carrierApp ?? '', amountMinor: carrier?.owedMinor ?? '', settledOn: '2030-05-10', shipmentIds: carrier?.parcels.map((p) => p.shipmentId) ?? [] });
    const view = await kit.report(shop, 'carriers', '2030-05-01', '2030-05-31');
    expect(view.rows).toEqual([expect.objectContaining({ carrier: carrier?.carrierApp, parcels: '1', cod_collected: '11000', settled: '11000' })]);
  });

  it('new and returning customers, the top ones by name, and an erased one without', async () => {
    const shop = await kit.newShop({ priceMinor: 10000n });
    kit.at('2030-06-01T09:00:00Z');
    const big = '+966501112221';
    await kit.place(shop, { phone: big, quantity: 3 });
    await kit.place(shop, { phone: '+966501112222' });
    kit.at('2030-06-02T09:00:00Z');
    await kit.place(shop, { phone: big });
    const view = await kit.report(shop, 'customers', '2030-06-01', '2030-06-02');
    expect(view.rows.map((r) => [r['period'], r['new_orders'], r['returning_orders']])).toEqual([['2030-06-01', '2', '0'], ['2030-06-02', '0', '1']]);
    const top = await kit.report(shop, 'top-customers', '2030-06-01', '2030-06-02', { lang: 'en' });
    expect(top.rows.map((r) => [r['name'], r['orders'], r['total']])).toEqual([['سعد العتيبي', '2', '40000'], ['سعد العتيبي', '1', '10000']]);
    // the top customers are of all time, whatever range is asked
    expect((await kit.report(shop, 'top-customers', '2031-01-01', '2031-01-02', { lang: 'en' })).rows).toEqual(top.rows);
    await kit.orders.eraseShopper(shop.merchant.actor, { phone: big });
    const after = await kit.report(shop, 'top-customers', '2030-06-01', '2030-06-02', { lang: 'ar' });
    expect(after.rows[0]).toMatchObject({ name: 'عميل محذوف', total: '40000' });
  });
});
