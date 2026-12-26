// DSC-8: the merchant's routes make and change a discount of every kind with its conditions, scope and automatic flag,
// answer a wrong input with a code that says what is wrong, and read an old coupon as it always was.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { bodyAs, createCustomersKit, token, type CustomersKit, type Shop } from '../customers/kit.ts';

let kit: CustomersKit;
let shop: Shop;
beforeAll(async () => {
  kit = await createCustomersKit();
  shop = await kit.newShop();
});
afterAll(async () => {
  await kit.close();
});

const base = (): string => `/v1/stores/${shop.merchant.storeId}`;
const View = z.object({ id: z.string(), code: z.string().nullable(), kind: z.string(), automatic: z.boolean(), usedCount: z.number(), scope: z.string(), scopeIds: z.array(z.string()) }).loose();
const Failure = z.object({ code: z.string() });
const post = (body: object) => kit.panel(token(shop), 'POST', `${base()}/coupons`, body);

describe('DSC-8: the merchant makes every kind', () => {
  it('percent, fixed, free delivery and buy X get Y', async () => {
    const percent = await post({ code: 'P10', kind: 'percent', percent: '10' });
    expect(percent.status).toBe(201);
    expect(bodyAs(View, percent.body)).toMatchObject({ code: 'P10', kind: 'percent', automatic: false, scope: 'order', usedCount: 0 });
    const fixed = await post({ code: 'F5', kind: 'fixed', amountMinor: '500', minSubtotalMinor: '2000', minQuantity: 2, firstOrderOnly: true, perCustomerLimit: 1, maxUses: 100 });
    expect(bodyAs(View, fixed.body)).toMatchObject({ kind: 'fixed', minSubtotalMinor: '2000', minQuantity: 2, firstOrderOnly: true, perCustomerLimit: 1, maxUses: 100 });
    const ship = await post({ code: 'SHIP', kind: 'free_shipping', combinable: true });
    expect(bodyAs(View, ship.body)).toMatchObject({ kind: 'free_shipping', combinable: true });
    const bxgy = await post({ code: 'B2G1', kind: 'buy_x_get_y', buyQuantity: 2, getQuantity: 1 });
    expect(bodyAs(View, bxgy.body)).toMatchObject({ kind: 'buy_x_get_y', buyQuantity: 2, getQuantity: 1, getPercent: '100.0000' });
  });

  it('an automatic discount has a name and no code; a scope names its products', async () => {
    const auto = await post({ automatic: true, title: 'عرض الأسبوع', kind: 'percent', percent: '5' });
    expect(auto.status).toBe(201);
    expect(bodyAs(View, auto.body)).toMatchObject({ code: null, automatic: true, title: 'عرض الأسبوع' });
    const made = await kit.http.variant(shop.merchant, { priceMinor: 1000n, stock: 5 });
    const scoped = await post({ code: 'SCOPED', kind: 'percent', percent: '5', scope: 'products', scopeIds: [made.productId] });
    expect(bodyAs(View, scoped.body)).toMatchObject({ scope: 'products', scopeIds: [made.productId] });
  });

  it('changes one, switches it off, and the list shows them all', async () => {
    const made = bodyAs(View, (await post({ code: 'EDITME', kind: 'percent', percent: '10' })).body);
    const changed = await kit.panel(token(shop), 'PUT', `${base()}/coupons/${made.id}`, { code: 'EDITME', kind: 'fixed', amountMinor: '300', active: false, startsAt: '2030-01-01T00:00:00Z', expiresAt: '2030-02-01T00:00:00Z' });
    expect(changed.status).toBe(200);
    expect(bodyAs(View.extend({ active: z.boolean(), startsAt: z.string() }), changed.body)).toMatchObject({ kind: 'fixed', active: false, startsAt: '2030-01-01T00:00:00.000Z' });
    const list = await kit.panel(token(shop), 'GET', `${base()}/coupons`);
    expect(bodyAs(z.object({ items: z.array(View) }), list.body).items.length).toBeGreaterThanOrEqual(6);
  });
});

describe('DSC-8: a wrong input says what is wrong', () => {
  const cases: readonly (readonly [string, object, string])[] = [
    ['no code on a coded discount', { kind: 'percent', percent: '10' }, 'checkout.coupon_code_invalid'],
    ['a code on an automatic one', { automatic: true, title: 'x', code: 'NO', kind: 'percent', percent: '10' }, 'checkout.coupon_code_invalid'],
    ['an automatic one without a name', { automatic: true, kind: 'percent', percent: '10' }, 'checkout.coupon_title_invalid'],
    ['a percent kind with an amount', { code: 'X1', kind: 'percent', percent: '10', amountMinor: '5' }, 'checkout.coupon_value_invalid'],
    ['a free delivery with a figure', { code: 'X2', kind: 'free_shipping', percent: '10' }, 'checkout.coupon_value_invalid'],
    ['buy X get Y without a get', { code: 'X3', kind: 'buy_x_get_y', buyQuantity: 2 }, 'checkout.coupon_bxgy_invalid'],
    ['buy X get Y with a percent over 100', { code: 'X4', kind: 'buy_x_get_y', buyQuantity: 1, getQuantity: 1, getPercent: '101' }, 'checkout.coupon_value_invalid'],
    ['a scope that names nothing', { code: 'X5', kind: 'percent', percent: '1', scope: 'products', scopeIds: [] }, 'checkout.coupon_scope_invalid'],
    ['a scope that is not a scope', { code: 'X6', kind: 'percent', percent: '1', scope: 'galaxy' }, 'checkout.coupon_scope_invalid'],
    ['an order scope with ids', { code: 'X7', kind: 'percent', percent: '1', scopeIds: ['11111111-1111-4111-8111-111111111111'] }, 'checkout.coupon_scope_invalid'],
    ['dates the wrong way round', { code: 'X8', kind: 'percent', percent: '1', startsAt: '2030-02-01T00:00:00Z', expiresAt: '2030-01-01T00:00:00Z' }, 'checkout.coupon_window_invalid'],
    ['a segment that is not there', { code: 'X9', kind: 'percent', percent: '1', segmentId: '11111111-1111-4111-8111-111111111111' }, 'checkout.coupon_segment_invalid'],
    ['a floor below zero', { code: 'X10', kind: 'percent', percent: '1', minSubtotalMinor: '-5' }, 'checkout.coupon_min_invalid'],
    ['a quantity of zero', { code: 'X11', kind: 'percent', percent: '1', minQuantity: 0 }, 'checkout.coupon_min_invalid'],
    ['a customer limit of zero', { code: 'X12', kind: 'percent', percent: '1', perCustomerLimit: 0 }, 'checkout.coupon_customer_limit_invalid'],
    ['a kind that does not exist', { code: 'X13', kind: 'bogo' }, 'checkout.coupon_kind_invalid'],
  ];
  for (const [what, body, code] of cases) {
    it(`${what}: ${code}`, async () => {
      const r = await post(body);
      expect(r.status, JSON.stringify(r.body)).toBeGreaterThanOrEqual(400);
      expect(r.status).toBeLessThan(500);
      expect(bodyAs(Failure, r.body).code).toBe(code);
    });
  }

  it('a segment of the store is accepted, and a segment in use cannot be deleted', async () => {
    const segment = await kit.customers.createSegment(shop.merchant.actor, { name: 'vip', rules: { ordersMin: 2 } });
    const made = await post({ code: 'SEGD', kind: 'percent', percent: '1', segmentId: segment.id });
    expect(made.status).toBe(201);
    expect(bodyAs(View.extend({ segmentId: z.string() }), made.body).segmentId).toBe(segment.id);
    const del = await kit.panel(token(shop), 'DELETE', `/v1/stores/${shop.merchant.storeId}/sales/segments/${segment.id}`);
    expect(del.status).toBe(409);
    expect(bodyAs(Failure, del.body).code).toBe('customers.segment_in_use');
  });
});
