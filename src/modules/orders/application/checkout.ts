// What orders asks of checkout inside its order transaction (spec 10.1, 10.2). This is
// the contract written in src/modules/checkout/domain/quote.ts, restated here because a
// module reaches another only through its index.ts; test/orders/checkout-contract.test.ts
// fails to compile if the two stop being the same type. main.ts hands in the real one.
import type { CurrencyCode } from '../../../kernel/money/currencies.ts';
import type { PaymentMethod } from '../domain/types.ts';

export interface RequestedLine {
  readonly variantId: string;
  readonly quantity: number;
  readonly addonOptionIds?: readonly string[];
  readonly note?: string;
  readonly ceiling?: number;
}

export interface QuotedAddon {
  readonly optionId: string;
  readonly groupNameAr: string;
  readonly groupNameEn: string;
  readonly nameAr: string;
  readonly nameEn: string;
  readonly deltaMinor: bigint;
}

export interface QuoteRequest {
  readonly lines: readonly RequestedLine[];
  readonly zoneId: string;
  readonly paymentMethod: PaymentMethod;
  readonly couponCode?: string;
  /**
   * The order is the shopper's own, placed on the storefront: the method must be one the store offers (on, inside its limits).
   * A merchant's own entry (the panel, the till) is not held to what the storefront offers.
   */
  readonly shopper?: boolean;
}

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
  readonly addons?: readonly QuotedAddon[];
  readonly note?: string;
  readonly unitAr?: string;
  readonly unitEn?: string;
}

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

/** The hold, for one store on the order's transaction (see HoldPort in the checkout contract). */
export interface HoldPort {
  priceAndHold(orderId: string, request: QuoteRequest): Promise<Quote>;
  releaseHold(orderId: string): Promise<void>;
}

/** What the composition root hands to the orders infrastructure; `Scope` is the driver's own transaction, which no use case sees. */
export interface CheckoutHold<Scope> {
  on(scope: Scope, storeId: string): HoldPort;
}
