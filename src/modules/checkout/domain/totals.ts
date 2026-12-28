// The arithmetic of a quote (spec 10.1), pure: no database, no clock. The order
// of the steps is the contract:
//   1. the subtotal, the sum of the lines;
//   2. the discounts (domain/discounts.ts: the one engine), never above the subtotal; a free delivery waives the fee in step 3;
//   3. the delivery fee, free when the subtotal AFTER the discount reaches the zone's threshold;
//   4. the cash-on-delivery fee, when the payment is cash on delivery and the merchant turned it on;
//   5. the tax of a registered store (spec 18.8, tax/domain/calc.ts), added to the total only when its prices exclude it.
// Money is `bigint` minor units of the store's currency, so every amount is already a whole minor
// unit; the one step that can produce a fraction, a percent of the subtotal, is rounded half up by
// the kernel's `percentOfMoney` (two decimals for most currencies, three for KWD, BHD and OMR).
import { AppError } from '../../../kernel/errors.ts';
import type { CurrencyCode } from '../../../kernel/money/currencies.ts';
import { paymentMethodRule } from '../../orders/index.ts';
import { taxOfCart, type TaxSetup } from '../../tax/index.ts';
import { combineDiscounts, type CollectionsOf, type DiscountRule } from './discounts.ts';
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
  /** The one coupon of the old form (a percent or a fixed amount on the whole order); kept so what was written for it still holds. */
  readonly coupon?: { readonly id: string; readonly terms: CouponTerms } | undefined;
  /** The discounts that passed every condition for this cart (application/discounts.ts picked them); the engine combines them. */
  readonly discounts?: readonly DiscountRule[] | undefined;
  /** The collections each product is in, for the discounts that cover some collections. */
  readonly collections?: CollectionsOf | undefined;
  readonly paymentMethod: PaymentMethod;
  readonly cod: CodTerms;
  /** A registered store's tax terms and the products it exempts (spec 18.8): a step AFTER the cash fee, so steps 1 to 4 keep their meaning. */
  readonly tax?: { readonly setup: TaxSetup | undefined; readonly exemptProductIds: ReadonlySet<string> } | undefined;
  /** Gift card products (spec 18.14): never discounted or taxed, and an order of nothing else is not delivered. */
  readonly giftProductIds?: ReadonlySet<string> | undefined;
  /** What redeemed points take off the goods, after the discounts (the free delivery threshold does not see it). */
  readonly pointsMinor?: bigint | undefined;
}

/** `ceiling`: the most a line of a weight product may hold, which counts grams (spec 18.5). */
export function isValidQuantity(quantity: number, ceiling = MAX_LINE_QUANTITY): boolean {
  return Number.isSafeInteger(quantity) && quantity >= 1 && quantity <= Math.max(ceiling, MAX_LINE_QUANTITY);
}

/** The old coupon as a rule of the engine: the whole order, on its own, typed by the shopper. */
function legacyRule(coupon: { readonly id: string; readonly terms: CouponTerms }): DiscountRule {
  const terms = coupon.terms;
  return {
    id: coupon.id,
    code: null,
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
    createdAt: new Date(0),
    viaCode: true,
  };
}

export function computeQuote(input: QuoteInput): Quote {
  if (input.lines.length === 0) throw new AppError('invalid', 'checkout.cart_empty');
  const lines: QuotedLine[] = input.lines.map(({ ceiling, ...line }) => {
    if (!isValidQuantity(line.quantity, ceiling)) throw new AppError('invalid', 'checkout.quantity_invalid');
    return { ...line, lineTotalMinor: line.unitPriceMinor * BigInt(line.quantity) };
  });

  const subtotalMinor = lines.reduce((sum, line) => sum + line.lineTotalMinor, 0n);
  const rules: DiscountRule[] = [...(input.coupon === undefined ? [] : [legacyRule(input.coupon)]), ...(input.discounts ?? [])];
  const gifts = input.giftProductIds ?? new Set<string>();
  const goods = lines.filter((line) => !gifts.has(line.productId));
  const outcome = combineDiscounts(rules, goods, input.collections ?? new Map(), input.currency, { feeMinor: input.zone.feeMinor, freeThresholdMinor: input.zone.freeThresholdMinor });
  const { applied } = outcome;
  const deliveryMinor = goods.length === 0 ? 0n : outcome.deliveryMinor;
  const left = goods.reduce((sum, line) => sum + line.lineTotalMinor, 0n) - outcome.discountMinor;
  const asked = input.pointsMinor ?? 0n;
  const pointsMinor = asked > left ? left : asked;
  const discountMinor = outcome.discountMinor + pointsMinor;
  const afterDiscount = subtotalMinor - discountMinor;
  const codFeeMinor = paymentMethodRule(input.paymentMethod).carriesCodFee && input.cod.enabled ? input.cod.feeMinor : 0n;
  const tax = taxOfCart(input.tax?.setup, input.tax?.exemptProductIds ?? new Set(), { lines, discountMinor, deliveryMinor, codFeeMinor }, gifts);
  const totalMinor = afterDiscount + deliveryMinor + codFeeMinor + (tax?.taxAddedMinor ?? 0n);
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
    discounts: applied,
    couponId: (applied.find((d) => d.viaCode) ?? applied[0])?.couponId ?? null,
    ...(tax === undefined ? {} : { tax }),
    ...(pointsMinor === 0n ? {} : { pointsMinor }),
  };
}
