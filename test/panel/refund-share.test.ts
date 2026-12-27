// The panel's preview of a partial refund is the server's amount (spec 18.8): the unit price for an untaxed order, the net paid share for a taxed one.
import { describe, expect, it } from 'vitest';
import { refundOfUnits, shippingCapOf } from '../../apps/panel/src/lib/refund-share.ts';
import type { OrderBase } from '../../apps/panel/src/api/sales-schemas.ts';
import { detail } from './sales-fixtures.ts';

const orderOf = (over: Record<string, unknown>): OrderBase => {
  const made = detail(over);
  // eslint-disable-next-line typescript/no-unsafe-type-assertion -- the fixture is an order as the server sends it
  return made as unknown as OrderBase;
};
const line = (tax?: NonNullable<OrderBase['lines'][number]['tax']>): OrderBase['lines'][number] => ({ id: 'l1', variantId: 'v', productId: 'p', quantity: 3, unitPriceMinor: '1000', lineTotalMinor: '3000', titleAr: '', titleEn: '', variantTitleAr: '', variantTitleEn: '', sku: null, addons: [], note: '', unitAr: '', unitEn: '', ...(tax === undefined ? {} : { tax }) });

describe('the refund preview', () => {
  it('is the unit price for an order without tax', () => {
    const order = orderOf({ lines: [line()] });
    expect(refundOfUnits(order, line(), 0, 2)).toBe(2000n);
  });

  it('is the net paid share for an exclusive order, the last units taking the rest (3000 + 233 tax over 3 units)', () => {
    const order = orderOf({ tax: { rate: '7.77', inclusive: false, taxMinor: '233', addedMinor: '233', deliveryMinor: '0' }, lines: [line({ discountShareMinor: '0', taxableMinor: '3000', taxMinor: '233', exempt: false })] });
    const l = line({ discountShareMinor: '0', taxableMinor: '3000', taxMinor: '233', exempt: false });
    expect([refundOfUnits(order, l, 0, 1), refundOfUnits(order, l, 1, 1), refundOfUnits(order, l, 2, 1)]).toEqual([1078n, 1077n, 1078n]);
  });

  it('caps the delivery at the fee plus its tax when prices are exclusive', () => {
    expect(shippingCapOf(orderOf({ deliveryMinor: '1000', tax: { rate: '15', inclusive: false, taxMinor: '0', addedMinor: '0', deliveryMinor: '150' } }))).toBe(1150n);
    expect(shippingCapOf(orderOf({ deliveryMinor: '1000', tax: { rate: '15', inclusive: true, taxMinor: '0', addedMinor: '0', deliveryMinor: '130' } }))).toBe(1000n);
  });
});
