// What the discounts form and the segment form send (spec 10.2, 18.6): a plain coupon travels exactly as before,
// every other kind sends its own figures and none of another kind's, and a bad entry is refused in the merchant's
// words before the server is asked.
import { describe, expect, it } from 'vitest';
import { EMPTY_DISCOUNT, discountBody, type DiscountForm } from '../../apps/panel/src/lib/discount-forms.ts';
import { EMPTY_SEGMENT, formOfSegment, segmentBody, type SegmentForm } from '../../apps/panel/src/lib/segment-forms.ts';

const plain: DiscountForm = { ...EMPTY_DISCOUNT, code: 'WELCOME10', percent: '10' };
const body = (over: Partial<DiscountForm>) => {
  const made = discountBody({ ...plain, ...over }, 'SAR');
  if (!made.ok) throw new Error(`refused: ${Object.keys(made.errors).join(',')}`);
  return made.body;
};
const refused = (over: Partial<DiscountForm>) => {
  const made = discountBody({ ...plain, ...over }, 'SAR');
  return made.ok ? undefined : made.errors;
};

describe('the discount form', () => {
  it('sends a plain coupon as it always was, with nothing added', () => {
    expect(body({})).toEqual({ code: 'WELCOME10', kind: 'percent', percent: '10', amountMinor: null, maxUses: null, expiresAt: null });
  });

  it('sends a fixed amount in minor units and no percent', () => {
    expect(body({ kind: 'fixed', percent: '', amount: '5.5' })).toMatchObject({ kind: 'fixed', percent: null, amountMinor: '550' });
  });

  it('sends free shipping with no value at all', () => {
    expect(body({ kind: 'free_shipping', percent: '' })).toEqual({ code: 'WELCOME10', kind: 'free_shipping', percent: null, amountMinor: null, maxUses: null, expiresAt: null });
  });

  it('sends buy X get Y with its quantities, and the part given only when it is not all of it', () => {
    expect(body({ kind: 'buy_x_get_y', percent: '', buyQuantity: '2', getQuantity: '1' })).toMatchObject({ kind: 'buy_x_get_y', buyQuantity: 2, getQuantity: 1, percent: null });
    expect(body({ kind: 'buy_x_get_y', percent: '', buyQuantity: '2', getQuantity: '1' })).not.toHaveProperty('getPercent');
    expect(body({ kind: 'buy_x_get_y', percent: '', buyQuantity: '2', getQuantity: '1', getPercent: '50' })).toMatchObject({ getPercent: '50' });
  });

  it('an automatic discount has no code and must be named', () => {
    expect(refused({ automatic: true, code: '', title: '' })).toEqual({ title: 'discounts.err.title' });
    expect(body({ automatic: true, code: '', title: 'Summer' })).toMatchObject({ code: null, automatic: true, title: 'Summer' });
  });

  it('sends the conditions, the scope and the days it was given, and only those', () => {
    const made = body({
      scope: 'collections', scopeIds: ['c1'], combinable: true, minSubtotal: '100', minQuantity: '3', firstOrderOnly: true, segmentId: 's1', perCustomerLimit: '2', starts: '2030-01-01', expires: '2030-02-01', active: false,
    });
    expect(made).toMatchObject({ scope: 'collections', scopeIds: ['c1'], combinable: true, minSubtotalMinor: '10000', minQuantity: 3, firstOrderOnly: true, segmentId: 's1', perCustomerLimit: 2, startsAt: '2030-01-01T00:00:00.000Z', expiresAt: '2030-02-01T23:59:59.000Z', active: false });
  });

  it('refuses what the server would, in the merchant\'s words', () => {
    expect(refused({ kind: 'buy_x_get_y', percent: '', buyQuantity: '0', getQuantity: 'x' })).toEqual({ buy: 'discounts.err.buy', get: 'discounts.err.get' });
    expect(refused({ scope: 'products', scopeIds: [] })).toEqual({ scope: 'discounts.err.scope' });
    expect(refused({ starts: '2030-02-01', expires: '2030-01-01' })).toEqual({ expires: 'discounts.err.window' });
    expect(refused({ starts: 'soon' })).toEqual({ starts: 'discounts.err.starts' });
    expect(refused({ minSubtotal: 'x', minQuantity: '-1', perCustomerLimit: '0' })).toEqual({ minSubtotal: 'coupons.err.amount', minQuantity: 'discounts.err.count', perCustomerLimit: 'discounts.err.count' });
    expect(refused({ percent: '150' })).toEqual({ value: 'coupons.err.percent' });
  });
});

const form = (over: Partial<SegmentForm>): SegmentForm => ({ ...EMPTY_SEGMENT, name: 'Regulars', ...over });
const segmentErrors = (over: Partial<SegmentForm>) => {
  const made = segmentBody(form(over), 'SAR');
  return made.ok ? undefined : made.errors;
};

describe('the segment form', () => {
  it('sends only the conditions written, money as minor units and days as the start of the day', () => {
    const made = segmentBody(form({ ordersMin: '2', spentMin: '100', lastBefore: '2030-05-01', tag: ' vip ' }), 'SAR');
    expect(made).toEqual({ ok: true, body: { name: 'Regulars', rules: { ordersMin: 2, spentMinMinor: '10000', lastOrderBefore: '2030-05-01T00:00:00.000Z', tag: 'vip' } } });
  });

  it('refuses a missing name, a bad number, a bad amount, a bad day and an upside-down range', () => {
    expect(segmentErrors({ name: ' ' })).toEqual({ name: 'segments.err.name' });
    expect(segmentErrors({ ordersMin: 'x', spentMax: '1.2.3', lastAfter: '31/12' })).toEqual({ ordersMin: 'segments.err.number', spentMax: 'segments.err.amount', lastAfter: 'segments.err.day' });
    expect(segmentErrors({ ordersMin: '5', ordersMax: '2' })).toEqual({ ordersMax: 'segments.err.number' });
  });

  it('reads a stored rule back into what the merchant would have typed', () => {
    expect(formOfSegment('Regulars', { ordersMin: 2, spentMinMinor: '10000', lastOrderBefore: '2030-05-01T00:00:00.000Z', tag: 'vip' }, 'SAR')).toMatchObject({ name: 'Regulars', ordersMin: '2', spentMin: '100.00', lastBefore: '2030-05-01', tag: 'vip', city: '' });
  });
});
