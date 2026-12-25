// The arithmetic of a quote (spec 10.1), pure: no database, no clock. The order
// of the steps is the contract:
//   1. the subtotal, the sum of the lines;
//   2. the discount, never above the subtotal (a fixed coupon larger than it takes all of it, not more);
//   3. the delivery fee, free when the subtotal AFTER the discount reaches the zone's threshold;
//   4. the cash-on-delivery fee, when the payment is cash on delivery and the merchant turned it on.
// Money is `bigint` minor units of the store's currency, so every amount is already a whole minor
// unit; the one step that can produce a fraction, a percent of the subtotal, is rounded half up by
// the kernel's `percentOfMoney` (two decimals for most currencies, three for KWD, BHD and OMR).
import { AppError } from '../../../kernel/errors.ts';
import type { CurrencyCode } from '../../../kernel/money/currencies.ts';
import { money, percentOfMoney } from '../../../kernel/money/money.ts';
import { paymentMethodRule } from '../../orders/index.ts';
import type { PaymentMethod, Quote, QuotedLine } from './quote.ts';

/** The most of one variant a cart or an order line may hold. */
export const MAX_LINE_QUANTITY = 1000;
/** The most of one line an order may hold when the merchant has not set another (order_settings.line_quantity_cap; the column's own default). */
export const DEFAULT_LINE_QUANTITY_CAP = 10;
/** The most lines a cart or an order may hold. */
export const MAX_LINES = 100;

export type CouponTerms =
  /** `percent` is a decimal text such as "10" or "12.5", at most four decimals, above 0 and up to 100. */
  | { readonly kind: 'percent'; readonly percent: string }
  | { readonly kind: 'fixed'; readonly amountMinor: bigint };

export interface ZoneTerms {
  readonly id: string;
  readonly nameAr: string;
  readonly nameEn: string;
  readonly feeMinor: bigint;
  /** Delivery is free once the subtotal after the discount reaches this; null means it never is. */
  readonly freeThresholdMinor: bigint | null;
}

export interface CodTerms {
  readonly enabled: boolean;
  readonly feeMinor: bigint;
}

/** A line priced, with the most its product lets it hold when that is more than the ordinary ceiling (a weight, a limit of its own). */
export type PricedLine = Omit<QuotedLine, 'lineTotalMinor'> & { readonly ceiling?: number };

export interface QuoteInput {
  readonly currency: CurrencyCode;
  readonly lines: readonly PricedLine[];
  readonly zone: ZoneTerms;
  readonly coupon: { readonly id: string; readonly terms: CouponTerms } | undefined;
  readonly paymentMethod: PaymentMethod;
  readonly cod: CodTerms;
}

/** `ceiling`: the most a line of a weight product may hold, which counts grams (spec 18.5). */
export function isValidQuantity(quantity: number, ceiling = MAX_LINE_QUANTITY): boolean {
  return Number.isSafeInteger(quantity) && quantity >= 1 && quantity <= Math.max(ceiling, MAX_LINE_QUANTITY);
}

function discountOf(subtotal: bigint, terms: CouponTerms, currency: CurrencyCode): bigint {
  if (terms.kind === 'fixed') return terms.amountMinor < subtotal ? terms.amountMinor : subtotal;
  const percent = percentOfMoney(money(subtotal, currency), terms.percent, 'half-up').minor;
  // A percent never exceeds 100, so this only guards a value that skipped the database's own check.
  return percent < subtotal ? percent : subtotal;
}

export function computeQuote(input: QuoteInput): Quote {
  if (input.lines.length === 0) throw new AppError('invalid', 'checkout.cart_empty');
  const lines: QuotedLine[] = input.lines.map(({ ceiling, ...line }) => {
    if (!isValidQuantity(line.quantity, ceiling)) throw new AppError('invalid', 'checkout.quantity_invalid');
    return { ...line, lineTotalMinor: line.unitPriceMinor * BigInt(line.quantity) };
  });

  const subtotalMinor = lines.reduce((sum, line) => sum + line.lineTotalMinor, 0n);
  const discountMinor = input.coupon === undefined ? 0n : discountOf(subtotalMinor, input.coupon.terms, input.currency);
  const afterDiscount = subtotalMinor - discountMinor;
  const threshold = input.zone.freeThresholdMinor;
  const deliveryMinor = threshold !== null && afterDiscount >= threshold ? 0n : input.zone.feeMinor;
  const codFeeMinor = paymentMethodRule(input.paymentMethod).carriesCodFee && input.cod.enabled ? input.cod.feeMinor : 0n;
  const totalMinor = afterDiscount + deliveryMinor + codFeeMinor;
  return {
    currency: input.currency,
    lines,
    subtotalMinor,
    discountMinor,
    deliveryMinor,
    codFeeMinor,
    totalMinor,
    zoneId: input.zone.id,
    zoneNameAr: input.zone.nameAr,
    zoneNameEn: input.zone.nameEn,
    zoneFeeMinor: input.zone.feeMinor,
    couponId: input.coupon?.id ?? null,
  };
}
