// SHP-1: the rate kinds and where a band ends. The arithmetic is pure, so the edges are checked one by one.
import { describe, expect, it } from 'vitest';
import { bandFee, cartWeightGrams, checkBands, rateFor, type MethodTerms, type RateBand } from '../../src/modules/checkout/domain/rates.ts';
import { AppError } from '../../src/kernel/errors.ts';

const band = (upTo: number | null, fee: number): RateBand => ({ upToMinor: upTo === null ? null : BigInt(upTo), feeMinor: BigInt(fee) });
const method = (over: Partial<MethodTerms>): MethodTerms => ({ id: null, nameAr: 'ن', nameEn: 'n', kind: 'fixed', feeMinor: 1000n, freeThresholdMinor: null, bands: [], ...over });
const cart = (weightGrams: number, subtotalMinor: number) => ({ weightGrams: BigInt(weightGrams), subtotalMinor: BigInt(subtotalMinor) });

const code = (kind: 'fixed' | 'weight', bands: RateBand[]): string | undefined => {
  try {
    checkBands(kind, bands);
    return undefined;
  } catch (error) {
    return error instanceof AppError ? error.code : String(error);
  }
};

describe('SHP-1: a fixed method', () => {
  it('asks its fee whatever the cart, and carries its free threshold on', () => {
    expect(rateFor(method({ feeMinor: 1500n, freeThresholdMinor: 20000n }), cart(99999, 1))).toEqual({ feeMinor: 1500n, freeThresholdMinor: 20000n });
    expect(rateFor(method({ feeMinor: 0n }), cart(0, 0))).toEqual({ feeMinor: 0n, freeThresholdMinor: null });
  });
});

describe('SHP-1: weight bands', () => {
  const m = method({ kind: 'weight', feeMinor: null, bands: [band(1000, 1000), band(5000, 2500), band(null, 6000)] });
  it('puts a weight exactly on a band edge in that band, and one gram over in the next', () => {
    for (const [grams, fee] of [[0, 1000], [1, 1000], [1000, 1000], [1001, 2500], [5000, 2500], [5001, 6000], [10_000_000, 6000]] as const) {
      expect(rateFor(m, cart(grams, 0))?.feeMinor, `${String(grams)} g`).toBe(BigInt(fee));
    }
  });
  it('does not serve a cart beyond the last closed band', () => {
    const closed = method({ kind: 'weight', feeMinor: null, bands: [band(1000, 1000), band(5000, 2500)] });
    expect(rateFor(closed, cart(5000, 0))?.feeMinor).toBe(2500n);
    expect(rateFor(closed, cart(5001, 0))).toBeUndefined();
  });
});

describe('SHP-1: value bands', () => {
  const m = method({ kind: 'value', feeMinor: null, freeThresholdMinor: 30000n, bands: [band(10000, 3000), band(20000, 2000), band(null, 1000)] });
  it('reads the cart value before the discounts, at each edge', () => {
    for (const [value, fee] of [[1, 3000], [10000, 3000], [10001, 2000], [20000, 2000], [20001, 1000]] as const) {
      expect(rateFor(m, cart(0, value))?.feeMinor, String(value)).toBe(BigInt(fee));
    }
  });
  it('keeps the free threshold for the discount engine to compare', () => {
    expect(rateFor(m, cart(0, 5))?.freeThresholdMinor).toBe(30000n);
  });
});

describe('SHP-1: bandFee and the check of bands', () => {
  it('finds the first band that holds the measure', () => {
    expect(bandFee([band(10, 1), band(20, 2)], 10n)).toBe(1n);
    expect(bandFee([band(10, 1), band(20, 2)], 11n)).toBe(2n);
    expect(bandFee([band(10, 1)], 11n)).toBeUndefined();
  });
  it('refuses bands that do not rise, an open band that is not last, a negative fee, none at all, and bands on a fixed method', () => {
    expect(code('weight', [band(10, 1), band(10, 2)])).toBe('checkout.bands_not_rising');
    expect(code('weight', [band(10, 1), band(5, 2)])).toBe('checkout.bands_not_rising');
    expect(code('weight', [band(null, 1), band(10, 2)])).toBe('checkout.band_open_not_last');
    expect(code('weight', [band(10, -1)])).toBe('checkout.band_fee_invalid');
    expect(code('weight', [])).toBe('checkout.bands_count');
    expect(code('fixed', [band(10, 1)])).toBe('checkout.bands_on_fixed');
    expect(code('weight', [band(10, 1), band(null, 2)])).toBeUndefined();
  });
});

describe('SHP-1: the weight of a cart', () => {
  it('counts a variant weight times the quantity, a missing weight as nothing, and a line sold by weight by its grams', () => {
    expect(
      cartWeightGrams([
        { quantity: 3, soldByWeight: false, weightGrams: 250 },
        { quantity: 2, soldByWeight: false, weightGrams: null },
        { quantity: 1500, soldByWeight: true, weightGrams: 999 },
      ]),
    ).toBe(2250n);
  });
});
