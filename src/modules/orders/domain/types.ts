// The shapes orders speaks in. Money is a whole number in the currency's smallest
// unit, written as a string in anything that crosses the wire (it can outgrow a
// JSON number) and kept as a bigint inside a use case.
import type { FulfilmentStatus, OrderAction, OrderStatus, PaymentMethod, PaymentStatus } from './machines.ts';
import type { ShipmentAction, ShipmentStatus } from './shipments.ts';

export type { PaymentMethod };
export type Language = 'ar' | 'en';

/** Where an order came from (PLT-6). The list grows with the channels the platform gains; the database holds the same list. */
export const CHANNELS = ['online_store'] as const;
export type Channel = (typeof CHANNELS)[number];

export function isChannel(value: string): value is Channel {
  return (CHANNELS as readonly string[]).includes(value);
}

/** Who did a thing: an account, a job, or the system (the worker, the auto-confirm, the shopper's own checkout). */
export interface Who {
  readonly kind: string;
  readonly id: string;
}

export interface CustomerInput {
  readonly name: string;
  readonly phone: string;
  readonly email?: string | undefined;
}

export interface AddressInput {
  readonly city: string;
  readonly line1: string;
  readonly line2?: string | undefined;
  readonly notes?: string | undefined;
}

/** The tax an order of a registered store froze (spec 18.8); every amount is minor units as text. Absent from an order of a store that was not registered. */
export interface OrderTaxView {
  readonly rate: string;
  /** Prices already held the tax. */
  readonly inclusive: boolean;
  readonly taxMinor: string;
  /** What the tax added to the total: all of it for exclusive prices, none for inclusive. */
  readonly addedMinor: string;
  readonly linesMinor: string;
  readonly deliveryMinor: string;
  readonly codFeeMinor: string;
  readonly country: string;
  readonly taxNumber: string;
  readonly seller: { readonly nameAr: string; readonly nameEn: string; readonly addressAr: string; readonly addressEn: string };
}

export interface OrderLineTaxView {
  readonly discountShareMinor: string;
  readonly taxableMinor: string;
  readonly taxMinor: string;
  readonly exempt: boolean;
}

export interface OrderLineView {
  readonly id: string;
  readonly variantId: string;
  readonly productId: string;
  readonly quantity: number;
  readonly unitPriceMinor: string;
  readonly lineTotalMinor: string;
  readonly titleAr: string;
  readonly titleEn: string;
  readonly variantTitleAr: string;
  readonly variantTitleEn: string;
  readonly sku: string | null;
  /** What the shopper chose on the line and wrote on it, as it was when the order was made; absent for a plain line (spec 18.5). */
  readonly addons?: readonly OrderLineAddon[];
  readonly note?: string;
  /** The unit of a line sold by weight; absent for a piece. */
  readonly unitAr?: string;
  readonly unitEn?: string;
  /** What the line carries in tax; absent from an order of a store that was not registered. */
  readonly tax?: OrderLineTaxView;
}

/** An add-on as the order kept it: the names and the price difference then, whatever the catalog says now. */
export interface OrderLineAddon {
  readonly groupNameAr: string;
  readonly groupNameEn: string;
  readonly nameAr: string;
  readonly nameEn: string;
  readonly deltaMinor: string;
}

/** How an order's return ended (ORD-28): before delivery or after it, whether the stock went back, and what was paid back. */
export interface ReturnOutcome {
  readonly kind: 'undelivered' | 'after_delivery';
  readonly restocked: boolean;
  readonly refundMinor: string;
  readonly reason: string;
  readonly at: Date;
}

export interface OrderView {
  readonly id: string;
  readonly number: number;
  readonly channel: Channel;
  /** Where the storefront session that placed it came from (spec 18.11); absent for any other order. */
  readonly traffic?: { readonly source: string; readonly utmSource: string; readonly utmMedium: string; readonly utmCampaign: string };
  readonly status: OrderStatus;
  readonly fulfilmentStatus: FulfilmentStatus;
  readonly paymentStatus: PaymentStatus;
  readonly paymentMethod: PaymentMethod;
  readonly deliveryAttempts: number;
  readonly currency: string;
  readonly subtotalMinor: string;
  readonly discountMinor: string;
  readonly deliveryMinor: string;
  readonly codFeeMinor: string;
  readonly totalMinor: string;
  /** The frozen tax (spec 18.8); absent for a store that was not registered. */
  readonly tax?: OrderTaxView;
  readonly zoneId: string | null;
  /** The zone and the method as they were named and priced the day the order was placed (ORD-27). */
  readonly zoneName: { readonly ar: string; readonly en: string };
  readonly zoneFeeMinor: string | null;
  /** How the order is fulfilled, as it was placed (spec 18.7): the method and its rate kind, a pickup location, a slot. */
  readonly delivery: DeliveryView;
  readonly paymentMethodName: { readonly ar: string; readonly en: string };
  readonly couponId: string | null;
  readonly customer: { readonly name: string; readonly phone: string; readonly email: string };
  readonly language: Language;
  readonly address: { readonly city: string; readonly line1: string; readonly line2: string; readonly notes: string };
  readonly courier: { readonly name: string; readonly trackingNumber: string };
  readonly lines: readonly OrderLineView[];
  /** The parcels of the order (spec 18.7); the delivery status above is derived from them. */
  readonly shipments: readonly ShipmentView[];
  readonly confirmDeadline: Date;
  readonly confirmedAt: Date | null;
  readonly completedAt: Date | null;
  readonly refund: { readonly amountMinor: string; readonly at: Date } | null;
  readonly restocked: boolean;
  /** Null until the order is returned. */
  readonly returnOutcome: ReturnOutcome | null;
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  /** How many orders this number has had returned: shown as a warning (spec 10.2). */
  readonly phoneReturns: number;
}

export interface ShipmentLineView {
  readonly orderLineId: string;
  readonly quantity: number;
}

export interface ShipmentView {
  readonly id: string;
  readonly number: number;
  readonly status: ShipmentStatus;
  readonly attempts: number;
  /** The cash of this parcel is collected (cash on delivery only). */
  readonly cashCollected: boolean;
  /** What the courier collects for this parcel on delivery: the order's total shared by the value of its lines; '0' when it is not cash on delivery or the parcel is out of the order. */
  readonly dueMinor: string;
  readonly courier: { readonly name: string; readonly trackingNumber: string };
  readonly carrierApp: string;
  readonly waybill: string;
  readonly labelUrl: string;
  readonly lines: readonly ShipmentLineView[];
}

export interface DeliveryView {
  readonly mode: 'delivery' | 'pickup';
  readonly method: { readonly ar: string; readonly en: string };
  /** Orders placed before rates existed read as a fixed rate. */
  readonly rateKind: 'fixed' | 'weight' | 'value' | 'pickup';
  readonly pickup: { readonly locationId: string; readonly name: { readonly ar: string; readonly en: string }; readonly address: string } | null;
  /** Date as YYYY-MM-DD, times as HH:MM. */
  readonly slot: { readonly date: string; readonly starts: string; readonly ends: string } | null;
}

/** An order with what the panel needs to decide: which actions it may take now, and whether it is late. */
export interface OrderDetail extends OrderView {
  readonly allowedActions: readonly OrderAction[];
  /** What each shipment may do now, by its id. */
  readonly shipmentActions: Readonly<Record<string, readonly ShipmentAction[]>>;
  /** Completed a week ago or more: corrections are closed (ORD-24). */
  readonly correctionsClosed: boolean;
  /** Confirmed and untouched for seven days (spec 10.3): shown as late, never ended by itself. */
  readonly overdue: boolean;
}

export interface OrderSummary {
  readonly id: string;
  readonly number: number;
  readonly status: OrderStatus;
  readonly fulfilmentStatus: FulfilmentStatus;
  readonly paymentStatus: PaymentStatus;
  readonly paymentMethod: PaymentMethod;
  readonly currency: string;
  readonly totalMinor: string;
  readonly customerName: string;
  readonly phone: string;
  readonly itemCount: number;
  readonly overdue: boolean;
  readonly createdAt: Date;
}

export interface OrderFilter {
  readonly status?: OrderStatus | undefined;
  readonly fulfilmentStatus?: FulfilmentStatus | undefined;
  readonly paymentStatus?: PaymentStatus | undefined;
  readonly phone?: string | undefined;
  readonly number?: number | undefined;
  readonly overdue?: boolean | undefined;
  /** Only the orders still waiting for confirmation after CONFIRM_LATE_HOURS (the panel home's "late" card). */
  readonly lateConfirm?: boolean | undefined;
  /** Part of the customer's name, in any case; Arabic is matched with or without hamza and marks. */
  readonly name?: string | undefined;
  /** Orders made from this instant (included). */
  readonly createdFrom?: Date | undefined;
  /** Orders made before this instant (not included). */
  readonly createdBefore?: Date | undefined;
  /** The page after this order: the list is newest first, so only orders older than it. */
  readonly after?: OrderPosition | undefined;
  readonly limit: number;
}

/** Where an order stands in the list: its instant at microsecond precision, as ISO text, and its id. */
export interface OrderPosition {
  readonly at: string;
  readonly id: string;
}

/** One page as the database gives it: `last` is set only when an older order is left, and is the position the next page starts after. */
export interface OrderRows {
  readonly items: readonly OrderSummary[];
  readonly last: OrderPosition | undefined;
}

export interface OrderPage {
  readonly items: readonly OrderSummary[];
  /** The cursor that asks for the next page; absent on the last page. */
  readonly next: string | undefined;
  readonly limit: number;
}

export interface HistoryEntry {
  readonly at: Date;
  readonly actorKind: string;
  readonly actorId: string;
  readonly machine: 'order' | 'fulfilment' | 'payment';
  readonly from: string | null;
  readonly to: string;
  readonly action: string;
  readonly reason: string;
}

export interface OrderSettings {
  /** 6 to 168 hours; a change reaches new orders only. */
  readonly confirmTimeoutHours: number;
  /** The most of one line a shopper may order. */
  readonly lineQuantityCap: number;
  readonly autoConfirm: boolean;
  /** What the shopper follows to pay by transfer, in Arabic and in English; a language with no text shows the other (instructionsIn). */
  readonly manualPaymentInstructions: string;
  readonly manualPaymentInstructionsEn: string;
  readonly whatsappButton: boolean;
  readonly whatsappNumber: string;
}

export const DEFAULT_SETTINGS: OrderSettings = {
  confirmTimeoutHours: 24,
  lineQuantityCap: 10,
  autoConfirm: false,
  manualPaymentInstructions: '',
  manualPaymentInstructionsEn: '',
  whatsappButton: false,
  whatsappNumber: '',
};

export const TIMEOUT_HOURS = { min: 6, max: 168 } as const;

export interface BlockedPhone {
  readonly id: string;
  readonly phone: string;
  readonly reason: string;
  readonly createdAt: Date;
}

/** What the shopper gets back from placing an order; stored whole under the idempotency key and replayed as it was. */
export interface PlacedOrder {
  readonly orderId: string;
  readonly number: number;
  readonly trackingToken: string;
  readonly status: OrderStatus;
  readonly fulfilmentStatus: FulfilmentStatus;
  readonly paymentStatus: PaymentStatus;
  readonly paymentMethod: PaymentMethod;
  readonly currency: string;
  readonly totalMinor: string;
  /** For the manual payment: what the merchant wrote for the shopper to follow. */
  readonly paymentInstructions: string | null;
}

/** One parcel as the shopper sees it on the tracking page (spec 18.7): where it stands, who carries it, what is in it. No cash, no label. */
export interface TrackedShipment {
  readonly number: number;
  readonly status: ShipmentStatus;
  readonly courierName: string;
  readonly trackingNumber: string;
  readonly lines: readonly { readonly titleAr: string; readonly titleEn: string; readonly variantTitleAr: string; readonly variantTitleEn: string; readonly quantity: number }[];
}

/** What the tracking page may show (spec 10.4): the state, the items and the zone, never the full address. */
/** The tax line of an order a shopper tracks (spec 18.8); absent when the store was not registered. */
export interface TrackedTax {
  readonly rate: string;
  readonly inclusive: boolean;
  readonly taxMinor: string;
}

export interface TrackingView {
  readonly number: number;
  readonly status: OrderStatus;
  readonly fulfilmentStatus: FulfilmentStatus;
  readonly paymentStatus: PaymentStatus;
  readonly paymentMethod: PaymentMethod;
  readonly currency: string;
  readonly totalMinor: string;
  readonly tax?: TrackedTax;
  readonly zoneId: string | null;
  readonly zoneName: { readonly ar: string; readonly en: string };
  readonly createdAt: Date;
  /** What the merchant typed when handing the order to a courier; empty when nothing was typed. */
  readonly courierName: string;
  readonly trackingNumber: string;
  /** How it reaches the shopper: the method, or the place to collect it from, and the window. */
  readonly delivery: DeliveryView;
  /** The parcels still in the order (one the merchant cancelled or merged away is not listed). */
  readonly shipments: readonly TrackedShipment[];
  readonly lines: readonly { readonly titleAr: string; readonly titleEn: string; readonly variantTitleAr: string; readonly variantTitleEn: string; readonly quantity: number; readonly unitPriceMinor: string; readonly addons?: readonly OrderLineAddon[]; readonly note?: string }[];
}

export type TrackingQuery =
  | { readonly token: string }
  | { readonly number: number; readonly phone: string };

/** The data of the printed order sheet (spec 10.5). It says it is not a tax invoice. */
export interface OrderSheet {
  readonly order: OrderView;
  readonly notAnInvoice: { readonly ar: string; readonly en: string };
}

export interface CollectionList {
  readonly currency: string | null;
  /** The sum, in the smallest unit, of the cash due on the orders that are out for delivery. */
  readonly totalDueMinor: string;
  readonly orders: readonly { readonly id: string; readonly number: number; readonly customerName: string; readonly phone: string; readonly dueMinor: string; readonly currency: string }[];
}

export interface WhatsappLink {
  readonly url: string;
  readonly message: string;
}
