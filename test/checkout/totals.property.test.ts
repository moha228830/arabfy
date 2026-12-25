// ORD-3: thousands of random carts in two- and three-decimal currencies. Whatever
// the cart, the coupon, the zone and the payment method, the parts add up to the
// total, nothing is fractional or negative, and each step obeys its own rule.
// The generator is seeded: a failure names its seed and replays exactly.
import { describe, expect, it } from 'vitest';
import { CURRENCIES, CURRENCY_CODES, type CurrencyCode } from '../../src/kernel/money/currencies.ts';
import { formatMoney } from '../../src/kernel/money/money.ts';
import { computeQuote, type CouponTerms, type QuoteInput } from '../../src/modules/checkout/domain/totals.ts';

/** mulberry32: a small seeded generator, 32 bits of state, a float in [0, 1). */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Random = () => number;

const int = (random: Random, min: number, max: number): number => min + Math.floor(random() * (max - min + 1));
const big = (random: Random, max: number): bigint => BigInt(int(random, 0, max));

function percentText(random: Random): string {
  if (random() < 0.05) return '100';
  const whole = int(random, 0, 99);
  if (random() < 0.4) return String(Math.max(whole, 1));
  const places = int(random, 1, 4);
  const fraction = String(int(random, 0, 10 ** places - 1)).padStart(places, '0');
  return whole === 0 && Number(fraction) === 0 ? '0.5' : `${whole}.${fraction}`;
}

function couponOf(random: Random, subtotal: bigint): CouponTerms | undefined {
  const roll = random();
  if (roll < 0.25) return undefined;
  if (roll < 0.65) return { kind: 'percent', percent: percentText(random) };
  // A fixed amount, from tiny up to well beyond the subtotal (the case that must stop at zero).
  return { kind: 'fixed', amountMinor: BigInt(int(random, 1, Math.max(2, Number(subtotal > 1_000_000n ? 1_000_000n : subtotal) * 2))) };
}

function cartOf(random: Random, currency: CurrencyCode): QuoteInput {
  const lines = Array.from({ length: int(random, 1, 12) }, (_, i) => ({
    variantId: `v${i}`,
    productId: `p${i}`,
    quantity: int(random, 1, 40),
    unitPriceMinor: big(random, random() < 0.1 ? 5 : 2_000_000),
    titleAr: '',
    titleEn: 'x',
    variantTitleAr: '',
    variantTitleEn: '',
    sku: null,
  }));
  const subtotal = lines.reduce((sum, l) => sum + l.unitPriceMinor * BigInt(l.quantity), 0n);
  const coupon = couponOf(random, subtotal);
  return {
    currency,
    lines,
    zone: { id: 'zone', nameAr: 'منطقة', nameEn: 'Zone', feeMinor: big(random, 100_000), freeThresholdMinor: random() < 0.5 ? null : big(random, Number(subtotal > 3_000_000n ? 3_000_000n : subtotal) + 1000) },
    coupon: coupon === undefined ? undefined : { id: 'coupon', terms: coupon },
    paymentMethod: random() < 0.5 ? 'cod' : 'manual',
    cod: { enabled: random() < 0.6, feeMinor: big(random, 50_000) },
  };
}

/** The discount of a percent coupon by exact integer arithmetic, written apart from the code under test. */
function oraclePercent(subtotal: bigint, percent: string): bigint {
  const [whole = '0', fraction = ''] = percent.split('.');
  const basisPoints = BigInt(whole) * 10_000n + BigInt(fraction.padEnd(4, '0'));
  const scaled = subtotal * basisPoints; // subtotal x percent x 10^4
  const divisor = 1_000_000n; // 100 x 10^4
  return (scaled + divisor / 2n) / divisor; // half up on a non-negative value
}

function checkOne(input: QuoteInput, label: string): void {
  const q = computeQuote(input);
  const parts = [q.subtotalMinor, q.discountMinor, q.deliveryMinor, q.codFeeMinor, q.totalMinor];
  for (const part of parts) expect(part >= 0n, `${label}: a part is negative`).toBe(true);
  expect(q.totalMinor, `${label}: the parts do not add up`).toBe(q.subtotalMinor - q.discountMinor + q.deliveryMinor + q.codFeeMinor);

  const lineSum = q.lines.reduce((sum, l) => sum + l.lineTotalMinor, 0n);
  expect(lineSum, `${label}: the lines do not make the subtotal`).toBe(q.subtotalMinor);
  expect(q.discountMinor <= q.subtotalMinor, `${label}: the discount passes the subtotal`).toBe(true);

  const digits = CURRENCIES[input.currency].digits;
  for (const part of parts) {
    const text = formatMoney({ minor: part, currency: input.currency });
    expect(text, `${label}: ${text} is not a plain amount of ${digits} decimals`).toMatch(new RegExp(`^\\d+\\.\\d{${digits}}$`, 'u'));
  }

  const terms = input.coupon?.terms;
  const expectedDiscount = terms === undefined ? 0n : terms.kind === 'fixed' ? (terms.amountMinor < q.subtotalMinor ? terms.amountMinor : q.subtotalMinor) : oraclePercent(q.subtotalMinor, terms.percent);
  expect(q.discountMinor, `${label}: the discount`).toBe(expectedDiscount);

  const afterDiscount = q.subtotalMinor - q.discountMinor;
  const threshold = input.zone.freeThresholdMinor;
  const free = threshold !== null && afterDiscount >= threshold;
  expect(q.deliveryMinor, `${label}: delivery`).toBe(free ? 0n : input.zone.feeMinor);
  expect(q.codFeeMinor, `${label}: the cash-on-delivery fee`).toBe(input.paymentMethod === 'cod' && input.cod.enabled ? input.cod.feeMinor : 0n);
}

describe('ORD-3: random carts', () => {
  for (const currency of CURRENCY_CODES) {
    it(`keeps the parts, the total and the rounding exact in ${currency} (${CURRENCIES[currency].digits} decimals)`, () => {
      const seed = 0xabf00000 + currency.charCodeAt(0) * 65536 + currency.charCodeAt(1) * 256 + currency.charCodeAt(2);
      const random = seeded(seed);
      for (let n = 0; n < 1500; n += 1) checkOne(cartOf(random, currency), `${currency} seed ${seed} cart ${n}`);
    });
  }

  it('is the same on every run (the generator is seeded)', () => {
    const first = seeded(7);
    const second = seeded(7);
    expect(Array.from({ length: 5 }, first)).toEqual(Array.from({ length: 5 }, second));
  });
});
