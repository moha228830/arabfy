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
import type { HoldData, HoldDataFactory, VariantFacts, ZoneRecord } from './ports.ts';

export interface HoldDeps<Scope> {
  readonly data: HoldDataFactory<Scope>;
  readonly clock?: Clock;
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

async function pricedLines(data: HoldData, request: QuoteRequest): Promise<readonly PricedLine[]> {
  const ids = request.lines.map((l) => l.variantId);
  // An id that is not even a UUID names nothing; the database is not asked.
  const found = new Map<string, VariantFacts>();
  for (const facts of await data.variants(ids.filter(isUuid))) found.set(facts.variantId.toLowerCase(), facts);
  const facts = [...found.values()];
  const groups = await data.addonGroups([...new Set(facts.map((f) => f.productId))]);
  const cap = await data.lineQuantityCap();
  return request.lines.map((line) => {
    const f = found.get(line.variantId.toLowerCase());
    if (f === undefined) throw new AppError('invalid', 'checkout.variant_unknown');
    return priceLine(f, groups, line, cap);
  });
}

async function deliveryZone(data: HoldData, zoneId: string): Promise<ZoneRecord> {
  // A store with no active zone accepts no order, whatever zone is named (spec 10.1).
  if ((await data.activeZoneCount()) === 0) throw new AppError('invalid', 'checkout.no_zones');
  const zone = isUuid(zoneId) ? await data.zone(zoneId) : undefined;
  if (zone === undefined || !zone.active) throw new AppError('invalid', 'checkout.zone_unknown');
  return zone;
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
    on: (scope, storeId) => holdOn(deps.data(scope, storeId), clock),
  };
}

function holdOn(data: HoldData, clock: Clock): HoldPort {
  return {
    async priceAndHold(orderId, request): Promise<Quote> {
      checkLines(request);
      const lines = await pricedLines(data, request);
      const zone = await deliveryZone(data, request.zoneId);
      const currency = await data.currency();
      if (currency === undefined || !isCurrencyCode(currency)) throw new AppError('internal', 'checkout.store_currency_missing');
      const setup = await data.paymentSetup();
      const now = clock.now();
      const choice = await chooseDiscounts(data, {
        typed: request.couponCode,
        phone: request.customerPhone,
        lines: lines.map((l) => ({ productId: l.productId, quantity: l.quantity, unitPriceMinor: l.unitPriceMinor, lineTotalMinor: l.unitPriceMinor * BigInt(l.quantity) })),
        currency,
        delivery: { feeMinor: zone.feeMinor, freeThresholdMinor: zone.freeThresholdMinor },
        now,
      });
      if (choice.typedError !== undefined) throw choice.typedError;

      const quote = computeQuote({
        currency,
        lines,
        zone: { id: zone.id, nameAr: zone.nameAr, nameEn: zone.nameEn, feeMinor: zone.feeMinor, freeThresholdMinor: zone.freeThresholdMinor },
        discounts: choice.rules,
        collections: choice.collections,
        paymentMethod: request.paymentMethod,
        cod: codTermsOf(setup),
      });
      requireOffered(setup, quote, request);
      if (quote.couponId !== null) {
        const refused = await data.holdDiscounts({
          orderId,
          phone: request.customerPhone ?? '',
          primaryId: quote.couponId,
          discountMinor: quote.discountMinor,
          applied: quote.discounts.map((d) => ({ couponId: d.couponId, amountMinor: d.amountMinor })),
          at: now,
        });
        if (refused === 'already_held') throw new AppError('conflict', 'checkout.coupon_already_held');
        if (refused !== undefined) throw new AppError('conflict', refused.why === 'used_up' ? 'checkout.coupon_used_up' : 'checkout.coupon_customer_limit');
      }
      return quote;
    },

    async releaseHold(orderId): Promise<void> {
      await data.releaseCoupon(orderId, clock.now());
    },
  };
}
