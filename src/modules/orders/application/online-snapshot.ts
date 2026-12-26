// What a payment hold keeps of an order that does not exist yet (spec 18.3): the request as the shopper made it,
// cleaned, and the quote it was priced at. It is stored as JSON, so every amount is a string; reading it back is
// checked, so a row that drifted from this shape stops the payment instead of making a wrong order.
import { z } from 'zod';
import { isCurrencyCode } from '../../../kernel/money/currencies.ts';
import { isPaymentMethod } from '../domain/payment-methods.ts';
import { isChannel } from '../domain/types.ts';
import type { Quote, QuotedLine, RequestedLine } from './checkout.ts';
import type { Placement } from './place-steps.ts';

const MONEY = z.string().regex(/^\d{1,18}$/u);
const LINE = z.strictObject({
  variantId: z.string(),
  productId: z.string(),
  quantity: z.number().int().positive(),
  unitPriceMinor: MONEY,
  lineTotalMinor: MONEY,
  titleAr: z.string(),
  titleEn: z.string(),
  variantTitleAr: z.string(),
  variantTitleEn: z.string(),
  sku: z.string().nullable(),
  addons: z.array(z.strictObject({ optionId: z.string(), groupNameAr: z.string(), groupNameEn: z.string(), nameAr: z.string(), nameEn: z.string(), deltaMinor: MONEY })).optional(),
  note: z.string().optional(),
  unitAr: z.string().optional(),
  unitEn: z.string().optional(),
});

const SNAPSHOT = z.strictObject({
  version: z.literal(1),
  orderId: z.string(),
  trackingToken: z.string(),
  channel: z.string().refine(isChannel),
  language: z.enum(['ar', 'en']),
  ip: z.string(),
  customer: z.strictObject({ name: z.string(), phone: z.string(), email: z.string() }),
  address: z.strictObject({ city: z.string(), line1: z.string(), line2: z.string(), notes: z.string() }),
  request: z.strictObject({
    lines: z.array(z.strictObject({ variantId: z.string(), quantity: z.number().int().positive(), addonOptionIds: z.array(z.string()).optional(), note: z.string().optional(), ceiling: z.number().int().positive().optional() })),
    zoneId: z.string(),
    paymentMethod: z.string().refine(isPaymentMethod),
    couponCode: z.string().optional(),
  }),
  quote: z.strictObject({
    currency: z.string().refine(isCurrencyCode),
    lines: z.array(LINE),
    subtotalMinor: MONEY,
    discountMinor: MONEY,
    deliveryMinor: MONEY,
    codFeeMinor: MONEY,
    totalMinor: MONEY,
    zoneId: z.string(),
    zoneNameAr: z.string(),
    zoneNameEn: z.string(),
    zoneFeeMinor: MONEY,
    couponId: z.string().nullable(),
    // Added with the discount engine (m23): a snapshot kept before it has none.
    discounts: z
      .array(z.strictObject({ couponId: z.string(), code: z.string().nullable(), title: z.string(), kind: z.enum(['percent', 'fixed', 'free_shipping', 'buy_x_get_y']), amountMinor: MONEY, freeShipping: z.boolean(), viaCode: z.boolean() }))
      .default([]),
  }),
});

export type OrderSnapshot = z.infer<typeof SNAPSHOT>;

/** The request and the quote of a placement as JSON the hold keeps. */
export function snapshotOf(placement: Placement, quote: Quote): OrderSnapshot {
  const { couponCode } = placement.request;
  return {
    version: 1,
    orderId: placement.orderId,
    trackingToken: placement.trackingToken,
    channel: placement.channel,
    language: placement.language,
    ip: placement.ip,
    customer: placement.customer,
    address: { city: placement.address.city, line1: placement.address.line1, line2: placement.address.line2 ?? '', notes: placement.address.notes ?? '' },
    request: { lines: placement.request.lines.map((l) => ({ variantId: l.variantId, quantity: l.quantity, ...(l.addonOptionIds === undefined ? {} : { addonOptionIds: [...l.addonOptionIds] }), ...(l.note === undefined ? {} : { note: l.note }), ...(l.ceiling === undefined ? {} : { ceiling: l.ceiling }) })), zoneId: placement.request.zoneId, paymentMethod: placement.request.paymentMethod, ...(couponCode === undefined ? {} : { couponCode }) },
    quote: {
      currency: quote.currency,
      lines: quote.lines.map(({ addons, ...l }) => ({ ...l, unitPriceMinor: l.unitPriceMinor.toString(), lineTotalMinor: l.lineTotalMinor.toString(), ...(addons === undefined ? {} : { addons: addons.map((a) => ({ ...a, deltaMinor: a.deltaMinor.toString() })) }) })),
      subtotalMinor: quote.subtotalMinor.toString(),
      discountMinor: quote.discountMinor.toString(),
      deliveryMinor: quote.deliveryMinor.toString(),
      codFeeMinor: quote.codFeeMinor.toString(),
      totalMinor: quote.totalMinor.toString(),
      zoneId: quote.zoneId,
      zoneNameAr: quote.zoneNameAr,
      zoneNameEn: quote.zoneNameEn,
      zoneFeeMinor: quote.zoneFeeMinor.toString(),
      couponId: quote.couponId,
      discounts: quote.discounts.map((d) => ({ ...d, amountMinor: d.amountMinor.toString() })),
    },
  };
}

/** Reads a stored snapshot; throws when it is not one. */
export function parseSnapshot(value: unknown): OrderSnapshot {
  return SNAPSHOT.parse(value);
}

type StoredLine = OrderSnapshot['quote']['lines'][number];

/** A stored line as the quote's own type: the optional parts are there only when the line has them. */
function quotedLineOf(l: StoredLine): QuotedLine {
  return {
    variantId: l.variantId,
    productId: l.productId,
    quantity: l.quantity,
    unitPriceMinor: BigInt(l.unitPriceMinor),
    lineTotalMinor: BigInt(l.lineTotalMinor),
    titleAr: l.titleAr,
    titleEn: l.titleEn,
    variantTitleAr: l.variantTitleAr,
    variantTitleEn: l.variantTitleEn,
    sku: l.sku,
    ...(l.addons === undefined ? {} : { addons: l.addons.map((a) => ({ ...a, deltaMinor: BigInt(a.deltaMinor) })) }),
    ...(l.note === undefined ? {} : { note: l.note }),
    ...(l.unitAr === undefined ? {} : { unitAr: l.unitAr }),
    ...(l.unitEn === undefined ? {} : { unitEn: l.unitEn }),
  };
}

/** The lines of a stored request, as the placement keeps them. */
export function requestLinesOf(snapshot: OrderSnapshot): readonly RequestedLine[] {
  return snapshot.request.lines.map((l) => ({
    variantId: l.variantId,
    quantity: l.quantity,
    ...(l.addonOptionIds === undefined ? {} : { addonOptionIds: l.addonOptionIds }),
    ...(l.note === undefined ? {} : { note: l.note }),
    ...(l.ceiling === undefined ? {} : { ceiling: l.ceiling }),
  }));
}

export function quoteOf(snapshot: OrderSnapshot): Quote {
  const q = snapshot.quote;
  if (!isCurrencyCode(q.currency)) throw new RangeError('currency');
  return {
    currency: q.currency,
    lines: q.lines.map(quotedLineOf),
    subtotalMinor: BigInt(q.subtotalMinor),
    discountMinor: BigInt(q.discountMinor),
    deliveryMinor: BigInt(q.deliveryMinor),
    codFeeMinor: BigInt(q.codFeeMinor),
    totalMinor: BigInt(q.totalMinor),
    zoneId: q.zoneId,
    zoneNameAr: q.zoneNameAr,
    zoneNameEn: q.zoneNameEn,
    zoneFeeMinor: BigInt(q.zoneFeeMinor),
    couponId: q.couponId,
    discounts: q.discounts.map((d) => ({ ...d, amountMinor: BigInt(d.amountMinor) })),
  };
}
