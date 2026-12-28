// What the checkout page shows a shopper (spec 10.2): the lines at today's prices, the zones and methods
// to pick from, and the totals for the pick, coupon included. One function, with no session in it, so the
// page that is opened and the page that is submitted work out the same figures from the same answers.
// The order itself is priced again by `CheckoutHold` inside the order's transaction (hold.ts): this is the preview.
import { AppError, type ErrorKind } from '../../../kernel/errors.ts';
import { normalizePhoneFor } from '../../../kernel/phone.ts';
import { isCurrencyCode, type CurrencyCode } from '../../../kernel/money/currencies.ts';
import { DEFAULT_PAYMENT_METHOD, methodsOffered } from '../../orders/index.ts';
import type { PaymentMethod, Quote } from '../domain/quote.ts';
import { codTermsOf } from './hold.ts';
import { applyTenders, type Tendered, type TenderAsk, type Tenders } from './tenders.ts';
import { computeQuote, type PricedLine } from '../domain/totals.ts';
import { priceLine } from './line-pricing.ts';
import type { CartNotice } from './cart.ts';
import type { AddonGroupFacts } from '../domain/addons.ts';
import { chooseDiscounts } from './discounts.ts';
import { hm } from './delivery.ts';
import { previewDelivery } from './delivery-preview.ts';
import { cartWeightGrams } from '../domain/rates.ts';
import type { ShippingReads } from './shipping-ports.ts';
import type { CheckoutTx, DiscountReads, VariantFacts } from './ports.ts';
import { typedCouponCode } from '../domain/refs.ts';
import type { SessionData, SessionLine } from './session-ports.ts';

export interface PageLine {
  readonly variantId: string;
  readonly titleAr: string;
  readonly titleEn: string;
  readonly variantTitleAr: string;
  readonly variantTitleEn: string;
  readonly imageSrc: string | null;
  readonly quantity: number;
  readonly unitPriceMinor: string;
  readonly lineTotalMinor: string;
  /** The add-ons chosen (their price differences are inside the unit price), the shopper's note, and the unit of a weight line. */
  readonly addons: readonly { readonly nameAr: string; readonly nameEn: string; readonly groupNameAr: string; readonly groupNameEn: string; readonly deltaMinor: string }[];
  readonly note: string;
  readonly unitAr: string;
  readonly unitEn: string;
  readonly preorder: boolean;
}

export interface PageZone {
  readonly id: string;
  readonly nameAr: string;
  readonly nameEn: string;
  readonly feeMinor: string;
}

/** How the order will reach the shopper, as the page lets them choose it (spec 18.7). `''` is the zone's own method / no pickup / no slot. */
export interface PageDelivery {
  readonly mode: 'delivery' | 'pickup';
  readonly methods: readonly { readonly id: string; readonly nameAr: string; readonly nameEn: string; readonly feeMinor: string; readonly freeThresholdMinor: string | null }[];
  readonly methodId: string;
  readonly pickups: readonly { readonly id: string; readonly nameAr: string; readonly nameEn: string; readonly address: string }[];
  readonly pickupId: string;
  readonly slots: readonly { readonly id: string; readonly date: string; readonly starts: string; readonly ends: string; readonly left: number }[];
  readonly slotId: string;
}

export interface PageTotals {
  readonly discountMinor: string;
  readonly subtotalMinor: string;
  readonly deliveryMinor: string;
  readonly codFeeMinor: string;
  readonly totalMinor: string;
  /** The tax the total carries (spec 18.8); absent for a store that is not registered. */
  readonly tax?: { readonly rate: string; readonly inclusive: boolean; readonly taxMinor: string };
  /** What gift cards pay of the total, and what points took off (inside the discount); absent when nothing (spec 18.14). */
  readonly giftMinor?: string;
  readonly pointsMinor?: string;
}

/** What the shopper picked on the page, as typed: a zone, a method, a coupon code. Anything may be missing or wrong. */
export interface Selection {
  readonly zoneId?: string | undefined;
  readonly method?: string | undefined;
  /** The delivery method of the zone, the pickup location and the slot (spec 18.7). */
  readonly methodId?: string | undefined;
  readonly pickupId?: string | undefined;
  readonly slotId?: string | undefined;
  readonly coupon?: string | undefined;
  /** The shopper's phone as the order will carry it, once typed: the discounts about the customer need it (until then they pass). */
  readonly phone?: string | undefined;
  /** Gift card codes (only ever posted, never read from an address) and the points of a verified shopper (spec 18.14). */
  readonly giftCodes?: readonly string[] | undefined;
  readonly redeem?: TenderAsk['redeem'] | undefined;
  /** The points as typed, and the address asking: the sessions use them for who is verified and for the limit on wrong codes. */
  readonly redeemPoints?: string | undefined;
  readonly ip?: string | undefined;
}

/** The questions the preview asks of storage: the same few the page's own transaction answers. */
export type PreviewReads = Pick<CheckoutTx, 'variants' | 'addonGroups' | 'lineQuantityCap' | 'activeZones' | 'paymentSetup' | keyof DiscountReads> & Partial<Pick<CheckoutTx, 'taxFacts'>> & ShippingReads & Pick<SessionData, 'shopFacts' | 'tenders'>;

export interface QuotePreview {
  /** The shop's names, read with the rest of its facts. */
  readonly shop: { readonly nameAr: string; readonly nameEn: string };
  readonly currency: CurrencyCode;
  readonly lines: readonly PageLine[];
  readonly notices: readonly CartNotice[];
  readonly zones: readonly PageZone[];
  readonly delivery: PageDelivery;
  /** The zone the totals are for: the one picked, else the first. Absent when the store has none. */
  readonly zone: PageZone | undefined;
  readonly methods: readonly PaymentMethod[];
  readonly method: PaymentMethod;
  /** Absent when there is nothing to buy or nowhere to deliver. */
  readonly totals: PageTotals | undefined;
  readonly whatsapp: string;
  /** Why the typed coupon does not apply (the totals are then without it); absent when none was typed or it applies. */
  readonly couponError: { readonly kind: ErrorKind; readonly code: string } | undefined;
  /** Why the gift card or the points typed were not applied (the totals are then without them). */
  readonly giftError: { readonly kind: ErrorKind; readonly code: string } | undefined;
  readonly paidByGift: boolean;
}

/** The line as the order would price it; undefined when it no longer can be (its add-ons or its quantity are not allowed now). */
function pricedOne(f: VariantFacts, groups: readonly AddonGroupFacts[], line: SessionLine, cap: number): PricedLine | undefined {
  try {
    return priceLine(f, groups, line, cap);
  } catch (error) {
    if (error instanceof AppError) return undefined;
    throw error;
  }
}

/** Why the typed code does not apply: it is refused, or it is fine but another discount that does not combine with it is worth more. */
function couponErrorOf(refused: AppError | undefined, typed: string | undefined, quote: Quote | undefined): QuotePreview['couponError'] {
  if (refused !== undefined) return refused.kind === 'internal' ? undefined : { kind: refused.kind, code: refused.code };
  if (typedCouponCode(typed) === undefined || quote === undefined) return undefined;
  return quote.discounts.some((d) => d.viaCode) ? undefined : { kind: 'conflict', code: 'checkout.coupon_not_applied' };
}

type TenderPreview = { readonly tendered: Tendered; readonly error: QuotePreview['giftError'] };

/** The tenders applied for the page: a refusal of a code or of points leaves the totals without them and says why. */
async function previewTenders(tenders: Tenders | undefined, ask: TenderAsk): Promise<TenderPreview> {
  try {
    return { tendered: await applyTenders(tenders, ask), error: undefined };
  } catch (error) {
    if (!(error instanceof AppError) || error.kind === 'internal') throw error;
    return { tendered: await applyTenders(tenders, { ...ask, codes: [], redeem: undefined }), error: { kind: error.kind, code: error.code } };
  }
}

export async function previewQuote(reads: PreviewReads, sessionLines: readonly SessionLine[], selection: Selection, now: Date): Promise<QuotePreview> {
  const facts = await reads.shopFacts();
  if (facts.currency === undefined || !isCurrencyCode(facts.currency)) throw new AppError('internal', 'checkout.store_currency_missing');
  const currency = facts.currency;
  const found = new Map((await reads.variants(sessionLines.map((l) => l.variantId))).map((f) => [f.variantId, f]));
  const lines: PageLine[] = [];
  const priced: PricedLine[] = [];
  const weighed: { quantity: number; soldByWeight: boolean; weightGrams: number | null }[] = [];
  const notices: CartNotice[] = [];
  const groups = await reads.addonGroups([...new Set([...found.values()].map((f) => f.productId))]);
  const cap = await reads.lineQuantityCap();
  for (const line of sessionLines) {
    const f = found.get(line.variantId);
    if (f === undefined) continue;
    const named = { variantId: f.variantId, titleAr: f.titleAr, titleEn: f.titleEn };
    if (!f.published) notices.push({ code: 'checkout.cart_line_removed_unavailable', ...named });
    else if (f.available === 0 && !f.preorder) notices.push({ code: 'checkout.cart_line_removed_sold_out', ...named });
    else {
      const one = pricedOne(f, groups, line, cap);
      if (one === undefined) {
        notices.push({ code: 'checkout.cart_addons_changed', ...named });
        continue;
      }
      lines.push({
        variantId: f.variantId,
        titleAr: f.titleAr,
        titleEn: f.titleEn,
        variantTitleAr: f.variantTitleAr,
        variantTitleEn: f.variantTitleEn,
        imageSrc: f.imageSrc,
        quantity: line.quantity,
        unitPriceMinor: one.unitPriceMinor.toString(),
        lineTotalMinor: (one.unitPriceMinor * BigInt(line.quantity)).toString(),
        addons: (one.addons ?? []).map((a) => ({ nameAr: a.nameAr, nameEn: a.nameEn, groupNameAr: a.groupNameAr, groupNameEn: a.groupNameEn, deltaMinor: a.deltaMinor.toString() })),
        note: one.note ?? '',
        unitAr: one.unitAr ?? '',
        unitEn: one.unitEn ?? '',
        preorder: f.preorder,
      });
      priced.push(one);
      weighed.push({ quantity: line.quantity, soldByWeight: f.rule.soldByWeight, weightGrams: f.weightGrams });
    }
  }
  const setup = await reads.paymentSetup();
  const tax = await reads.taxFacts?.([...new Set(priced.map((l) => l.productId))]);
  const subtotalMinor = priced.reduce((sum, l) => sum + l.unitPriceMinor * BigInt(l.quantity), 0n);
  const chosen = await previewDelivery(reads, { zoneId: selection.zoneId, methodId: selection.methodId, pickupId: selection.pickupId, slotId: selection.slotId }, { weightGrams: cartWeightGrams(weighed), subtotalMinor }, now);
  const terms = chosen.terms;
  const gifts = (await reads.tenders?.giftProducts(priced.map((l) => l.productId))) ?? new Set<string>();
  const choice =
    terms === undefined || priced.length === 0
      ? undefined
      : await chooseDiscounts(reads, {
          typed: selection.coupon,
          phone: normalizePhoneFor(selection.phone ?? '', currency) ?? undefined,
          lines: priced.filter((l) => !gifts.has(l.productId)).map((l) => ({ productId: l.productId, quantity: l.quantity, unitPriceMinor: l.unitPriceMinor, lineTotalMinor: l.unitPriceMinor * BigInt(l.quantity) })),
          currency,
          delivery: { feeMinor: terms.feeMinor, freeThresholdMinor: terms.freeThresholdMinor },
          now,
        });
  const quoteFor = (paymentMethod: PaymentMethod, pointsMinor = 0n): Quote | undefined =>
    terms === undefined || priced.length === 0
      ? undefined
      : computeQuote({
          currency,
          lines: priced,
          zone: terms,
          discounts: choice?.rules ?? [],
          collections: choice?.collections ?? new Map(),
          paymentMethod,
          cod: codTermsOf(setup),
          tax,
          giftProductIds: gifts,
          pointsMinor,
        });
  // The limits read the total before the method's own fee, which no method changes: so what is offered is known before the pick.
  const base = quoteFor(DEFAULT_PAYMENT_METHOD);
  const methods = methodsOffered(setup, base === undefined ? undefined : base.totalMinor - base.codFeeMinor);
  const method = methods.find((m) => m === selection.method) ?? methods[0] ?? DEFAULT_PAYMENT_METHOD;
  const applied =
    base === undefined
      ? undefined
      : await previewTenders(reads.tenders, { compute: (m, points) => quoteFor(m, points) ?? base, method, codes: selection.giftCodes ?? [], redeem: selection.redeem, giftProductIds: gifts, at: now });
  const quote = applied?.tendered.quote;
  const zones = chosen.zones.map((z) => ({ id: z.id, nameAr: z.nameAr, nameEn: z.nameEn, feeMinor: z.feeMinor.toString() }));
  return {
    shop: { nameAr: facts.nameAr, nameEn: facts.nameEn },
    currency,
    lines,
    notices,
    zones,
    zone: zones.find((z) => z.id === chosen.zone?.id),
    delivery: {
      mode: chosen.pickup === undefined ? 'delivery' : 'pickup',
      methods: chosen.methods.map((m) => ({ id: m.method.id ?? '', nameAr: m.method.nameAr, nameEn: m.method.nameEn, feeMinor: m.feeMinor.toString(), freeThresholdMinor: m.freeThresholdMinor?.toString() ?? null })),
      methodId: chosen.method?.method.id ?? '',
      pickups: chosen.pickups.map((p) => ({ id: p.id, nameAr: p.nameAr, nameEn: p.nameEn, address: p.address })),
      pickupId: chosen.pickup?.id ?? '',
      slots: chosen.slots.map((x) => ({ id: x.id, date: x.date, starts: hm(x.starts), ends: hm(x.ends), left: x.capacity - x.booked })),
      slotId: chosen.slot?.id ?? '',
    },
    methods,
    method,
    totals:
      quote === undefined
        ? undefined
        : { discountMinor: quote.discountMinor.toString(), subtotalMinor: quote.subtotalMinor.toString(), deliveryMinor: quote.deliveryMinor.toString(), codFeeMinor: quote.codFeeMinor.toString(), totalMinor: quote.totalMinor.toString(), ...(quote.giftMinor === undefined ? {} : { giftMinor: quote.giftMinor.toString() }), ...(quote.pointsMinor === undefined ? {} : { pointsMinor: quote.pointsMinor.toString() }), ...(quote.tax === undefined ? {} : { tax: { rate: quote.tax.rate, inclusive: quote.tax.inclusive, taxMinor: quote.tax.taxMinor.toString() } }) },
    whatsapp: facts.whatsappNumber,
    couponError: couponErrorOf(choice?.typedError, selection.coupon, quote),
    giftError: applied?.error,
    paidByGift: quote?.paidByGift === true,
  };
}
