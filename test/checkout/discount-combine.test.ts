// DSC-5: an automatic discount needs no code; discounts that combine are applied together, the others compete and the
// best one stands alone; and the choice is the same whatever order the discounts are given in.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { combineDiscounts, type DiscountRule } from '../../src/modules/checkout/domain/discounts.ts';
import { createCustomersKit, type CustomersKit, type Shop } from '../customers/kit.ts';
import { seedDiscount } from './discount-kit.ts';

const WHEN = new Date('2030-01-01T00:00:00Z');
const rule = (id: string, over: Partial<DiscountRule>): DiscountRule => ({
  id,
  code: id,
  title: id,
  kind: 'percent',
  percent: '10',
  amountMinor: null,
  buyQuantity: null,
  getQuantity: null,
  getPercent: null,
  scope: 'order',
  scopeIds: [],
  combinable: false,
  createdAt: WHEN,
  viaCode: false,
  ...over,
});
const LINES = [{ productId: 'p', quantity: 1, unitPriceMinor: 10_000n, lineTotalMinor: 10_000n }];
const NONE = new Map<string, readonly string[]>();
const DELIVERY = { feeMinor: 1500n, freeThresholdMinor: null };
const out = (rules: DiscountRule[]) => combineDiscounts(rules, LINES, NONE, 'SAR', DELIVERY);

describe('DSC-5: combining (pure)', () => {
  it('two that do not combine: the one that takes more stands alone', () => {
    const result = out([rule('a', { percent: '10' }), rule('b', { percent: '15' })]);
    expect(result.applied.map((d) => d.couponId)).toEqual(['b']);
    expect(result.discountMinor).toBe(1500n);
  });

  it('two that combine are applied together, each on the original amount', () => {
    const result = out([rule('a', { percent: '10', combinable: true }), rule('b', { percent: '15', combinable: true })]);
    expect(result.applied.map((d) => d.couponId)).toEqual(['a', 'b']);
    expect(result.discountMinor).toBe(2500n);
  });

  it('the combinable set competes with a lone discount that is worth more', () => {
    const rules = [rule('a', { percent: '10', combinable: true }), rule('b', { percent: '5', combinable: true }), rule('big', { percent: '40' })];
    expect(out(rules).applied.map((d) => d.couponId)).toEqual(['big']);
    const small = [rule('a', { percent: '10', combinable: true }), rule('b', { percent: '5', combinable: true }), rule('big', { percent: '12' })];
    expect(out(small).applied.map((d) => d.couponId)).toEqual(['a', 'b']);
  });

  it('a free delivery counts as what it was worth, and combines like any other', () => {
    const rules = [rule('ship', { kind: 'free_shipping', percent: null, combinable: true }), rule('pct', { percent: '10', combinable: true })];
    const result = out(rules);
    expect(result.deliveryMinor).toBe(0n);
    expect(result.discountMinor).toBe(1000n);
    expect(result.applied.map((d) => d.kind)).toEqual(['percent', 'free_shipping']);
    // Alone, a 10 percent (1000) loses to a free delivery worth 1500.
    expect(out([rule('ship', { kind: 'free_shipping', percent: null }), rule('pct', { percent: '10' })]).applied.map((d) => d.kind)).toEqual(['free_shipping']);
  });

  it('the sum can never go above the subtotal', () => {
    const result = out([rule('a', { percent: '80', combinable: true }), rule('b', { percent: '80', combinable: true })]);
    expect(result.discountMinor).toBe(10_000n);
    expect(result.applied.map((d) => d.amountMinor)).toEqual([8000n, 2000n]);
  });

  it('a tie goes to the oldest, then to the smaller id, whatever the order given', () => {
    const older = rule('z', { percent: '10', createdAt: new Date('2029-01-01T00:00:00Z') });
    const newer = rule('a', { percent: '10' });
    for (const given of [[older, newer], [newer, older]]) expect(out(given).applied.map((d) => d.couponId)).toEqual(['z']);
    const x = rule('x', { percent: '10' });
    const y = rule('y', { percent: '10' });
    for (const given of [[x, y], [y, x]]) expect(out(given).applied.map((d) => d.couponId)).toEqual(['x']);
  });

  it('gives the same answer for every order of the same discounts', () => {
    const rules = [rule('a', { percent: '10', combinable: true }), rule('b', { kind: 'fixed', percent: null, amountMinor: 700n, combinable: true }), rule('c', { percent: '30' }), rule('d', { percent: '30', createdAt: new Date('2029-06-01T00:00:00Z') })];
    const want = JSON.stringify(out(rules), (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v));
    const permutations = (list: DiscountRule[]): DiscountRule[][] => (list.length <= 1 ? [list] : list.flatMap((item, i) => permutations([...list.slice(0, i), ...list.slice(i + 1)]).map((rest) => [item, ...rest])));
    for (const p of permutations(rules)) expect(JSON.stringify(out(p), (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v))).toBe(want);
  });
});

let kit: CustomersKit;
let shop: Shop;
let n = 0;
beforeAll(async () => {
  kit = await createCustomersKit();
  shop = await kit.newShop();
});
afterAll(async () => {
  await kit.close();
});
const phone = (): string => `05150${String(30_000 + (n += 1))}`;
const seed = (d: Parameters<typeof seedDiscount>[2]) => seedDiscount(kit.admin, shop.merchant.storeId, d);
const totals = async (orderId: string) => (await kit.admin.query<{ discount_minor: string; delivery_minor: string; coupon_id: string | null }>('SELECT discount_minor::text, delivery_minor::text, coupon_id FROM orders WHERE id = $1', [orderId])).rows[0];

describe('DSC-5: automatic discounts on a real order', () => {
  it('apply with no code, and a typed code that is worth less does not replace them', async () => {
    const auto = await seed({ automatic: true, title: 'Ten off', kind: 'percent', percent: '10' });
    const none = await kit.place(shop, { phone: phone() });
    expect(await totals(none.orderId)).toMatchObject({ discount_minor: '100', coupon_id: auto });
    await seed({ code: 'FIVE', kind: 'percent', percent: '5' });
    const typed = await kit.place(shop, { phone: phone(), coupon: 'FIVE' });
    // The automatic 10% is worth more and does not combine: the order carries it, and the code is not applied.
    expect(await totals(typed.orderId)).toMatchObject({ discount_minor: '100', coupon_id: auto });
  });

  it('combinable ones apply together and each takes one use', async () => {
    await kit.admin.query('UPDATE coupons SET active = false WHERE store_id = $1', [shop.merchant.storeId]);
    const a = await seed({ automatic: true, title: 'a', kind: 'percent', percent: '10', combinable: true });
    const b = await seed({ code: 'PLUS5', kind: 'fixed', amountMinor: 50n, combinable: true });
    const placed = await kit.place(shop, { phone: phone(), coupon: 'PLUS5' });
    expect((await totals(placed.orderId))?.discount_minor).toBe('150');
    const uses = await kit.admin.query<{ coupon_id: string }>('SELECT coupon_id FROM discount_uses WHERE order_id = $1 ORDER BY coupon_id', [placed.orderId]);
    expect(uses.rows.map((r) => r.coupon_id).toSorted()).toEqual([a, b].toSorted());
    // The one the shopper typed is the one the order is filed under.
    expect((await totals(placed.orderId))?.coupon_id).toBe(b);
  });

  it('a free delivery on an order takes the fee off the total and not off the discount', async () => {
    await kit.admin.query('UPDATE coupons SET active = false WHERE store_id = $1', [shop.merchant.storeId]);
    await seed({ code: 'SHIPFREE', kind: 'free_shipping' });
    const placed = await kit.place(shop, { phone: phone(), coupon: 'SHIPFREE' });
    expect(await totals(placed.orderId)).toMatchObject({ discount_minor: '0', delivery_minor: '0' });
    const total = await kit.admin.query<{ total_minor: string }>('SELECT total_minor::text FROM orders WHERE id = $1', [placed.orderId]);
    expect(total.rows[0]?.total_minor).toBe('1000');
  });
});
