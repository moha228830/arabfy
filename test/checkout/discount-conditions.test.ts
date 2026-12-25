// DSC-3: the conditions of a discount accept and refuse a shopper's order with the right code: the floor on the
// subtotal and on the quantity, first order only, a customer segment, the dates, a limit for one customer.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '../../src/kernel/errors.ts';
import { createCustomersKit, type CustomersKit, type Shop } from '../customers/kit.ts';
import { customerUsed, seedDiscount, usedCount, type DiscountSeed } from './discount-kit.ts';

let kit: CustomersKit;
let shop: Shop;
let phoneCounter = 0;
const phone = (): string => `05130${String(10_000 + (phoneCounter += 1))}`;

beforeAll(async () => {
  kit = await createCustomersKit();
  shop = await kit.newShop();
});
afterAll(async () => {
  await kit.close();
});

const seed = (d: DiscountSeed): Promise<string> => seedDiscount(kit.admin, shop.merchant.storeId, d);
const DAY = 24 * 3_600_000;

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppError) return error.code;
    throw error;
  }
  return 'accepted';
}
const order = (coupon: string, over: { phone?: string; quantity?: number } = {}) => kit.place(shop, { phone: over.phone ?? phone(), coupon, ...(over.quantity === undefined ? {} : { quantity: over.quantity }) });
const discountOf = async (orderId: string): Promise<string> => (await kit.admin.query<{ discount_minor: string }>('SELECT discount_minor::text FROM orders WHERE id = $1', [orderId])).rows[0]?.discount_minor ?? '';

describe('DSC-3: conditions', () => {
  it('a floor on the subtotal: refused below it, accepted at it', async () => {
    await seed({ code: 'FLOOR', kind: 'fixed', amountMinor: 100n, minSubtotalMinor: 2000n });
    expect(await codeOf(order('FLOOR', { quantity: 1 }))).toBe('checkout.coupon_min_subtotal');
    const ok = await order('FLOOR', { quantity: 2 });
    expect(await discountOf(ok.orderId)).toBe('100');
  });

  it('a floor on the quantity', async () => {
    await seed({ code: 'THREE', kind: 'percent', percent: '10', minQuantity: 3 });
    expect(await codeOf(order('THREE', { quantity: 2 }))).toBe('checkout.coupon_min_quantity');
    expect(await discountOf((await order('THREE', { quantity: 3 })).orderId)).toBe('300');
  });

  it('dates: not yet, and over', async () => {
    const now = kit.http.h.clock.now();
    await seed({ code: 'LATER', kind: 'percent', percent: '10', startsAt: new Date(now.getTime() + DAY) });
    await seed({ code: 'GONE', kind: 'percent', percent: '10', expiresAt: new Date(now.getTime() - 1) });
    expect(await codeOf(order('LATER'))).toBe('checkout.coupon_not_started');
    expect(await codeOf(order('GONE'))).toBe('checkout.coupon_expired');
    await seed({ code: 'NOW', kind: 'percent', percent: '10', startsAt: new Date(now.getTime() - DAY), expiresAt: new Date(now.getTime() + DAY) });
    expect(await codeOf(order('NOW'))).toBe('accepted');
  });

  it('switched off is as good as unknown', async () => {
    await seed({ code: 'OFF', kind: 'percent', percent: '10', active: false });
    expect(await codeOf(order('OFF'))).toBe('checkout.coupon_unknown');
  });

  it('first order only: a customer with an order already is refused, a new one is not', async () => {
    await seed({ code: 'WELCOME', kind: 'percent', percent: '20', firstOrderOnly: true });
    const old = phone();
    await kit.place(shop, { phone: old });
    expect(await codeOf(order('WELCOME', { phone: old }))).toBe('checkout.coupon_first_order_only');
    expect(await discountOf((await order('WELCOME')).orderId)).toBe('200');
  });

  it('a segment: only the customers the rule describes', async () => {
    const segment = await kit.customers.createSegment(shop.merchant.actor, { name: 'vip-3', rules: { ordersMin: 2 } });
    await seed({ code: 'LOYAL', kind: 'percent', percent: '15', segmentId: segment.id });
    const loyal = phone();
    await kit.place(shop, { phone: loyal });
    await kit.place(shop, { phone: loyal });
    expect(await codeOf(order('LOYAL'))).toBe('checkout.coupon_segment');
    expect(await discountOf((await order('LOYAL', { phone: loyal })).orderId)).toBe('150');
  });

  it('a limit for one customer: the same phone is stopped, another phone is not, and the count follows the cancel', async () => {
    const id = await seed({ code: 'ONEEACH', kind: 'fixed', amountMinor: 50n, perCustomerLimit: 1 });
    const mine = phone();
    const first = await order('ONEEACH', { phone: mine });
    expect(await customerUsed(kit.admin, id, '+9665' + mine.slice(2))).toBe(1);
    expect(await codeOf(order('ONEEACH', { phone: mine }))).toBe('checkout.coupon_customer_limit');
    expect(await codeOf(order('ONEEACH'))).toBe('accepted');
    expect(await usedCount(kit.admin, id)).toBe(2);
    await kit.drive(shop, first.orderId, [{ action: 'confirm' }, { action: 'cancel' }]);
    expect(await customerUsed(kit.admin, id, '+9665' + mine.slice(2))).toBe(0);
    expect(await codeOf(order('ONEEACH', { phone: mine }))).toBe('accepted');
  });
});
