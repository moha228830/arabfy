// BLK: the price adjustment of the product list, in minor units. The percent is read as text into basis points
// (no float), the new price is the exact result rounded half up, and it is never negative.
import { describe, expect, it } from 'vitest';
import { adjustPrice, parsePercent } from '../../src/modules/catalog/domain/pricing.ts';

describe('parsePercent', () => {
  it('reads whole and fractional percents into basis points, in either digit style', () => {
    expect(parsePercent('10')).toBe(1000n);
    expect(parsePercent('-12.5')).toBe(-1250n);
    expect(parsePercent('0.01')).toBe(1n);
    expect(parsePercent('١٠')).toBe(1000n);
    expect(parsePercent('-٢٫٥')).toBe(-250n);
    expect(parsePercent(' 7 ')).toBe(700n);
    expect(parsePercent('1000')).toBe(100000n);
    expect(parsePercent('-99.99')).toBe(-9999n);
  });

  it('refuses what is not a usable percent: nothing, no change, a free product, a rise past 1000, a third decimal', () => {
    for (const bad of ['', ' ', 'abc', '1e3', '+5', '10%', '0', '0.00', '-0', '-100', '-100.5', '1000.01', '1001', '-99.995', '1.', '.5', '1,5']) {
      expect(parsePercent(bad), bad).toBeUndefined();
    }
  });
});

describe('adjustPrice', () => {
  it('rounds the exact result half up, to the minor unit', () => {
    expect(adjustPrice(1000n, 1000n)).toBe(1100n);
    expect(adjustPrice(1005n, 1000n)).toBe(1106n); // 1105.5 -> 1106
    expect(adjustPrice(5n, -1000n)).toBe(5n); // 4.5 -> 5
    expect(adjustPrice(1n, -5000n)).toBe(1n); // 0.5 -> 1
    expect(adjustPrice(1n, -4000n)).toBe(1n); // 0.6 -> 1
    expect(adjustPrice(1n, -6000n)).toBe(0n); // 0.4 -> 0
    expect(adjustPrice(333n, 3333n)).toBe(444n); // 443.9889 -> 444
    expect(adjustPrice(12345n, 1n)).toBe(12346n); // 12346.2345 -> 12346
  });

  it('is never negative, and a free price stays free', () => {
    expect(adjustPrice(0n, 5000n)).toBe(0n);
    expect(adjustPrice(0n, -9999n)).toBe(0n);
    for (const price of [1n, 2n, 99n, 100n, 123_456_789n]) expect(adjustPrice(price, -9999n) >= 0n).toBe(true);
  });

  it('is exact at the top of the 64-bit range instead of drifting like a float', () => {
    const big = 9_000_000_000_000_000_000n;
    expect(adjustPrice(big, 100n)).toBe(9_090_000_000_000_000_000n);
    expect(adjustPrice(big, 0n)).toBe(big);
  });
});
