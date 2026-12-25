// What the checkout page shows a shopper (spec 10.2): the lines at today's prices, the zones and methods
// to pick from, and the totals for the pick, coupon included. One function, with no session in it, so the
// page that is opened and the page that is submitted work out the same figures from the same answers.
// The order itself is priced again by `CheckoutHold` inside the order's transaction (hold.ts): this is the preview.
import { AppError, type ErrorKind } from '../../../kernel/errors.ts';
import { isCurrencyCode, type CurrencyCode } from '../../../kernel/money/currencies.ts';
import { DEFAULT_PAYMENT_METHOD, methodsShown, type PaymentSetup } from '../../orders/index.ts';
import type { PaymentMethod } from '../domain/quote.ts';
import { computeQuote, type PricedLine } from '../domain/totals.ts';
import type { CartNotice } from './cart.ts';
import { previewCoupon } from './coupon-preview.ts';
import type { CheckoutTx } from './ports.ts';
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
}

/** The questions the preview asks of storage: the same few the page's own transaction answers. */
export type PreviewReads = Pick<CheckoutTx, 'variants' | 'activeZones' | 'codSettings' | 'couponByCode' | 'heldUses'> & Pick<SessionData, 'shopFacts'>;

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

/** Manual payment is offered when the merchant wrote instructions in either language. */
export function setupOf(facts: { readonly manualInstructionsAr: string; readonly manualInstructionsEn: string }): PaymentSetup {
  // No gateway can be installed before m20: a method paid online is not offered yet.
  return { hasInstructions: facts.manualInstructionsAr.trim() !== '' || facts.manualInstructionsEn.trim() !== '', hasGateway: false };
}

export async function previewQuote(reads: PreviewReads, sessionLines: readonly SessionLine[], selection: Selection, now: Date): Promise<QuotePreview> {
  const facts = await reads.shopFacts();
  if (facts.currency === undefined || !isCurrencyCode(facts.currency)) throw new AppError('internal', 'checkout.store_currency_missing');
  const currency = facts.currency;
  const found = new Map((await reads.variants(sessionLines.map((l) => l.variantId))).map((f) => [f.variantId, f]));
  const lines: PageLine[] = [];
  const priced: PricedLine[] = [];
  const notices: CartNotice[] = [];
  for (const line of sessionLines) {
    const f = found.get(line.variantId);
    if (f === undefined) continue;
    if (!f.published) notices.push({ code: 'checkout.cart_line_removed_unavailable', variantId: f.variantId, titleAr: f.titleAr, titleEn: f.titleEn });
    else if (f.available === 0) notices.push({ code: 'checkout.cart_line_removed_sold_out', variantId: f.variantId, titleAr: f.titleAr, titleEn: f.titleEn });
    else {
      lines.push({
        variantId: f.variantId,
        titleAr: f.titleAr,
        titleEn: f.titleEn,
        variantTitleAr: f.variantTitleAr,
        variantTitleEn: f.variantTitleEn,
        imageSrc: f.imageSrc,
        quantity: line.quantity,
        unitPriceMinor: f.priceMinor.toString(),
        lineTotalMinor: (f.priceMinor * BigInt(line.quantity)).toString(),
      });
      priced.push({ variantId: f.variantId, productId: f.productId, quantity: line.quantity, unitPriceMinor: f.priceMinor, titleAr: f.titleAr, titleEn: f.titleEn, variantTitleAr: f.variantTitleAr, variantTitleEn: f.variantTitleEn, sku: f.sku });
    }
  }
  const zoneRecords = await reads.activeZones();
  const methods = methodsShown(setupOf(facts));
  const zoneRecord = zoneRecords.find((z) => z.id === selection.zoneId?.toLowerCase()) ?? zoneRecords[0];
  const method = methods.find((m) => m === selection.method) ?? DEFAULT_PAYMENT_METHOD;
  const coupon = await previewCoupon(reads, selection.coupon, now);
  const quote =
    zoneRecord === undefined || priced.length === 0
      ? undefined
      : computeQuote({
          currency,
          lines: priced,
          zone: { id: zoneRecord.id, nameAr: zoneRecord.nameAr, nameEn: zoneRecord.nameEn, feeMinor: zoneRecord.feeMinor, freeThresholdMinor: zoneRecord.freeThresholdMinor },
          coupon: coupon.kind === 'applied' ? coupon.coupon : undefined,
          paymentMethod: method,
          cod: await reads.codSettings(),
        });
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
    couponError: coupon.kind === 'refused' ? { kind: coupon.error.kind, code: coupon.error.code } : undefined,
  };
}
