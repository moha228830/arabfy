// The one discount engine (spec 18.6, DSC-1..8), pure: no database, no clock. A discount is a rule with a kind
// (percent, fixed amount, free delivery, buy X get Y), a scope (the whole order, some collections, some products)
// and a word on combining. What decides whether a shopper MAY use it (dates, limits, the customer) is the
// application's (application/discounts.ts); what it takes off the lines, and how several of them fit together,
// is here.
//
// The arithmetic is the one the coupons always had: a percent of the amount it applies to, rounded half up to the
// currency's minor unit; a fixed amount, never above the amount it applies to. Every discount is worked out on the
// ORIGINAL amounts of the lines it covers, and then they are laid on the subtotal one after the other, oldest first,
// each stopping where the subtotal runs out, so the sum can never go above it.
//
// Combining is deterministic. The rules that say they combine are applied together; each of the others stands
// alone. Of those options (all the combinable together, or any one of the others) the one that takes the most
// off wins, a delivery waived counting as what it was worth; a tie goes to the combinable ones, then to the oldest
// rule, then to the smaller id.
import type { CurrencyCode } from '../../../kernel/money/currencies.ts';
import { money, percentOfMoney } from '../../../kernel/money/money.ts';

export type DiscountKind = 'percent' | 'fixed' | 'free_shipping' | 'buy_x_get_y';
export type DiscountScope = 'order' | 'collections' | 'products';

/** What a discount does, as stored. */
export interface DiscountTerms {
  readonly id: string;
  readonly code: string | null;
  readonly title: string;
  readonly kind: DiscountKind;
  /** Decimal text, for `percent`. */
  readonly percent: string | null;
  readonly amountMinor: bigint | null;
  /** Buy X get Y: for each `buyQuantity + getQuantity` units in scope the cheapest `getQuantity` get `getPercent` off. */
  readonly buyQuantity: number | null;
  readonly getQuantity: number | null;
  readonly getPercent: string | null;
  readonly scope: DiscountScope;
  readonly scopeIds: readonly string[];
  readonly combinable: boolean;
  readonly createdAt: Date;
}

/** A discount that passed every condition for this cart. */
export interface DiscountRule extends DiscountTerms {
  /** The shopper typed this one's code. */
  readonly viaCode: boolean;
}

export interface AppliedDiscount {
  readonly couponId: string;
  readonly code: string | null;
  readonly title: string;
  readonly kind: DiscountKind;
  /** What it took off the lines; for a free delivery, the fee that did not have to be paid. */
  readonly amountMinor: bigint;
  readonly freeShipping: boolean;
  readonly viaCode: boolean;
}

export interface DiscountLine {
  readonly productId: string;
  readonly quantity: number;
  readonly unitPriceMinor: bigint;
  readonly lineTotalMinor: bigint;
}

export interface DeliveryTerms {
  readonly feeMinor: bigint;
  /** Delivery is free once the subtotal after the discounts reaches this. */
  readonly freeThresholdMinor: bigint | null;
}

export interface DiscountOutcome {
  readonly applied: readonly AppliedDiscount[];
  /** What the discounts took off the lines (a waived delivery is not in it). */
  readonly discountMinor: bigint;
  readonly deliveryMinor: bigint;
}

/** The collections each product is in. */
export type CollectionsOf = ReadonlyMap<string, readonly string[]>;

export function inScope(rule: DiscountTerms, line: DiscountLine, collections: CollectionsOf): boolean {
  if (rule.scope === 'order') return true;
  if (rule.scope === 'products') return rule.scopeIds.includes(line.productId);
  return (collections.get(line.productId) ?? []).some((c) => rule.scopeIds.includes(c));
}

const cap = (value: bigint, limit: bigint): bigint => (value < limit ? value : limit);

/** What the rule takes off the lines, before the others are counted; zero for a free delivery. */
export function ownValue(rule: DiscountTerms, lines: readonly DiscountLine[], collections: CollectionsOf, currency: CurrencyCode): bigint {
  const covered = lines.filter((line) => inScope(rule, line, collections));
  const base = covered.reduce((sum, line) => sum + line.lineTotalMinor, 0n);
  if (base === 0n) return 0n;
  if (rule.kind === 'percent' && rule.percent !== null) return cap(percentOfMoney(money(base, currency), rule.percent, 'half-up').minor, base);
  if (rule.kind === 'fixed' && rule.amountMinor !== null) return cap(rule.amountMinor, base);
  if (rule.kind === 'buy_x_get_y' && rule.buyQuantity !== null && rule.getQuantity !== null && rule.getPercent !== null) {
    const group = rule.buyQuantity + rule.getQuantity;
    // Every unit of the covered lines, cheapest first: the cheapest ones are the ones given.
    const units: bigint[] = [];
    for (const line of covered) for (let i = 0; i < line.quantity; i += 1) units.push(line.unitPriceMinor);
    const cheapest = units.toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const given = Math.floor(cheapest.length / group) * rule.getQuantity;
    const worth = cheapest.slice(0, given).reduce((sum, unit) => sum + unit, 0n);
    return cap(percentOfMoney(money(worth, currency), rule.getPercent, 'half-up').minor, base);
  }
  return 0n;
}

const older = (a: DiscountTerms, b: DiscountTerms): number => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

interface Evaluation {
  readonly applied: readonly AppliedDiscount[];
  readonly discountMinor: bigint;
  readonly deliveryMinor: bigint;
  /** What the set is worth to the shopper: the discount and the delivery waived. */
  readonly worth: bigint;
}

function evaluate(set: readonly DiscountRule[], lines: readonly DiscountLine[], collections: CollectionsOf, currency: CurrencyCode, delivery: DeliveryTerms): Evaluation {
  const subtotal = lines.reduce((sum, line) => sum + line.lineTotalMinor, 0n);
  const applied: AppliedDiscount[] = [];
  let remaining = subtotal;
  for (const rule of set.toSorted(older)) {
    if (rule.kind === 'free_shipping') continue;
    const amount = cap(ownValue(rule, lines, collections, currency), remaining);
    // A code the shopper typed stays on the order even when its percent rounds to nothing (the coupons always did); otherwise nothing taken, nothing applied.
    const stays = rule.viaCode && (rule.kind === 'percent' || rule.kind === 'fixed') && lines.some((line) => inScope(rule, line, collections));
    if (amount <= 0n && !stays) continue;
    applied.push({ couponId: rule.id, code: rule.code, title: rule.title, kind: rule.kind, amountMinor: amount, freeShipping: false, viaCode: rule.viaCode });
    remaining -= amount;
  }
  const discountMinor = subtotal - remaining;
  const charged = delivery.freeThresholdMinor !== null && remaining >= delivery.freeThresholdMinor ? 0n : delivery.feeMinor;
  let waived = 0n;
  const free = set.toSorted(older).find((rule) => rule.kind === 'free_shipping');
  if (free !== undefined && charged > 0n) {
    waived = charged;
    applied.push({ couponId: free.id, code: free.code, title: free.title, kind: 'free_shipping', amountMinor: charged, freeShipping: true, viaCode: free.viaCode });
  }
  return { applied, discountMinor, deliveryMinor: charged - waived, worth: discountMinor + waived };
}

/** Does the rule take anything off these lines and this delivery by itself? A discount that takes nothing is "not applicable". */
export function takesSomething(rule: DiscountRule, lines: readonly DiscountLine[], collections: CollectionsOf, currency: CurrencyCode, delivery: DeliveryTerms): boolean {
  return evaluate([rule], lines, collections, currency, delivery).applied.length > 0;
}

export function combineDiscounts(rules: readonly DiscountRule[], lines: readonly DiscountLine[], collections: CollectionsOf, currency: CurrencyCode, delivery: DeliveryTerms): DiscountOutcome {
  const subtotalDelivery = (): DiscountOutcome => {
    const none = evaluate([], lines, collections, currency, delivery);
    return { applied: [], discountMinor: 0n, deliveryMinor: none.deliveryMinor };
  };
  if (rules.length === 0) return subtotalDelivery();
  const together = rules.filter((rule) => rule.combinable);
  const options: Evaluation[] = [];
  if (together.length > 0) options.push(evaluate(together, lines, collections, currency, delivery));
  for (const alone of rules.filter((rule) => !rule.combinable).toSorted(older)) options.push(evaluate([alone], lines, collections, currency, delivery));
  // `options` is already in the order of preference, so the first of the highest worth wins.
  let best: Evaluation | undefined;
  for (const option of options) if (option.applied.length > 0 && (best === undefined || option.worth > best.worth)) best = option;
  if (best === undefined || best.applied.length === 0) return subtotalDelivery();
  return { applied: best.applied, discountMinor: best.discountMinor, deliveryMinor: best.deliveryMinor };
}
