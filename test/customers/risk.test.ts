// CUS-8: how risky a cash-on-delivery order looks. The score is a sum of named signals with reasons in plain words;
// it informs the merchant and does nothing else.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HIGH_FROM, MEDIUM_FROM, isThinAddress, looksMadeUp, scoreCodRisk, type RiskFacts } from '../../src/modules/customers/index.ts';
import { createCustomersKit, type CustomersKit, type Shop } from './kit.ts';

const NONE: RiskFacts = { previousOrders: 0, completed: 0, returned: 0, refused: 0, cancelled: 0, pendingOthers: 0, sharedAddressReturns: 0 };
const GOOD = { phone: '+966511234099', city: 'الرياض', line1: 'شارع الملك فهد، مبنى 4' };

describe('CUS-8: the score (pure)', () => {
  it('is neutral for a customer with no history and no signal', () => {
    expect(scoreCodRisk(NONE, GOOD)).toEqual({ score: 0, level: 'neutral', reasons: [{ code: 'new_customer', count: 0, points: 0 }] });
  });
  it('adds points for returns, refusals and cancellations, each with its cap', () => {
    const one = scoreCodRisk({ ...NONE, previousOrders: 1, returned: 1 }, GOOD);
    expect(one.score).toBe(30);
    expect(one.level).toBe('medium');
    expect(one.reasons).toEqual([{ code: 'returned_orders', count: 1, points: 30 }]);
    const many = scoreCodRisk({ ...NONE, previousOrders: 9, returned: 5, refused: 5, cancelled: 5 }, GOOD);
    expect(many.reasons.map((r) => r.points)).toEqual([60, 40, 20]);
    expect(many.score).toBe(100);
    expect(many.level).toBe('high');
  });
  it('lets completed orders speak for the customer, but never below zero', () => {
    const r = scoreCodRisk({ ...NONE, previousOrders: 5, completed: 5 }, GOOD);
    expect(r.score).toBe(0);
    expect(r.level).toBe('low');
    expect(r.reasons).toEqual([{ code: 'completed_orders', count: 5, points: -30 }]);
    expect(scoreCodRisk({ ...NONE, previousOrders: 2, completed: 2, refused: 1 }, GOOD).score).toBe(0);
  });
  it('flags a made-up phone, a thin address, an address shared with returns and many pending orders', () => {
    const r = scoreCodRisk({ ...NONE, previousOrders: 2, pendingOthers: 2, sharedAddressReturns: 1 }, { phone: '+966511111111', city: 'ج', line1: '123' });
    expect(r.reasons.map((x) => x.code).toSorted()).toEqual(['address_shared_with_returns', 'address_thin', 'many_pending', 'phone_pattern']);
    expect(r.score).toBe(70);
    expect(r.level).toBe('high');
  });
  it('keeps the bands where the spec says', () => {
    expect([MEDIUM_FROM, HIGH_FROM]).toEqual([25, 60]);
    expect(looksMadeUp('+966512345678')).toBe(true);
    expect(looksMadeUp('+966511234099')).toBe(false);
    expect(isThinAddress('الرياض', 'شارع الملك فهد، مبنى 4')).toBe(false);
    expect(isThinAddress('الرياض', '12345')).toBe(true);
  });
});

let kit: CustomersKit;
let shop: Shop;
beforeAll(async () => {
  kit = await createCustomersKit();
  shop = await kit.newShop();
});
afterAll(async () => {
  await kit.close();
});

const GOOD_ADDRESS = { city: 'الرياض', line1: 'شارع الملك فهد، مبنى 4' };
const riskOf = (orderId: string) => kit.customers.customerOfOrder(shop.merchant.actor, orderId);

describe('CUS-8: the score on a real order', () => {
  it('is neutral for a new customer paying cash', async () => {
    const placed = await kit.place(shop, { phone: '0511200001', ...GOOD_ADDRESS });
    const view = await riskOf(placed.orderId);
    expect(view.risk).toEqual({ score: 0, level: 'neutral', reasons: [{ code: 'new_customer', count: 0, points: 0 }] });
    expect(view.customer?.phone).toBe('+966511200001');
  });

  it('rises for a customer whose deliveries were refused and returned, and says why', async () => {
    const phone = '0511200002';
    for (let i = 0; i < 2; i += 1) {
      const o = await kit.place(shop, { phone, ...GOOD_ADDRESS });
      await kit.drive(shop, o.orderId, [{ action: 'confirm' }, { action: 'ship' }, { action: 'fail' }, { action: 'back' }]);
      kit.http.h.clock.advance(60_000);
    }
    const next = await kit.place(shop, { phone, ...GOOD_ADDRESS });
    const view = await riskOf(next.orderId);
    expect(view.risk?.level).toBe('high');
    expect(view.risk?.score).toBe(60);
    expect(view.risk?.reasons).toEqual([{ code: 'returned_orders', count: 2, points: 60 }]);
  });

  it('counts cancellations and completed orders, and only the orders before this one', async () => {
    const phone = '0511200003';
    const own = { city: 'الخبر', line1: 'شارع الكورنيش، عمارة 9' };
    const first = await kit.place(shop, { phone, ...own });
    await kit.drive(shop, first.orderId, [{ action: 'confirm' }, { action: 'cancel' }]);
    kit.http.h.clock.advance(60_000);
    const second = await kit.place(shop, { phone, ...own });
    expect((await riskOf(second.orderId)).risk?.reasons).toEqual([{ code: 'cancelled_orders', count: 1, points: 10 }]);
    // The first order is judged on what was known then: nothing.
    expect((await riskOf(first.orderId)).risk?.level).toBe('neutral');
  });

  it('warns of an address that other customers returned orders to', async () => {
    const line1 = 'حي النخيل، شارع الأمير سلطان 77';
    const other = await kit.place(shop, { phone: '0511200004', city: 'الرياض', line1 });
    await kit.drive(shop, other.orderId, [{ action: 'confirm' }, { action: 'ship' }, { action: 'fail' }, { action: 'back' }]);
    const mine = await kit.place(shop, { phone: '0511200005', city: 'الرياض', line1 });
    const view = await riskOf(mine.orderId);
    expect(view.risk?.reasons).toEqual([{ code: 'address_shared_with_returns', count: 1, points: 20 }]);
  });

  it('informs and does nothing else: reading it changes no order and writes no history', async () => {
    const phone = '0511200006';
    const o = await kit.place(shop, { phone, ...GOOD_ADDRESS });
    const before = await kit.admin.query('SELECT status, version, updated_at FROM orders WHERE id = $1', [o.orderId]);
    const hist = await kit.admin.query('SELECT count(*)::int AS n FROM order_status_history WHERE order_id = $1', [o.orderId]);
    await riskOf(o.orderId);
    await riskOf(o.orderId);
    expect((await kit.admin.query('SELECT status, version, updated_at FROM orders WHERE id = $1', [o.orderId])).rows).toEqual(before.rows);
    expect((await kit.admin.query('SELECT count(*)::int AS n FROM order_status_history WHERE order_id = $1', [o.orderId])).rows).toEqual(hist.rows);
  });
});
