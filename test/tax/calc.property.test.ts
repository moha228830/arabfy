// TAX-4: for random carts the invariant holds and the tax never exceeds the total; no float is in the arithmetic.
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { computeTax, type TaxTerms } from '../../src/modules/tax/index.ts';

// A small deterministic generator (mulberry32), so a failure can be replayed from its seed.
function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const RATES = ['0', '14', '15', '5', '12.5', '7.25', '100', '0.01'];

describe('TAX-4: the invariant holds for random carts', () => {
  it('total = subtotal - discount + delivery + cod + tax_added, tax = lines + charges, tax <= total, shares = discount', () => {
    const next = rng(20260101);
    const int = (max: number): bigint => BigInt(Math.floor(next() * max));
    for (let round = 0; round < 3000; round += 1) {
      const terms: TaxTerms = { rate: RATES[Number(int(RATES.length))] ?? '15', inclusive: next() < 0.5, taxDelivery: next() < 0.5, taxCodFee: next() < 0.5 };
      const lines = Array.from({ length: 1 + Number(int(6)) }, () => ({ lineTotalMinor: int(500000), exempt: next() < 0.2 }));
      const subtotal = lines.reduce((s, l) => s + l.lineTotalMinor, 0n);
      const discountMinor = subtotal === 0n ? 0n : int(Number(subtotal > 1000000n ? 1000000n : subtotal) + 1);
      const deliveryMinor = int(5000);
      const codFeeMinor = int(3000);
      const r = computeTax({ terms, lines, discountMinor, deliveryMinor, codFeeMinor });
      const total = subtotal - discountMinor + deliveryMinor + codFeeMinor + r.taxAddedMinor;
      expect(r.lines.reduce((s, l) => s + l.discountShareMinor, 0n)).toBe(discountMinor);
      expect(r.taxMinor).toBe(r.lines.reduce((s, l) => s + l.taxMinor, 0n) + r.deliveryTaxMinor + r.codFeeTaxMinor);
      expect(r.taxAddedMinor).toBe(terms.inclusive ? 0n : r.taxMinor);
      expect(r.taxMinor <= total).toBe(true);
      expect(r.lines.every((l) => l.taxMinor >= 0n && l.taxableMinor >= 0n && l.taxMinor <= l.taxableMinor)).toBe(true);
    }
  });

  it('the arithmetic files hold no floating point', async () => {
    for (const file of ['calc.ts', 'quote-tax.ts']) {
      const text = await readFile(new URL(`../../src/modules/tax/domain/${file}`, import.meta.url), 'utf8');
      expect(text).not.toMatch(/Number\(|parseFloat|toFixed|Math\./u);
    }
  });
});
