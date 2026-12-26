// DSC-2: each kind of discount takes the right amount, rounded half up to the currency's minor unit, and never more
// than the amount it applies to.
import { describe, expect, it } from 'vitest';
import type { CurrencyCode } from '../../src/kernel/money/currencies.ts';
import { combineDiscounts, ownValue, type DeliveryTerms, type DiscountLine, type DiscountRule } from '../../src/modules/checkout/domain/discounts.ts';

const WHEN = new Date('2030-01-01T00:00:00Z');

function rule(over: Partial<DiscountRule> & Pick<DiscountRule, 'kind'>): DiscountRule {
  return {
    id: over.id ?? 'r1',
    code: 'X',
    title: '',
    percent: null,
    amountMinor: null,
    buyQuantity: null,
    getQuantity: null,
    getPercent: null,
    scope: 'order',
    scopeIds: [],
    combinable: false,
    createdAt: WHEN,
    viaCode: true,
    ...over,
  };
}

const lineOf = (productId: string, unit: bigint, quantity: number): DiscountLine => ({ productId, quantity, unitPriceMinor: unit, lineTotalMinor: unit * BigInt(quantity) });
const NONE = new Map<string, readonly string[]>();
const DELIVERY = { feeMinor: 2500n, freeThresholdMinor: null };
const run = (rules: DiscountRule[], lines: DiscountLine[], currency: CurrencyCode = 'SAR', delivery: DeliveryTerms = DELIVERY) => combineDiscounts(rules, lines, NONE, currency, delivery);

describe('DSC-2: percent and fixed', () => {
  it('rounds a percent half up in two decimals, and in three for the dinar', () => {
    // 10.5% of 1.00 SAR = 10.5 minor units: half goes up.
    expect(ownValue(rule({ kind: 'percent', percent: '10.5' }), [lineOf('a', 100n, 1)], NONE, 'SAR')).toBe(11n);
    expect(ownValue(rule({ kind: 'percent', percent: '10.4999' }), [lineOf('a', 100n, 1)], NONE, 'SAR')).toBe(10n);
    // 12.5% of 0.001 KWD: below a minor unit rounds to nothing; of 0.004 KWD it is 0.5 -> 1.
    expect(ownValue(rule({ kind: 'percent', percent: '12.5' }), [lineOf('a', 4n, 1)], NONE, 'KWD')).toBe(1n);
    expect(ownValue(rule({ kind: 'percent', percent: '12.5' }), [lineOf('a', 3n, 1)], NONE, 'KWD')).toBe(0n);
  });

  it('never takes more than the amount it applies to', () => {
    expect(run([rule({ kind: 'fixed', amountMinor: 99_999n })], [lineOf('a', 1000n, 2)]).discountMinor).toBe(2000n);
    expect(run([rule({ kind: 'percent', percent: '100' })], [lineOf('a', 1000n, 2)]).discountMinor).toBe(2000n);
  });
});

describe('DSC-2: free delivery', () => {
  it('waives the fee that would have been charged, and says how much it was', () => {
    const out = run([rule({ kind: 'free_shipping' })], [lineOf('a', 1000n, 1)]);
    expect(out.deliveryMinor).toBe(0n);
    expect(out.discountMinor).toBe(0n);
    expect(out.applied).toMatchObject([{ kind: 'free_shipping', amountMinor: 2500n, freeShipping: true }]);
  });

  it('is not applied when delivery is free already', () => {
    const out = run([rule({ kind: 'free_shipping' })], [lineOf('a', 1000n, 5)], 'SAR', { feeMinor: 2500n, freeThresholdMinor: 5000n });
    expect(out.applied).toEqual([]);
    expect(out.deliveryMinor).toBe(0n);
  });

  it('is not applied to a zone that costs nothing', () => {
    expect(run([rule({ kind: 'free_shipping' })], [lineOf('a', 1000n, 1)], 'SAR', { feeMinor: 0n, freeThresholdMinor: null }).applied).toEqual([]);
  });
});

const bxgy = (buy: number, get: number, percent = '100', extra: Partial<DiscountRule> = {}) => rule({ kind: 'buy_x_get_y', buyQuantity: buy, getQuantity: get, getPercent: percent, ...extra });

describe('DSC-2: buy X get Y', () => {
  it('gives the cheapest unit of every group free', () => {
    // Buy 2 get 1: 3 units at 10, 20, 30 -> the 10 is free.
    expect(run([bxgy(2, 1)], [lineOf('a', 1000n, 1), lineOf('b', 2000n, 1), lineOf('c', 3000n, 1)]).discountMinor).toBe(1000n);
  });

  it('counts whole groups only: 5 units of buy 2 get 1 is one group', () => {
    expect(run([bxgy(2, 1)], [lineOf('a', 1000n, 5)]).discountMinor).toBe(1000n);
    expect(run([bxgy(2, 1)], [lineOf('a', 1000n, 6)]).discountMinor).toBe(2000n);
    expect(run([bxgy(2, 1)], [lineOf('a', 1000n, 2)]).applied).toEqual([]);
  });

  it('takes a part of the price when the offer says so, half up', () => {
    // Buy 1 get 1 at 50% off: of two units at 0.05 SAR (5 minor), the cheaper is one of them: 50% of 5 = 2.5 -> 3.
    expect(run([bxgy(1, 1, '50')], [lineOf('a', 5n, 2)]).discountMinor).toBe(3n);
  });

  it('never takes more than the lines it covers are worth', () => {
    const out = run([bxgy(1, 3, '100')], [lineOf('a', 700n, 4)]);
    expect(out.discountMinor).toBe(2100n);
    expect(out.discountMinor).toBeLessThanOrEqual(2800n);
  });
});
