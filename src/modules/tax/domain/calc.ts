// The arithmetic of tax (spec 18.8), pure: no database, no clock, no float. One function serves the cart, the checkout page and
// the order, so the number shown is the number written (TAX-8). Money is `bigint` minor units; every division rounds half up.
//   1. the order's discount is spread over the lines in proportion to their totals (largest remainder: the parts add up to
//      the discount exactly); a line's taxable amount is its total less its share;
//   2. delivery and the cash-on-delivery fee are taxable when the store's two flags say so;
//   3. inclusive prices: tax = base * rate / (100 + rate) and the total does not change; exclusive: tax = base * rate / 100
//      and the tax is added to the total.
import { AppError } from '../../../kernel/errors.ts';

/** What a store charges: frozen onto each order, so a later change of the settings never moves an order. */
export interface TaxTerms {
  /** A decimal text such as "15" or "14.5", from 0 to 100 with at most two decimals. */
  readonly rate: string;
  /** Prices already carry the tax. */
  readonly inclusive: boolean;
  readonly taxDelivery: boolean;
  readonly taxCodFee: boolean;
}

export interface TaxLineInput {
  readonly lineTotalMinor: bigint;
  /** A product of the `exempt` class: zero tax, still part of the discount's spread. */
  readonly exempt: boolean;
  /** A line no discount applies to (a gift card, spec 18.14): it takes no part of the discount's spread. */
  readonly undiscounted?: boolean;
}

export interface TaxInput {
  readonly terms: TaxTerms;
  readonly lines: readonly TaxLineInput[];
  readonly discountMinor: bigint;
  readonly deliveryMinor: bigint;
  readonly codFeeMinor: bigint;
}

export interface TaxLineResult {
  readonly discountShareMinor: bigint;
  readonly taxableMinor: bigint;
  readonly taxMinor: bigint;
  readonly exempt: boolean;
}

export interface TaxResult {
  readonly rate: string;
  readonly inclusive: boolean;
  readonly lines: readonly TaxLineResult[];
  readonly deliveryTaxMinor: bigint;
  readonly codFeeTaxMinor: bigint;
  /** The sum of the taxes of the lines and of the two charges. */
  readonly taxMinor: bigint;
  /** What the tax adds to the total: all of it for exclusive prices, nothing for inclusive. */
  readonly taxAddedMinor: bigint;
}

const RATE = /^(?:100(?:\.0{1,2})?|[0-9]{1,2}(?:\.[0-9]{1,2})?)$/u;

/** The rate in hundredths of a percent ("15" is 1500), or the refusal. */
export function rateHundredths(rate: string): bigint {
  if (!RATE.test(rate)) throw new AppError('invalid', 'tax.rate_invalid');
  const [whole = '0', fraction = ''] = rate.split('.');
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
}

/** `n / d` rounded half up, for `n >= 0` and `d > 0`. */
export function divideHalfUp(n: bigint, d: bigint): bigint {
  return (2n * n + d) / (2n * d);
}

/** What `base` carries in tax at this rate (hundredths of a percent), rounded half up to the minor unit. */
export function taxOn(base: bigint, hundredths: bigint, inclusive: boolean): bigint {
  if (base <= 0n || hundredths === 0n) return 0n;
  return inclusive ? divideHalfUp(base * hundredths, 10000n + hundredths) : divideHalfUp(base * hundredths, 10000n);
}

/** `amount` split over `weights` in proportion, the largest remainders taking the last units (the earlier line first on a tie). */
export function spread(amount: bigint, weights: readonly bigint[]): readonly bigint[] {
  const total = weights.reduce((sum, w) => sum + w, 0n);
  if (amount <= 0n || total <= 0n) return weights.map(() => 0n);
  const parts = weights.map((w) => (amount * w) / total);
  let left = amount - parts.reduce((sum, p) => sum + p, 0n);
  const order = weights
    .map((w, index) => ({ index, remainder: (amount * w) % total }))
    .toSorted((a, b) => (a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1));
  for (const { index } of order) {
    if (left === 0n) break;
    parts[index] = (parts[index] ?? 0n) + 1n;
    left -= 1n;
  }
  return parts;
}

export function computeTax(input: TaxInput): TaxResult {
  const hundredths = rateHundredths(input.terms.rate);
  const shares = spread(input.discountMinor, input.lines.map((l) => (l.undiscounted === true ? 0n : l.lineTotalMinor)));
  const lines = input.lines.map((line, index): TaxLineResult => {
    const discountShareMinor = shares[index] ?? 0n;
    const taxableMinor = line.lineTotalMinor - discountShareMinor;
    return { discountShareMinor, taxableMinor, taxMinor: line.exempt ? 0n : taxOn(taxableMinor, hundredths, input.terms.inclusive), exempt: line.exempt };
  });
  const deliveryTaxMinor = input.terms.taxDelivery ? taxOn(input.deliveryMinor, hundredths, input.terms.inclusive) : 0n;
  const codFeeTaxMinor = input.terms.taxCodFee ? taxOn(input.codFeeMinor, hundredths, input.terms.inclusive) : 0n;
  const taxMinor = lines.reduce((sum, l) => sum + l.taxMinor, 0n) + deliveryTaxMinor + codFeeTaxMinor;
  return { rate: input.terms.rate, inclusive: input.terms.inclusive, lines, deliveryTaxMinor, codFeeTaxMinor, taxMinor, taxAddedMinor: input.terms.inclusive ? 0n : taxMinor };
}

/**
 * A credit note's share of the invoice's tax: the refund's part of the invoice total, taken from the invoice's frozen tax, never more
 * than what the earlier credit notes left. The note that takes the last of the total takes the last of the tax.
 */
export function creditTaxMinor(input: { readonly invoiceTotalMinor: bigint; readonly invoiceTaxMinor: bigint; readonly creditedMinor: bigint; readonly creditedTaxMinor: bigint; readonly refundMinor: bigint }): bigint {
  const left = input.invoiceTaxMinor - input.creditedTaxMinor;
  if (input.invoiceTotalMinor <= 0n || input.refundMinor <= 0n || left <= 0n) return 0n;
  if (input.creditedMinor + input.refundMinor >= input.invoiceTotalMinor) return left;
  const share = divideHalfUp(input.invoiceTaxMinor * input.refundMinor, input.invoiceTotalMinor);
  return share > left ? left : share;
}
