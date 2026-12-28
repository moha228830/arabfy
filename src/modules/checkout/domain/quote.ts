// The contract between checkout and orders (spec 10.1, 10.2).
//
// Checkout owns the cart, coupons, delivery zones and the arithmetic. Orders owns
// the order and its state machines. An order is created in ONE transaction that
// orders opens; inside it orders asks checkout to price the lines and to hold the
// coupon, through `CheckoutHold`, on the same transaction. The lock order of spec
// 10.2 is fixed: stock (by variant id, the catalog's `stock_reserve`), then the
// coupon (this contract), then the order number (orders).
import type { CurrencyCode } from '../../../kernel/money/currencies.ts';
import type { PaymentMethod } from '../../orders/index.ts';
import type { QuoteTax } from '../../tax/index.ts';
import type { AppliedDiscount } from './discounts.ts';

// One definition of the methods, orders' (ORD-30): checkout reads the same type and the same rules.
export type { PaymentMethod } from '../../orders/index.ts';

/** One line the shopper asks for. Prices sent by a browser are never read (ORD-1). */
export interface RequestedLine {
  readonly variantId: string;
  readonly quantity: number;
  /** The add-ons chosen, by option id (spec 18.5); the names and prices are read from the catalog. A line with other add-ons is another line. */
  readonly addonOptionIds?: readonly string[];
  /** The shopper's note on the line. */
  readonly note?: string;
  /**
   * The most the cart allowed of this line, which a product with its own limit can set above the merchant's per-line cap.
   * Orders reads it only to let such a line through its own cap; the hold checks the product's limit itself, so a forged value buys nothing.
   */
  readonly ceiling?: number;
}

export interface QuoteRequest {
  readonly lines: readonly RequestedLine[];
  readonly zoneId: string;
  readonly paymentMethod: PaymentMethod;
  /** As typed by the shopper; matched case-insensitively. */
  readonly couponCode?: string;
  /** Gift card codes as typed, at most three (spec 18.14). */
  readonly giftCardCodes?: readonly string[];
  /** Points of a shopper this server verified, to be spent on this order (spec 18.14). */
  readonly redeem?: { readonly customerId: string; readonly points: bigint };
  /** The delivery method of the zone the shopper picked; none means the zone's own default method (spec 18.7). */
  readonly methodId?: string;
  /** Where the shopper is: the zone is chosen from it when no zone is named (spec 18.7). */
  readonly address?: { readonly country?: string; readonly region?: string; readonly city?: string };
  /** The order is collected from a store location: no zone and no delivery fee. */
  readonly pickup?: { readonly locationId: string };
  /** The slot (a day and a window) the shopper booked, for a delivery or for the pickup. */
  readonly slotId?: string;
  /**
   * The shopper's phone as the order carries it (normalised). The discounts that depend on who is buying (first order only, a
   * segment, a limit for one customer) read it; without it they are given the benefit of the doubt (the preview has no phone yet).
   */
  readonly customerPhone?: string;
  /**
   * The order is the shopper's own, placed on the storefront: the method must be one the store offers (on, inside its limits).
   * A merchant's own entry (the panel, the till) is not held to what the storefront offers.
   */
  readonly shopper?: boolean;
}

/** How the order is fulfilled, as it was when the quote was made: the order keeps all of it (spec 18.7). */
export interface DeliverySnapshot {
  readonly mode: 'delivery' | 'pickup';
  /** The method's id; null for the zone's own default method and for a pickup. */
  readonly methodId: string | null;
  readonly methodNameAr: string;
  readonly methodNameEn: string;
  readonly rateKind: 'fixed' | 'weight' | 'value' | 'pickup';
  readonly pickup: { readonly locationId: string; readonly nameAr: string; readonly nameEn: string; readonly address: string } | null;
  /** Dates as YYYY-MM-DD, times as HH:MM. */
  readonly slot: { readonly id: string; readonly date: string; readonly starts: string; readonly ends: string } | null;
}

/** One add-on as an order line keeps it: the names and the price difference as they were when the order was made. */
export interface QuotedAddon {
  readonly optionId: string;
  readonly groupNameAr: string;
  readonly groupNameEn: string;
  readonly nameAr: string;
  readonly nameEn: string;
  readonly deltaMinor: bigint;
}

/** A priced line, copied into the order line (the price is read at order time). */
export interface QuotedLine {
  readonly variantId: string;
  readonly productId: string;
  readonly quantity: number;
  readonly unitPriceMinor: bigint;
  readonly lineTotalMinor: bigint;
  readonly titleAr: string;
  readonly titleEn: string;
  readonly variantTitleAr: string;
  readonly variantTitleEn: string;
  readonly sku: string | null;
  /** The add-ons are part of `unitPriceMinor`; absent for a line without any. */
  readonly addons?: readonly QuotedAddon[];
  readonly note?: string;
  /** The unit a weight line counts in; absent for a piece. */
  readonly unitAr?: string;
  readonly unitEn?: string;
}

/**
 * The totals, every step rounded to the currency's minor unit, half up (spec 10.1):
 * subtotal, then discount (never below zero), then delivery (the free threshold is
 * compared with the subtotal AFTER the discount), then the COD fee.
 * Invariant: totalMinor = subtotalMinor - discountMinor + deliveryMinor + codFeeMinor + tax.taxAddedMinor (zero without tax), all >= 0.
 */
export interface Quote {
  readonly currency: CurrencyCode;
  readonly lines: readonly QuotedLine[];
  readonly subtotalMinor: bigint;
  readonly discountMinor: bigint;
  readonly deliveryMinor: bigint;
  readonly codFeeMinor: bigint;
  readonly totalMinor: bigint;
  readonly zoneId: string;
  /** The zone as it was when the quote was made: the order keeps these (ORD-27). */
  readonly zoneNameAr: string;
  readonly zoneNameEn: string;
  /** The zone's own fee, not the delivery charge (a free threshold can make that zero). */
  readonly zoneFeeMinor: bigint;
  /** The delivery method, rate kind, pickup and slot the order is made with; absent from a quote that predates them. */
  readonly delivery?: DeliverySnapshot;
  /** The discount the order is filed under: the code the shopper typed if it applied, else the first applied. */
  readonly couponId: string | null;
  /** Every discount that applied, with what each took off (spec 18.6). */
  readonly discounts: readonly AppliedDiscount[];
  /** The tax the quote carries (spec 18.8); absent for a store that is not registered. `totalMinor` already holds what exclusive prices add. */
  readonly tax?: QuoteTax;
  /** What gift cards pay of the total (a tender, not a discount) and what points took off (inside `discountMinor`); absent when nothing. */
  readonly giftMinor?: bigint;
  readonly pointsMinor?: bigint;
  /** The cards cover the whole total: the order needs no payment method. */
  readonly paidByGift?: boolean;
}

/**
 * What orders calls inside its order transaction, for ONE store on that transaction. Neither function
 * opens or commits a transaction.
 *
 * - `priceAndHold`: prices the lines from the catalog, validates the zone and the
 *   coupon, and, if a coupon applies, locks it and counts one use for `orderId`.
 *   It throws an AppError (`invalid` / `conflict`) with a checkout code when the
 *   request cannot be priced (unknown zone, store without zones, expired or used-up
 *   coupon, archived or unpublished product). Stock is NOT its business.
 * - `releaseHold`: gives back the coupon use counted for `orderId`, exactly once
 *   however often it is called (an order that ended without being delivered, or came back; ORD-6, ORD-18, ORD-25).
 */
export interface HoldPort {
  priceAndHold(orderId: string, request: QuoteRequest): Promise<Quote>;
  releaseHold(orderId: string): Promise<void>;
  /** Counts again the coupon use `releaseHold` gave back, for an order whose money came late. */
  retakeCoupon(orderId: string): Promise<void>;
}

/**
 * Binds the hold to a transaction somebody else opened. `Scope` is what the caller's database driver calls that
 * transaction: only the infrastructure that wires the two modules together names it, so no use case holds one.
 */
export interface CheckoutHold<Scope> {
  on(scope: Scope, storeId: string): HoldPort;
}
