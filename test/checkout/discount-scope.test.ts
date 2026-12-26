// DSC-4: a discount that covers some collections or some products works out on the lines it covers and no others.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '../../src/kernel/errors.ts';
import { createCustomersKit, type CustomersKit, type Shop } from '../customers/kit.ts';
import { seedDiscount } from './discount-kit.ts';

let kit: CustomersKit;
let shop: Shop;
let inCollection: { productId: string; variantId: string };
let outside: { productId: string; variantId: string };
let collectionId: string;
let n = 0;
const phone = (): string => `05140${String(20_000 + (n += 1))}`;

beforeAll(async () => {
  kit = await createCustomersKit();
  shop = await kit.newShop();
  inCollection = await kit.http.variant(shop.merchant, { priceMinor: 3000n, stock: 100 });
  outside = await kit.http.variant(shop.merchant, { priceMinor: 1000n, stock: 100 });
  collectionId = randomUUID();
  await kit.admin.query(`INSERT INTO catalog_collections (store_id, id, handle, status, title_en) VALUES ($1, $2, 'sale', 'active', 'Sale')`, [shop.merchant.storeId, collectionId]);
  await kit.admin.query('INSERT INTO catalog_collection_products (store_id, collection_id, product_id) VALUES ($1, $2, $3)', [shop.merchant.storeId, collectionId, inCollection.productId]);
});
afterAll(async () => {
  await kit.close();
});

const seed = (d: Parameters<typeof seedDiscount>[2]) => seedDiscount(kit.admin, shop.merchant.storeId, d);
const discountOf = async (orderId: string): Promise<string> => (await kit.admin.query<{ discount_minor: string }>('SELECT discount_minor::text FROM orders WHERE id = $1', [orderId])).rows[0]?.discount_minor ?? '';

async function placeBoth(coupon: string): Promise<string> {
  const placed = await kit.http.h.td.db.withStore(shop.merchant.storeId, async () => undefined).then(() =>
    kit.orders.placeOrder({
      storeId: shop.merchant.storeId,
      checkoutSession: randomUUID(),
      idempotencyKey: randomUUID(),
      ip: '203.0.113.7',
      channel: 'online_store',
      language: 'ar',
      customer: { name: 'سعد', phone: phone() },
      address: { city: 'الرياض', line1: 'شارع الملك فهد، مبنى 4' },
      request: {
        lines: [
          { variantId: inCollection.variantId, quantity: 1 },
          { variantId: outside.variantId, quantity: 2 },
        ],
        zoneId: shop.zoneId,
        paymentMethod: 'cod',
        couponCode: coupon,
      },
    }),
  );
  return placed.orderId;
}

describe('DSC-4: scope', () => {
  it('a percent on a collection counts only the products in it', async () => {
    await seed({ code: 'COLL10', kind: 'percent', percent: '10', scope: 'collections', scopeIds: [collectionId] });
    expect(await discountOf(await placeBoth('COLL10'))).toBe('300');
  });

  it('a fixed amount on a product stops at what that product costs', async () => {
    await seed({ code: 'PROD-BIG', kind: 'fixed', amountMinor: 99_999n, scope: 'products', scopeIds: [outside.productId] });
    expect(await discountOf(await placeBoth('PROD-BIG'))).toBe('2000');
  });

  it('buy X get Y counts only the covered units', async () => {
    await seed({ code: 'B2G1', kind: 'buy_x_get_y', buyQuantity: 1, getQuantity: 1, getPercent: '100', scope: 'products', scopeIds: [outside.productId] });
    // Two covered units at 10.00: one group, one free.
    expect(await discountOf(await placeBoth('B2G1'))).toBe('1000');
  });

  it('a floor is measured on the covered lines only', async () => {
    await seed({ code: 'FLOORCOLL', kind: 'percent', percent: '10', scope: 'collections', scopeIds: [collectionId], minSubtotalMinor: 3500n });
    await expect(placeBoth('FLOORCOLL')).rejects.toMatchObject({ code: 'checkout.coupon_min_subtotal' });
  });

  it('a discount that covers nothing in the cart is refused as not applicable', async () => {
    const other = randomUUID();
    await seed({ code: 'NOTHING', kind: 'percent', percent: '10', scope: 'collections', scopeIds: [other] });
    const caught = await placeBoth('NOTHING').catch((e: unknown) => e);
    expect(caught instanceof AppError ? caught.code : 'accepted').toBe('checkout.coupon_not_applicable');
  });
});
