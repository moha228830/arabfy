// Which discounts a cart may have (spec 18.6): the code the shopper typed, if any, and every automatic discount, each
// held to its conditions. The arithmetic and the combining are the engine's (domain/discounts.ts); this is the part
// that reads the store: the dates, the limits, the customer. Nothing here writes, so the checkout page's preview and
// the order's own pricing choose in the same way from the same answers.
//
// A code the shopper typed that cannot be used is refused with the reason (unknown, not started, expired, used up, a
// floor not reached, first order only, not for this customer, the customer's own limit, nothing in the cart it covers).
// An automatic discount that does not qualify is simply not there.
import { AppError } from '../../../kernel/errors.ts';
import type { CurrencyCode } from '../../../kernel/money/currencies.ts';
import { matchesSegment, parseRules } from '../../customers/index.ts';
import { inScope, takesSomething, type CollectionsOf, type DeliveryTerms, type DiscountLine, type DiscountRule } from '../domain/discounts.ts';
import { typedCouponCode } from '../domain/refs.ts';
import type { CouponRecord, DiscountReads } from './ports.ts';

export interface DiscountQuestion {
  readonly typed: string | undefined;
  /** The shopper's phone as the order carries it; absent on the page before the shopper has typed it (conditions about the customer then pass). */
  readonly phone: string | undefined;
  readonly lines: readonly DiscountLine[];
  readonly currency: CurrencyCode;
  readonly delivery: DeliveryTerms;
  readonly now: Date;
}

export interface DiscountChoice {
  readonly rules: readonly DiscountRule[];
  readonly collections: CollectionsOf;
  /** Why the code the shopper typed cannot be used; absent when none was typed or it can. */
  readonly typedError: AppError | undefined;
}

const refuse = (kind: 'invalid' | 'conflict', code: string): AppError => new AppError(kind, code);

/** The first reason this discount may not be used by this cart, in the order a shopper would want to hear it. */
function refusal(coupon: CouponRecord, q: DiscountQuestion, covered: readonly DiscountLine[], standing: { readonly first: boolean | undefined; readonly inSegment: boolean | undefined; readonly uses: number | undefined }): AppError | undefined {
  if (!coupon.active) return refuse('invalid', 'checkout.coupon_unknown');
  if (coupon.startsAt !== null && coupon.startsAt.getTime() > q.now.getTime()) return refuse('conflict', 'checkout.coupon_not_started');
  if (coupon.expiresAt !== null && coupon.expiresAt.getTime() <= q.now.getTime()) return refuse('conflict', 'checkout.coupon_expired');
  if (coupon.maxUses !== null && coupon.usedCount >= coupon.maxUses) return refuse('conflict', 'checkout.coupon_used_up');
  const worth = covered.reduce((sum, line) => sum + line.lineTotalMinor, 0n);
  if (coupon.minSubtotalMinor !== null && worth < coupon.minSubtotalMinor) return refuse('conflict', 'checkout.coupon_min_subtotal');
  if (coupon.minQuantity !== null && covered.reduce((sum, line) => sum + line.quantity, 0) < coupon.minQuantity) return refuse('conflict', 'checkout.coupon_min_quantity');
  if (coupon.firstOrderOnly && standing.first === false) return refuse('conflict', 'checkout.coupon_first_order_only');
  if (coupon.segmentId !== null && standing.inSegment === false) return refuse('conflict', 'checkout.coupon_segment');
  if (coupon.perCustomerLimit !== null && standing.uses !== undefined && standing.uses >= coupon.perCustomerLimit) return refuse('conflict', 'checkout.coupon_customer_limit');
  return undefined;
}

export async function chooseDiscounts(reads: DiscountReads, q: DiscountQuestion): Promise<DiscountChoice> {
  const code = typedCouponCode(q.typed);
  const records = await reads.discountsFor(code);
  const typed = code === undefined ? undefined : records.find((r) => !r.automatic && r.code !== null && r.code.toLowerCase() === code.toLowerCase());
  const candidates = [...(typed === undefined ? [] : [typed]), ...records.filter((r) => r.automatic && r.active)];
  if (code !== undefined && typed === undefined) return { rules: [], collections: new Map(), typedError: refuse('invalid', 'checkout.coupon_unknown') };

  const productIds = [...new Set(q.lines.map((l) => l.productId))];
  const collections = candidates.some((c) => c.scope === 'collections') ? await reads.collectionsOf(productIds) : new Map<string, readonly string[]>();

  // What is known of the customer is read once, and only when a candidate asks.
  const phone = q.phone;
  const standing = phone !== undefined && candidates.some((c) => c.firstOrderOnly || c.segmentId !== null) ? await reads.customerStanding(phone) : undefined;
  const segmentIds = [...new Set(candidates.flatMap((c) => (c.segmentId === null ? [] : [c.segmentId])))];
  const segmentRules = segmentIds.length > 0 && standing !== undefined ? await reads.segmentRules(segmentIds) : new Map<string, unknown>();
  const limited = candidates.filter((c) => c.perCustomerLimit !== null).map((c) => c.id);
  const uses = phone !== undefined && limited.length > 0 ? await reads.customerUses(phone, limited) : new Map<string, number>();

  const rules: DiscountRule[] = [];
  let typedError: AppError | undefined;
  for (const coupon of candidates) {
    const covered = q.lines.filter((line) => inScope(coupon, line, collections));
    const viaCode = coupon === typed;
    let inSegment: boolean | undefined;
    if (coupon.segmentId !== null && standing !== undefined) {
      const stored = segmentRules.get(coupon.segmentId);
      inSegment = stored !== undefined && matchesSegment(parseRules(stored), standing);
    }
    const failed = refusal(coupon, q, covered, {
      first: standing === undefined ? undefined : standing.ordersCount === 0,
      inSegment,
      uses: phone === undefined ? undefined : (uses.get(coupon.id) ?? 0),
    });
    const rule: DiscountRule = { ...coupon, viaCode };
    const nothing = failed === undefined && !takesSomething(rule, q.lines, collections, q.currency, q.delivery);
    const error = failed ?? (nothing ? refuse('conflict', 'checkout.coupon_not_applicable') : undefined);
    if (error !== undefined) {
      if (viaCode) typedError = error;
      continue;
    }
    rules.push(rule);
  }
  return { rules, collections, typedError };
}
