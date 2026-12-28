// The `CheckoutHold` of the contract (domain/quote.ts): orders call it inside THEIR
// transaction. `priceAndHold` prices the lines from the catalog at this moment,
// checks the zone and the discounts, and counts one use of each for the
// order, each by one conditional update; `releaseHold` gives that use back, once. Neither opens or commits a
// transaction, and neither touches stock.
//
// The order of the work keeps a refusal cheap and harmless: the lines, the zone and the products are checked before the
// discounts are chosen, so a request that cannot be priced takes nothing. The lock order of spec 10.2 is stock, then the
// discounts' counters (one conditional update each, taken in the order of the discount ids), then the order number:
// stock is the caller's, before this.
import { systemClock, type Clock } from '../../../kernel/clock.ts';
import { AppError } from '../../../kernel/errors.ts';
import { isCurrencyCode } from '../../../kernel/money/currencies.ts';
import { COD_METHOD, methodsOffered, paidOnline, termsFor, type PaymentSetup } from '../../orders/index.ts';
import { MAX_LINES, computeQuote, type CodTerms, type PricedLine } from '../domain/totals.ts';
import { lineKeyOf, cleanNote } from '../domain/addons.ts';
import { priceLine } from './line-pricing.ts';
import { isUuid } from '../domain/refs.ts';
import { chooseDiscounts } from './discounts.ts';
import type { CheckoutHold, HoldPort, Quote, QuoteRequest } from '../domain/quote.ts';
import { cartWeightGrams } from '../domain/rates.ts';
import { chooseDelivery } from './delivery.ts';
import { applyTenders, commitTenders, type Tenders } from './tenders.ts';
import type { HoldData, HoldDataFactory, VariantFacts } from './ports.ts';

export interface HoldDeps<Scope> {
  readonly data: HoldDataFactory<Scope>;
  readonly clock?: Clock;
  /** Gift cards and points (spec 18.14), bound to the same transaction; none where they are not composed. */
  readonly tenders?: (scope: Scope, storeId: string) => Tenders;
}

function checkLines(request: QuoteRequest): void {
  if (request.lines.length === 0) throw new AppError('invalid', 'checkout.cart_empty');
  if (request.lines.length > MAX_LINES) throw new AppError('invalid', 'checkout.too_many_lines');
  const seen = new Set<string>();
  for (const line of request.lines) {
    // The same variant twice is fine when the add-ons or the note differ: those are two lines.
    const key = `${line.variantId.toLowerCase()}|${lineKeyOf(line.addonOptionIds ?? [], cleanNote(line.note))}`;
    if (seen.has(key)) throw new AppError('invalid', 'checkout.lines_duplicate');
    seen.add(key);
  }
}

async function pricedLines(data: HoldData, request: QuoteRequest): Promise<{ readonly lines: readonly PricedLine[]; readonly weightGrams: bigint }> {
  const ids = request.lines.map((l) => l.variantId);
  // An id that is not even a UUID names nothing; the database is not asked.
  const found = new Map<string, VariantFacts>();
  for (const facts of await data.variants(ids.filter(isUuid))) found.set(facts.variantId.toLowerCase(), facts);
  const facts = [...found.values()];
  const groups = await data.addonGroups([...new Set(facts.map((f) => f.productId))]);
  const cap = await data.lineQuantityCap();
  const weighed: { quantity: number; soldByWeight: boolean; weightGrams: number | null }[] = [];
  const lines = request.lines.map((line) => {
    const f = found.get(line.variantId.toLowerCase());
    if (f === undefined) throw new AppError('invalid', 'checkout.variant_unknown');
    const priced = priceLine(f, groups, line, cap);
    weighed.push({ quantity: line.quantity, soldByWeight: f.rule.soldByWeight, weightGrams: f.weightGrams });
    return priced;
  });
  return { lines, weightGrams: cartWeightGrams(weighed) };
}

/** The fee of cash on delivery is the cod row's: the row being there at all is what charges it. */
export function codTermsOf(setup: PaymentSetup): CodTerms {
  return { enabled: true, feeMinor: termsFor(setup, COD_METHOD).feeMinor };
}

/**
 * A shopper's order is refused when the store does not offer its method for this total (the same decision the checkout page
 * made). A method paid online reaches a hold only after its payment started, which a gateway for it allows: its own switch
 * and limits still decide. A merchant's own entry is not held to the page.
 */
function requireOffered(setup: PaymentSetup, quote: Quote, request: QuoteRequest): void {
  if (request.shopper !== true) return;
  const asked = paidOnline(request.paymentMethod) ? { ...setup, hasGateway: true } : setup;
  if (!methodsOffered(asked, quote.totalMinor - quote.codFeeMinor).includes(request.paymentMethod)) throw new AppError('invalid', 'checkout.method_not_offered');
}

export function createCheckoutHold<Scope>(deps: HoldDeps<Scope>): CheckoutHold<Scope> {
  const clock = deps.clock ?? systemClock;
  return {
    on: (scope, storeId) => holdOn(deps.data(scope, storeId), clock, deps.tenders?.(scope, storeId)),
  };
}

function holdOn(data: HoldData, clock: Clock, tenders: Tenders | undefined): HoldPort {
  return {
    async priceAndHold(orderId, request): Promise<Quote> {
      checkLines(request);
      const { lines, weightGrams } = await pricedLines(data, request);
      const currency = await data.currency();
      if (currency === undefined || !isCurrencyCode(currency)) throw new AppError('internal', 'checkout.store_currency_missing');
      const setup = await data.paymentSetup();
      const tax = await data.taxFacts([...new Set(lines.map((l) => l.productId))]);
      const now = clock.now();
      const subtotalMinor = lines.reduce((sum, l) => sum + l.unitPriceMinor * BigInt(l.quantity), 0n);
      const delivery = await chooseDelivery(data, request, { weightGrams, subtotalMinor }, now);
      const zone = delivery.zone;
      const gifts = (await tenders?.giftProducts(lines.map((l) => l.productId))) ?? new Set<string>();
      const choice = await chooseDiscounts(data, {
        typed: request.couponCode,
        phone: request.customerPhone,
        lines: lines.filter((l) => !gifts.has(l.productId)).map((l) => ({ productId: l.productId, quantity: l.quantity, unitPriceMinor: l.unitPriceMinor, lineTotalMinor: l.unitPriceMinor * BigInt(l.quantity) })),
        currency,
        delivery: { feeMinor: zone.feeMinor, freeThresholdMinor: zone.freeThresholdMinor },
        now,
      });
      if (choice.typedError !== undefined) throw choice.typedError;

      const tendered = await applyTenders(tenders, {
        compute: (paymentMethod, pointsMinor) =>
          computeQuote({ currency, lines, zone, discounts: choice.rules, collections: choice.collections, paymentMethod, cod: codTermsOf(setup), tax, giftProductIds: gifts, pointsMinor }),
        method: request.paymentMethod,
        codes: request.giftCardCodes ?? [],
        redeem: request.redeem,
        giftProductIds: gifts,
        at: now,
      });
      const quote = tendered.quote;
      // An order the cards cover needs no payment method, so no method of the store's is asked for.
      if (quote.paidByGift !== true) requireOffered(setup, quote, request);
      if (delivery.slot !== undefined && !(await data.bookSlot({ orderId, slotId: delivery.slot.id, at: now }))) throw new AppError('conflict', 'checkout.slot_full');
      if (quote.couponId !== null) {
        const refused = await data.holdDiscounts({
          orderId,
          phone: request.customerPhone ?? '',
          primaryId: quote.couponId,
          // What the coupons took: the points are not a discount of theirs.
          discountMinor: quote.discountMinor - (quote.pointsMinor ?? 0n),
          applied: quote.discounts.map((d) => ({ couponId: d.couponId, amountMinor: d.amountMinor })),
          at: now,
        });
        if (refused === 'already_held') throw new AppError('conflict', 'checkout.coupon_already_held');
        if (refused !== undefined) throw new AppError('conflict', refused.why === 'used_up' ? 'checkout.coupon_used_up' : 'checkout.coupon_customer_limit');
      }
      await commitTenders(tenders, orderId, tendered, now);
      return { ...quote, delivery: delivery.snapshot };
    },

    retakeCoupon: (orderId) => data.retakeCoupon(orderId),

    async releaseHold(orderId): Promise<void> {
      await data.releaseCoupon(orderId, clock.now());
      await data.releaseSlot(orderId, clock.now());
      await tenders?.releaseCards(orderId, clock.now());
      await tenders?.releaseRedemption(orderId, clock.now());
    },
  };
}
