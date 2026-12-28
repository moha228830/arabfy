// The shapes the sales routes answer with, as the panel reads them (src/modules/orders/domain/types.ts and
// src/modules/checkout/application/merchant.ts, as the routes send them). Money is text of minor units and stays
// text. Statuses are plain words: a status the server adds later is drawn as the word itself, not refused.
import './zod-setup.ts';
import { z } from 'zod';
import { Delivery, NO_DELIVERY, Shipment } from './shipping-schemas.ts';

const DATE = z.string();
const MONEY = z.string();

export const OrderSummary = z.object({
  id: z.string(),
  number: z.number(),
  status: z.string(),
  fulfilmentStatus: z.string(),
  paymentStatus: z.string(),
  paymentMethod: z.string(),
  currency: z.string(),
  totalMinor: MONEY,
  customerName: z.string(),
  phone: z.string(),
  itemCount: z.number(),
  overdue: z.boolean(),
  createdAt: DATE,
});
export type OrderSummary = z.infer<typeof OrderSummary>;

/** A page of the orders list: `next` is the cursor of the page after it, absent on the last. */
export const OrderPage = z.object({ items: z.array(OrderSummary), next: z.string().optional(), limit: z.number() });
export type OrderPage = z.infer<typeof OrderPage>;

export const OrderLine = z.object({
  id: z.string(),
  variantId: z.string(),
  productId: z.string(),
  quantity: z.number(),
  unitPriceMinor: MONEY,
  lineTotalMinor: MONEY,
  titleAr: z.string(),
  titleEn: z.string(),
  variantTitleAr: z.string(),
  variantTitleEn: z.string(),
  sku: z.string().nullable(),
  /** What the shopper chose and wrote on the line, as the order kept it (spec 18.5). */
  addons: z.array(z.object({ groupNameAr: z.string(), groupNameEn: z.string(), nameAr: z.string(), nameEn: z.string(), deltaMinor: MONEY })).default([]),
  note: z.string().default(''),
  /** The tax of the line as the order froze it; absent for a store that was not registered. */
  tax: z.object({ discountShareMinor: MONEY, taxableMinor: MONEY, taxMinor: MONEY, exempt: z.boolean() }).optional(),
  unitAr: z.string().default(''),
  unitEn: z.string().default(''),
});
export type OrderLine = z.infer<typeof OrderLine>;

// What the order sheet carries (spec 10.5): the order as stored, without what the server works out for the buttons.
export const OrderBase = z.object({
  id: z.string(),
  number: z.number(),
  status: z.string(),
  fulfilmentStatus: z.string(),
  paymentStatus: z.string(),
  paymentMethod: z.string(),
  /** The zone and the method as they were named the day the order was placed (ORD-27). */
  zoneName: z.object({ ar: z.string(), en: z.string() }),
  zoneFeeMinor: MONEY.nullable(),
  paymentMethodName: z.object({ ar: z.string(), en: z.string() }),
  deliveryAttempts: z.number(),
  currency: z.string(),
  subtotalMinor: MONEY,
  discountMinor: MONEY,
  deliveryMinor: MONEY,
  codFeeMinor: MONEY,
  totalMinor: MONEY,
  /** The tax of the order as it was frozen at placement; absent for a store that was not registered. */
  tax: z.object({ rate: z.string(), inclusive: z.boolean(), taxMinor: MONEY, addedMinor: MONEY, deliveryMinor: MONEY }).optional(),
  customer: z.object({ name: z.string(), phone: z.string(), email: z.string() }),
  language: z.string(),
  address: z.object({ city: z.string(), line1: z.string(), line2: z.string(), notes: z.string() }),
  courier: z.object({ name: z.string(), trackingNumber: z.string() }),
  lines: z.array(OrderLine),
  /** How it reaches the shopper, and the parcels it is split in (spec 18.7); an order of before reads as plain delivery with none. */
  delivery: Delivery.default(NO_DELIVERY),
  shipments: z.array(Shipment).default([]),
  confirmDeadline: DATE,
  confirmedAt: DATE.nullable(),
  completedAt: DATE.nullable(),
  refund: z.object({ amountMinor: MONEY, at: DATE }).nullable(),
  restocked: z.boolean(),
  /** How the return ended (ORD-28); null until the order is returned. */
  returnOutcome: z.object({ kind: z.enum(['undelivered', 'after_delivery']), restocked: z.boolean(), refundMinor: MONEY, reason: z.string(), at: DATE }).nullable(),
  version: z.number(),
  createdAt: DATE,
  updatedAt: DATE,
  /** How many orders this phone number has had returned (spec 10.2): a warning when above zero. */
  phoneReturns: z.number(),
});
export type OrderBase = z.infer<typeof OrderBase>;

export const OrderDetail = OrderBase.extend({
  /** Where the storefront session that placed it came from; absent for any other order. */
  traffic: z.object({ source: z.string(), utmSource: z.string(), utmMedium: z.string(), utmCampaign: z.string() }).optional(),
  /** What the server lets the merchant do now: the panel draws these and nothing else. */
  allowedActions: z.array(z.string()),
  /** What each parcel may do now, by its id: the panel draws these buttons and nothing else. */
  shipmentActions: z.record(z.string(), z.array(z.string())).default({}),
  correctionsClosed: z.boolean(),
  overdue: z.boolean(),
});
export type OrderDetail = z.infer<typeof OrderDetail>;

export const HistoryEntry = z.object({
  at: DATE,
  actorKind: z.string(),
  actorId: z.string(),
  machine: z.string(),
  from: z.string().nullable(),
  to: z.string(),
  action: z.string(),
  reason: z.string(),
});
export type HistoryEntry = z.infer<typeof HistoryEntry>;

export const OrderSheet = z.object({ order: OrderBase, notAnInvoice: z.object({ ar: z.string(), en: z.string() }) });
export type OrderSheet = z.infer<typeof OrderSheet>;

export const WhatsappLink = z.object({ url: z.string(), message: z.string() });
export type WhatsappLink = z.infer<typeof WhatsappLink>;

export const CollectionList = z.object({
  currency: z.string().nullable(),
  totalDueMinor: MONEY,
  orders: z.array(z.object({ id: z.string(), number: z.number(), customerName: z.string(), phone: z.string(), dueMinor: MONEY, currency: z.string() })),
});
export type CollectionList = z.infer<typeof CollectionList>;

export const OrderSettings = z.object({
  confirmTimeoutHours: z.number(),
  lineQuantityCap: z.number(),
  autoConfirm: z.boolean(),
  manualPaymentInstructions: z.string(),
  manualPaymentInstructionsEn: z.string(),
  whatsappButton: z.boolean(),
  whatsappNumber: z.string(),
});
export type OrderSettings = z.infer<typeof OrderSettings>;

export const BlockedPhone = z.object({ id: z.string(), phone: z.string(), reason: z.string(), createdAt: DATE });
export type BlockedPhone = z.infer<typeof BlockedPhone>;

export const Coupon = z.object({
  id: z.string(),
  /** `null` for an automatic discount: it has no code to type. */
  code: z.string().nullable(),
  title: z.string(),
  kind: z.string(),
  percent: z.string().nullable(),
  amountMinor: MONEY.nullable(),
  buyQuantity: z.number().nullable(),
  getQuantity: z.number().nullable(),
  getPercent: z.string().nullable(),
  scope: z.string(),
  scopeIds: z.array(z.string()),
  combinable: z.boolean(),
  automatic: z.boolean(),
  active: z.boolean(),
  maxUses: z.number().nullable(),
  usedCount: z.number(),
  startsAt: DATE.nullable(),
  expiresAt: DATE.nullable(),
  minSubtotalMinor: MONEY.nullable(),
  minQuantity: z.number().nullable(),
  firstOrderOnly: z.boolean(),
  segmentId: z.string().nullable(),
  perCustomerLimit: z.number().nullable(),
  createdAt: DATE,
});
export type Coupon = z.infer<typeof Coupon>;

export const Zone = z.object({
  id: z.string(),
  nameAr: z.string(),
  nameEn: z.string(),
  feeMinor: MONEY,
  freeThresholdMinor: MONEY.nullable(),
  active: z.boolean(),
  createdAt: DATE,
});
export type Zone = z.infer<typeof Zone>;

const cursorPage = <T extends z.ZodType>(item: T) => z.object({ items: z.array(item), next: z.string().optional() });
export const CouponPage = cursorPage(Coupon);
export const ZonePage = cursorPage(Zone);

export const CheckoutSettings = z.object({ codFeeEnabled: z.boolean(), codFeeMinor: MONEY, activeZones: z.number() });
export type CheckoutSettings = z.infer<typeof CheckoutSettings>;

// The «المدفوعات» section of an order (spec 18.3): the ledger rows, the partial refunds and what can still go back.
const Actor = z.object({ kind: z.string(), id: z.string() });

export const LedgerEntry = z.object({
  id: z.string(),
  kind: z.string(),
  amountMinor: MONEY,
  currency: z.string(),
  provider: z.string(),
  providerRef: z.string().nullable(),
  refundId: z.string().nullable(),
  actor: Actor,
  at: DATE,
});
export type LedgerEntry = z.infer<typeof LedgerEntry>;

export const Refund = z.object({
  id: z.string(),
  amountMinor: MONEY,
  shippingMinor: MONEY,
  reason: z.string(),
  actor: Actor,
  at: DATE,
  lines: z.array(z.object({ lineId: z.string(), quantity: z.number(), amountMinor: MONEY, restock: z.boolean() })),
});
export type Refund = z.infer<typeof Refund>;

export const PaymentLedger = z.object({
  currency: z.string(),
  entries: z.array(LedgerEntry),
  refunds: z.array(Refund),
  netCapturedMinor: MONEY,
  refundedMinor: MONEY,
  refundableMinor: MONEY,
  /** How much of the refundable amount came from gift cards (spec 18.14). */
  giftRefundableMinor: MONEY.default('0'),
});
export type PaymentLedger = z.infer<typeof PaymentLedger>;

export const RefundResult = z.object({ refund: Refund, refundableMinor: MONEY });
export type RefundResult = z.infer<typeof RefundResult>;

export interface RefundBody {
  readonly lines: readonly { readonly lineId: string; readonly quantity: number; readonly restock: boolean }[];
  readonly shippingMinor?: string;
  readonly reason?: string;
  readonly refundTo?: 'original' | 'gift_card';
}
