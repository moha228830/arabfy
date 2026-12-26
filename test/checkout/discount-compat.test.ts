// DSC-1: every coupon that exists (a percent or a fixed amount, on the whole order) gives the same discount through the
// one engine as through the arithmetic the coupons always had. The old arithmetic is written out here, apart from the
// code under test, and thousands of random carts are asked of both.
import { describe, expect, it } from 'vitest';
import { money, percentOfMoney } from '../../src/kernel/money/money.ts';
import type { CurrencyCode } from '../../src/kernel/money/currencies.ts';
import { computeQuote, type CouponTerms, type PricedLine, type QuoteInput } from '../../src/modules/checkout/domain/totals.ts';
import type { DiscountRule } from '../../src/modules/checkout/domain/discounts.ts';

/** The coupons' own arithmetic as it was before the engine (spec 10.1, step 2 and 3), kept here as the yardstick. */
function oldQuote(subtotal: bigint, terms: CouponTerms | undefined, currency: CurrencyCode, fee: bigint, threshold: bigint | null): { discount: bigint; delivery: bigint; total: bigint } {
  let discount = 0n;
  if (terms?.kind === 'fixed') discount = terms.amountMinor < subtotal ? terms.amountMinor : subtotal;
  if (terms?.kind === 'percent') {
    const p = percentOfMoney(money(subtotal, currency), terms.percent, 'half-up').minor;
    discount = p < subtotal ? p : subtotal;
  }
  const after = subtotal - discount;
  const delivery = threshold !== null && after >= threshold ? 0n : fee;
  return { discount, delivery, total: after + delivery };
}

// A small, seeded generator: the same carts on every run.
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    return state / 4_294_967_296;
  };
}
const CURRENCIES: readonly CurrencyCode[] = ['SAR', 'KWD', 'USD', 'EGP'];
const PERCENTS = ['0.0001', '1', '5', '7.5', '10', '12.3456', '33.3333', '50', '99.9999', '100'];

function line(variant: number, unit: bigint, quantity: number): PricedLine {
  return { variantId: `v${variant}`, productId: `p${variant}`, quantity, unitPriceMinor: unit, titleAr: '', titleEn: '', variantTitleAr: '', variantTitleEn: '', sku: null };
}

function asRule(id: string, terms: CouponTerms): DiscountRule {
  return {
    id,
    code: 'X',
    title: '',
    kind: terms.kind,
    percent: terms.kind === 'percent' ? terms.percent : null,
    amountMinor: terms.kind === 'fixed' ? terms.amountMinor : null,
    buyQuantity: null,
    getQuantity: null,
    getPercent: null,
    scope: 'order',
    scopeIds: [],
    combinable: false,
    createdAt: new Date('2030-01-01T00:00:00Z'),
    viaCode: true,
  };
}

describe('DSC-1: the engine and the old arithmetic agree', () => {
  it('on 4000 random carts, for the old input form and for the engine\'s own rules', () => {
    const next = random(23);
    for (let round = 0; round < 4000; round += 1) {
      const currency = CURRENCIES[Math.floor(next() * CURRENCIES.length)] ?? 'SAR';
      const count = 1 + Math.floor(next() * 4);
      const lines = Array.from({ length: count }, (_, i) => line(i, BigInt(1 + Math.floor(next() * 250_000)), 1 + Math.floor(next() * 7)));
      const subtotal = lines.reduce((s, l) => s + l.unitPriceMinor * BigInt(l.quantity), 0n);
      const terms: CouponTerms | undefined =
        next() < 0.1
          ? undefined
          : next() < 0.5
            ? { kind: 'percent', percent: PERCENTS[Math.floor(next() * PERCENTS.length)] ?? '10' }
            : { kind: 'fixed', amountMinor: BigInt(1 + Math.floor(next() * Number(subtotal) * 1.5)) };
      const fee = BigInt(Math.floor(next() * 5000));
      const threshold = next() < 0.5 ? null : BigInt(Math.floor(next() * Number(subtotal) * 1.2));
      const base: Omit<QuoteInput, 'coupon' | 'discounts'> = {
        currency,
        lines,
        zone: { id: 'z', nameAr: '', nameEn: '', feeMinor: fee, freeThresholdMinor: threshold },
        paymentMethod: 'manual',
        cod: { enabled: false, feeMinor: 0n },
      };
      const expected = oldQuote(subtotal, terms, currency, fee, threshold);
      const viaOld = computeQuote({ ...base, coupon: terms === undefined ? undefined : { id: 'c1', terms } });
      const viaEngine = computeQuote({ ...base, discounts: terms === undefined ? [] : [asRule('c1', terms)] });
      for (const quote of [viaOld, viaEngine]) {
        expect({ d: quote.discountMinor, del: quote.deliveryMinor, t: quote.totalMinor }, `${round}`).toEqual({ d: expected.discount, del: expected.delivery, t: expected.total });
        expect(quote.couponId).toBe(terms === undefined ? null : 'c1');
        expect(quote.subtotalMinor - quote.discountMinor + quote.deliveryMinor + quote.codFeeMinor).toBe(quote.totalMinor);
      }
    }
  });

  it('keeps a percent that rounds to nothing on the order, as a coupon always did', () => {
    const quote = computeQuote({
      currency: 'SAR',
      lines: [line(1, 3n, 1)],
      zone: { id: 'z', nameAr: '', nameEn: '', feeMinor: 0n, freeThresholdMinor: null },
      coupon: { id: 'c1', terms: { kind: 'percent', percent: '1' } },
      paymentMethod: 'manual',
      cod: { enabled: false, feeMinor: 0n },
    });
    expect(quote.discountMinor).toBe(0n);
    expect(quote.couponId).toBe('c1');
  });
});
