import { describe, expect, it } from 'vitest';
import { pointsEarned, redemption } from '../../src/modules/loyalty/index.ts';
import { expiredUnspent } from '../../src/modules/loyalty/domain/points.ts';

describe('points arithmetic (LOY-1, LOY-5)', () => {
  it('earns per unit of currency, rounded down, in the currency’s own decimals', () => {
    expect(pointsEarned(9999n, '1', 'SAR')).toBe(99n);
    expect(pointsEarned(10_000n, '1.5', 'SAR')).toBe(150n);
    expect(pointsEarned(10_000n, '1', 'KWD')).toBe(10n);
    expect(pointsEarned(0n, '1', 'SAR')).toBe(0n);
  });

  it('redeems no more than asked, held, or the share of the goods, and nothing under the minimum', () => {
    const terms = { pointValueMinor: 10n, minRedeemPoints: 50n, maxSharePercent: 50 };
    expect(redemption({ asked: 100n, balance: 1000n, goodsMinor: 10_000n, terms })).toEqual({ points: 100n, amountMinor: 1000n });
    expect(redemption({ asked: 900n, balance: 1000n, goodsMinor: 10_000n, terms })).toEqual({ points: 500n, amountMinor: 5000n });
    expect(redemption({ asked: 900n, balance: 60n, goodsMinor: 10_000n, terms })).toEqual({ points: 60n, amountMinor: 600n });
    expect(redemption({ asked: 40n, balance: 1000n, goodsMinor: 10_000n, terms })).toEqual({ points: 0n, amountMinor: 0n });
  });
});

describe('expiry arithmetic (LOY-9)', () => {
  const day = (n: number): Date => new Date(Date.UTC(2026, 0, n));
  it('expires what is past its date and was not spent, the nearest date being spent first', () => {
    const rows = [
      { points: 100n, expiresAt: null },
      { points: 40n, expiresAt: day(10) },
      { points: -30n, expiresAt: null },
      { points: 25n, expiresAt: day(30) },
    ];
    expect(expiredUnspent(rows, day(9))).toBe(0n);
    expect(expiredUnspent(rows, day(20))).toBe(10n);
    expect(expiredUnspent([...rows, { points: -10n, expiresAt: null }], day(20))).toBe(0n);
  });

  it('is not eaten by spending that came before the points did', () => {
    expect(expiredUnspent([{ points: 500n, expiresAt: null }, { points: -500n, expiresAt: null }, { points: 45n, expiresAt: day(10) }], day(20))).toBe(45n);
  });

  it('pays a balance owed with what comes next', () => {
    expect(expiredUnspent([{ points: -20n, expiresAt: null }, { points: 45n, expiresAt: day(10) }], day(20))).toBe(25n);
  });
});
