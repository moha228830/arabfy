// The contract between checkout and orders (spec 10.1, 10.2).
//
// Checkout owns the cart, coupons, delivery zones and the arithmetic. Orders owns
// the order and its state machines. An order is created in ONE transaction that
// orders opens; inside it orders asks checkout to price the lines and to hold the
// coupon, through `CheckoutHold`, on the same transaction. The lock order of spec
// 10.2 is fixed: stock (by variant id, the catalog's `stock_reserve`), then the
// coupon (this contract), then the order number (orders).
import type { Tx } from '../../../kernel/db/index.ts';
import type { CurrencyCode } from '../../../kernel/money/currencies.ts';
import type { PaymentMethod } from '../../orders/index.ts';

// One definition of the methods, orders' (ORD-30): checkout reads the same type and the same rules.
export type { PaymentMethod } from '../../orders/index.ts';

/** One line the shopper asks for. Prices sent by a browser are never read (ORD-1). */
export interface RequestedLine {
  readonly variantId: string;
  readonly quantity: number;
}

export interface QuoteRequest {
  readonly lines: readonly RequestedLine[];
  readonly zoneId: string;
  readonly paymentMethod: PaymentMethod;
  /** As typed by the shopper; matched case-insensitively. */
  readonly couponCode?: string;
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
}

/**
 * The totals, every step rounded to the currency's minor unit, half up (spec 10.1):
 * subtotal, then discount (never below zero), then delivery (the free threshold is
 * compared with the subtotal AFTER the discount), then the COD fee.
 * Invariant: totalMinor = subtotalMinor - discountMinor + deliveryMinor + codFeeMinor, all >= 0.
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
  readonly couponId: string | null;
}

/**
 * What orders calls inside its order transaction. Both functions run on the given
 * transaction, which is already scoped to the store; neither commits.
 *
 * - `priceAndHold`: prices the lines from the catalog, validates the zone and the
 *   coupon, and, if a coupon applies, locks it and counts one use for `orderId`.
 *   It throws an AppError (`invalid` / `conflict`) with a checkout code when the
 *   request cannot be priced (unknown zone, store without zones, expired or used-up
 *   coupon, archived or unpublished product). Stock is NOT its business.
 * - `releaseHold`: gives back the coupon use counted for `orderId`, exactly once
 *   however often it is called (an expired, rejected or cancelled order; ORD-6, ORD-18).
 */
export interface CheckoutHold {
  priceAndHold(tx: Tx, storeId: string, orderId: string, request: QuoteRequest): Promise<Quote>;
  releaseHold(tx: Tx, storeId: string, orderId: string): Promise<void>;
}
