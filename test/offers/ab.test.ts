// UPS-4 (spec 18.15): two versions of an offer. The order's id picks the version, so a reload shows the same; the report
// names no winner until each version has been shown a hundred times.
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { MIN_SHOWN, verdict, versionFor } from '../../src/modules/offers/domain/offer.ts';

describe('UPS-4: the split', () => {
  it('gives an order the same version every time', () => {
    for (let n = 0; n < 50; n += 1) {
      const order = randomUUID();
      expect(versionFor(order, 50, 2)).toBe(versionFor(order, 50, 2));
    }
  });

  it('splits as stated, and gives a lone version to everybody', () => {
    const orders = Array.from({ length: 4000 }, () => randomUUID());
    const share = (split: number): number => orders.filter((o) => versionFor(o, split, 2) === 'a').length / orders.length;
    expect(share(50)).toBeGreaterThan(0.46);
    expect(share(50)).toBeLessThan(0.54);
    expect(share(80)).toBeGreaterThan(0.77);
    expect(share(80)).toBeLessThan(0.83);
    expect(orders.every((o) => versionFor(o, 50, 1) === 'a')).toBe(true);
  });
});

const v = (code: 'a' | 'b', shown: number, accepted: number): { code: 'a' | 'b'; shown: number; accepted: number } => ({ code, shown, accepted });

describe('UPS-4: who wins', () => {

  it('says too few until both have been shown enough', () => {
    expect(MIN_SHOWN).toBe(100);
    expect(verdict([v('a', 99, 50), v('b', 500, 1)])).toBe('too_few');
    expect(verdict([v('a', 100, 50), v('b', 99, 90)])).toBe('too_few');
  });

  it('then names the higher rate of acceptance, or neither', () => {
    expect(verdict([v('a', 100, 10), v('b', 200, 30)])).toBe('b');
    expect(verdict([v('a', 100, 20), v('b', 200, 30)])).toBe('a');
    expect(verdict([v('a', 100, 10), v('b', 200, 20)])).toBe('even');
  });

  it('has no winner to name for one version', () => {
    expect(verdict([v('a', 1000, 100)])).toBe('single');
  });
});
