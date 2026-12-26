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
import { computeQuote, type PricedLine } from '../domain/totals.ts';
import { priceLine } from './line-pricing.ts';
import type { CartNotice } from './cart.ts';
import type { AddonGroupFacts } from '../domain/addons.ts';
import { chooseDiscounts } from './discounts.ts';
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

export interface PageTotals {
  readonly discountMinor: string;
  readonly subtotalMinor: string;
  readonly deliveryMinor: string;
  readonly codFeeMinor: string;
  readonly totalMinor: string;
}

/** What the shopper picked on the page, as typed: a zone, a method, a coupon code. Anything may be missing or wrong. */
export interface Selection {
  readonly zoneId?: string | undefined;
  readonly method?: string | undefined;
  readonly coupon?: string | undefined;
  /** The shopper's phone as the order will carry it, once typed: the discounts about the customer need it (until then they pass). */
  readonly phone?: string | undefined;
}

/** The questions the preview asks of storage: the same few the page's own transaction answers. */
export type PreviewReads = Pick<CheckoutTx, 'variants' | 'addonGroups' | 'lineQuantityCap' | 'activeZones' | 'paymentSetup' | keyof DiscountReads> & Pick<SessionData, 'shopFacts'>;

export interface QuotePreview {
  /** The shop's names, read with the rest of its facts. */
  readonly shop: { readonly nameAr: string; readonly nameEn: string };
  readonly currency: CurrencyCode;
  readonly lines: readonly PageLine[];
  readonly notices: readonly CartNotice[];
  readonly zones: readonly PageZone[];
  /** The zone the totals are for: the one picked, else the first. Absent when the store has none. */
  readonly zone: PageZone | undefined;
  readonly methods: readonly PaymentMethod[];
  readonly method: PaymentMethod;
  /** Absent when there is nothing to buy or nowhere to deliver. */
  readonly totals: PageTotals | undefined;
  readonly whatsapp: string;
  /** Why the typed coupon does not apply (the totals are then without it); absent when none was typed or it applies. */
  readonly couponError: { readonly kind: ErrorKind; readonly code: string } | undefined;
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

export async function previewQuote(reads: PreviewReads, sessionLines: readonly SessionLine[], selection: Selection, now: Date): Promise<QuotePreview> {
  const facts = await reads.shopFacts();
  if (facts.currency === undefined || !isCurrencyCode(facts.currency)) throw new AppError('internal', 'checkout.store_currency_missing');
  const currency = facts.currency;
  const found = new Map((await reads.variants(sessionLines.map((l) => l.variantId))).map((f) => [f.variantId, f]));
  const lines: PageLine[] = [];
  const priced: PricedLine[] = [];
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
    }
  }
  const zoneRecords = await reads.activeZones();
  const setup = await reads.paymentSetup();
  const zoneRecord = zoneRecords.find((z) => z.id === selection.zoneId?.toLowerCase()) ?? zoneRecords[0];
  const choice =
    zoneRecord === undefined || priced.length === 0
      ? undefined
      : await chooseDiscounts(reads, {
          typed: selection.coupon,
          phone: normalizePhoneFor(selection.phone ?? '', currency) ?? undefined,
          lines: priced.map((l) => ({ productId: l.productId, quantity: l.quantity, unitPriceMinor: l.unitPriceMinor, lineTotalMinor: l.unitPriceMinor * BigInt(l.quantity) })),
          currency,
          delivery: { feeMinor: zoneRecord.feeMinor, freeThresholdMinor: zoneRecord.freeThresholdMinor },
          now,
        });
  const quoteFor = (paymentMethod: PaymentMethod): Quote | undefined =>
    zoneRecord === undefined || priced.length === 0
      ? undefined
      : computeQuote({
          currency,
          lines: priced,
          zone: { id: zoneRecord.id, nameAr: zoneRecord.nameAr, nameEn: zoneRecord.nameEn, feeMinor: zoneRecord.feeMinor, freeThresholdMinor: zoneRecord.freeThresholdMinor },
          discounts: choice?.rules ?? [],
          collections: choice?.collections ?? new Map(),
          paymentMethod,
          cod: codTermsOf(setup),
        });
  // The limits read the total before the method's own fee, which no method changes: so what is offered is known before the pick.
  const base = quoteFor(DEFAULT_PAYMENT_METHOD);
  const methods = methodsOffered(setup, base === undefined ? undefined : base.totalMinor - base.codFeeMinor);
  const method = methods.find((m) => m === selection.method) ?? methods[0] ?? DEFAULT_PAYMENT_METHOD;
  const quote = quoteFor(method);
  const zones = zoneRecords.map((z) => ({ id: z.id, nameAr: z.nameAr, nameEn: z.nameEn, feeMinor: z.feeMinor.toString() }));
  return {
    shop: { nameAr: facts.nameAr, nameEn: facts.nameEn },
    currency,
    lines,
    notices,
    zones,
    zone: zones.find((z) => z.id === zoneRecord?.id),
    methods,
    method,
    totals:
      quote === undefined
        ? undefined
        : { discountMinor: quote.discountMinor.toString(), subtotalMinor: quote.subtotalMinor.toString(), deliveryMinor: quote.deliveryMinor.toString(), codFeeMinor: quote.codFeeMinor.toString(), totalMinor: quote.totalMinor.toString() },
    whatsapp: facts.whatsappNumber,
    couponError: couponErrorOf(choice?.typedError, selection.coupon, quote),
  };
}
