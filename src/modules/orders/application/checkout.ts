// What orders asks of checkout inside its order transaction (spec 10.1, 10.2). This is
// the contract written in src/modules/checkout/domain/quote.ts, restated here because a
// module reaches another only through its index.ts; test/orders/checkout-contract.test.ts
// fails to compile if the two stop being the same type. main.ts hands in the real one.
import type { CurrencyCode } from '../../../kernel/money/currencies.ts';
import type { QuoteTax } from '../../tax/index.ts';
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
  readonly giftCardCodes?: readonly string[];
  readonly redeem?: { readonly customerId: string; readonly points: bigint };
  readonly methodId?: string;
  readonly address?: { readonly country?: string; readonly region?: string; readonly city?: string };
  readonly pickup?: { readonly locationId: string };
  readonly slotId?: string;
  /** The shopper's phone as the order carries it (normalised): the discounts about the customer read it. */
  readonly customerPhone?: string;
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

export type DiscountKind = 'percent' | 'fixed' | 'free_shipping' | 'buy_x_get_y';

/** One discount that applied to the order, with what it took off (a free delivery: the fee it waived). */
export interface AppliedDiscount {
  readonly couponId: string;
  readonly code: string | null;
  readonly title: string;
  readonly kind: DiscountKind;
  readonly amountMinor: bigint;
  readonly freeShipping: boolean;
  readonly viaCode: boolean;
}

export interface DeliverySnapshot {
  readonly mode: 'delivery' | 'pickup';
  readonly methodId: string | null;
  readonly methodNameAr: string;
  readonly methodNameEn: string;
  readonly rateKind: 'fixed' | 'weight' | 'value' | 'pickup';
  readonly pickup: { readonly locationId: string; readonly nameAr: string; readonly nameEn: string; readonly address: string } | null;
  readonly slot: { readonly id: string; readonly date: string; readonly starts: string; readonly ends: string } | null;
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
  readonly delivery?: DeliverySnapshot;
  readonly couponId: string | null;
  readonly discounts: readonly AppliedDiscount[];
  /** The tax the quote carries (spec 18.8); absent for a store that is not registered. Its total already holds what exclusive prices add. */
  readonly tax?: QuoteTax;
  /** Gift card money in the total, points inside the discount, and a total the cards cover (spec 18.14). */
  readonly giftMinor?: bigint;
  readonly pointsMinor?: bigint;
  readonly paidByGift?: boolean;
}

/** The hold, for one store on the order's transaction (see HoldPort in the checkout contract). */
export interface HoldPort {
  priceAndHold(orderId: string, request: QuoteRequest): Promise<Quote>;
  releaseHold(orderId: string): Promise<void>;
  retakeCoupon(orderId: string): Promise<void>;
}

/** What the composition root hands to the orders infrastructure; `Scope` is the driver's own transaction, which no use case sees. */
export interface CheckoutHold<Scope> {
  on(scope: Scope, storeId: string): HoldPort;
}
