// TAX-1, TAX-2, TAX-3: the arithmetic of tax (spec 18.8): pure, in whole minor units.
import { describe, expect, it } from 'vitest';
import { computeTax, creditTaxMinor, divideHalfUp, rateHundredths, spread, taxOn, type TaxTerms } from '../../src/modules/tax/index.ts';
import { checkSettings, countryOf, defaultSettings } from '../../src/modules/tax/index.ts';

const inclusive: TaxTerms = { rate: '15', inclusive: true, taxDelivery: true, taxCodFee: true };
const exclusive: TaxTerms = { ...inclusive, inclusive: false };
const line = (lineTotalMinor: bigint, exempt = false) => ({ lineTotalMinor, exempt });
const cart = (terms: TaxTerms, lines: ReturnType<typeof line>[], extra: { discountMinor?: bigint; deliveryMinor?: bigint; codFeeMinor?: bigint } = {}) =>
  computeTax({ terms, lines, discountMinor: extra.discountMinor ?? 0n, deliveryMinor: extra.deliveryMinor ?? 0n, codFeeMinor: extra.codFeeMinor ?? 0n });

describe('TAX-1: inclusive and exclusive prices', () => {
  it('inclusive: the tax is carved out of the price (base * rate / (100 + rate)), and the total does not move', () => {
    const r = cart(inclusive, [line(11500n)]);
    expect(r.lines[0]?.taxMinor).toBe(1500n);
    expect(r.taxMinor).toBe(1500n);
    expect(r.taxAddedMinor).toBe(0n);
  });

  it('exclusive: the tax is base * rate / 100 and it is added to the total', () => {
    const r = cart(exclusive, [line(10000n)]);
    expect(r.lines[0]?.taxMinor).toBe(1500n);
    expect(r.taxAddedMinor).toBe(1500n);
  });

  it('rounds half up to the minor unit, at the edge, for both', () => {
    // exclusive 15%: 10 minor -> 1.5 -> 2; 9 minor -> 1.35 -> 1; 3 minor -> 0.45 -> 0; 4 minor -> 0.6 -> 1
    expect([10n, 9n, 3n, 4n].map((n) => cart(exclusive, [line(n)]).taxMinor)).toEqual([2n, 1n, 0n, 1n]);
    // inclusive 15%: 23 minor -> 23*15/115 = 3.0 exactly; 24 -> 3.13 -> 3; 27 -> 3.52 -> 4; 26 -> 3.39 -> 3
    expect([23n, 24n, 27n, 26n].map((n) => cart(inclusive, [line(n)]).taxMinor)).toEqual([3n, 3n, 4n, 3n]);
    expect(divideHalfUp(5n, 2n)).toBe(3n);
    expect(divideHalfUp(4n, 2n)).toBe(2n);
    expect(taxOn(0n, 1500n, true)).toBe(0n);
  });

  it('knows a rate with two decimals and refuses a rate that is not one', () => {
    expect(rateHundredths('14.5')).toBe(1450n);
    expect(rateHundredths('100')).toBe(10000n);
    for (const bad of ['', '-1', '101', '15.123', '1e1', 'abc', '15,5', ' 15']) expect(() => rateHundredths(bad)).toThrow(/tax\.rate_invalid/u);
  });
});

describe('TAX-2: the order discount is spread over the lines', () => {
  it('splits by the largest remainder, so the parts add up to the discount exactly', () => {
    const parts = spread(100n, [1n, 1n, 1n]);
    expect(parts.reduce((a, b) => a + b, 0n)).toBe(100n);
    expect(parts).toEqual([34n, 33n, 33n]);
    expect(spread(10n, [5000n, 3000n, 2000n])).toEqual([5n, 3n, 2n]);
    expect(spread(0n, [3n, 4n])).toEqual([0n, 0n]);
    expect(spread(5n, [0n, 0n])).toEqual([0n, 0n]);
  });

  it('takes a line\'s share off its taxable amount, and the shares are the discount', () => {
    const r = cart(exclusive, [line(10000n), line(5000n), line(2500n)], { discountMinor: 1001n });
    expect(r.lines.reduce((s, l) => s + l.discountShareMinor, 0n)).toBe(1001n);
    for (const [i, total] of [10000n, 5000n, 2500n].entries()) expect(r.lines[i]?.taxableMinor).toBe(total - (r.lines[i]?.discountShareMinor ?? 0n));
  });
});

describe('TAX-3: exempt lines, charges, currencies', () => {
  it('an exempt line pays no tax but still takes its share of the discount', () => {
    const r = cart(exclusive, [line(10000n, true), line(10000n)], { discountMinor: 2000n });
    expect(r.lines[0]).toMatchObject({ taxMinor: 0n, discountShareMinor: 1000n, exempt: true });
    expect(r.lines[1]?.taxMinor).toBe(1350n);
  });

  it('delivery and the cash fee are taxed only when their flags say so', () => {
    const on = cart(exclusive, [line(10000n)], { deliveryMinor: 2000n, codFeeMinor: 1000n });
    expect(on).toMatchObject({ deliveryTaxMinor: 300n, codFeeTaxMinor: 150n, taxMinor: 1950n, taxAddedMinor: 1950n });
    const off = cart({ ...exclusive, taxDelivery: false, taxCodFee: false }, [line(10000n)], { deliveryMinor: 2000n, codFeeMinor: 1000n });
    expect(off).toMatchObject({ deliveryTaxMinor: 0n, codFeeTaxMinor: 0n, taxMinor: 1500n });
  });

  it('a free delivery carries no tax', () => {
    expect(cart(inclusive, [line(11500n)], { deliveryMinor: 0n }).deliveryTaxMinor).toBe(0n);
  });

  it('Saudi Arabia (riyal) and Egypt (pound) have a country and their own default rate; any other currency has none', () => {
    expect(countryOf('SAR')).toBe('SA');
    expect(countryOf('EGP')).toBe('EG');
    for (const other of ['KWD', 'BHD', 'OMR', 'USD', 'AED', 'QAR']) expect(countryOf(other)).toBeNull();
    expect(defaultSettings('SAR')).toMatchObject({ registered: false, rate: '15', pricesIncludeTax: true, taxShipping: true, taxCodFee: true });
    expect(defaultSettings('EGP').rate).toBe('14');
    expect(defaultSettings('KWD').country).toBeNull();
  });

  it('a three-decimal currency is refused explicitly when a store tries to register', () => {
    const settings = { ...defaultSettings('SAR'), registered: true, country: 'SA' as const, taxNumber: '300000000000003', sellerNameAr: 'متجر', sellerAddressAr: 'الرياض' };
    expect(checkSettings('SAR', settings)).toBe(settings);
    expect(() => checkSettings('KWD', settings)).toThrow(/tax\.currency_unsupported/u);
  });
});

describe('INV-5: the tax part of a credit note', () => {
  const invoice = { invoiceTotalMinor: 11500n, invoiceTaxMinor: 1500n };
  it('is the refund\'s share of the invoice\'s frozen tax, and the last note takes what is left', () => {
    const first = creditTaxMinor({ ...invoice, creditedMinor: 0n, creditedTaxMinor: 0n, refundMinor: 5750n });
    expect(first).toBe(750n);
    const rest = creditTaxMinor({ ...invoice, creditedMinor: 5750n, creditedTaxMinor: first, refundMinor: 5750n });
    expect(first + rest).toBe(1500n);
  });
  it('never takes back more tax than the invoice carried', () => {
    expect(creditTaxMinor({ ...invoice, creditedMinor: 11000n, creditedTaxMinor: 1500n, refundMinor: 500n })).toBe(0n);
    expect(creditTaxMinor({ invoiceTotalMinor: 0n, invoiceTaxMinor: 0n, creditedMinor: 0n, creditedTaxMinor: 0n, refundMinor: 100n })).toBe(0n);
  });
});
