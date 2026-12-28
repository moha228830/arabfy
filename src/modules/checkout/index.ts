// The checkout module's public surface (spec 5.2): the use cases of the cart, the
// coupons, the delivery zones and the cash-on-delivery fee, and the `CheckoutHold`
// the orders module calls on its own transaction (spec 10.2). Postgres lives in
// infra/ and is built in the composition root.
export { createCheckoutHold } from './application/hold.ts';
// m27 B: the offer after a purchase prices its one line the way every line is priced.
export { priceLine } from './application/line-pricing.ts';
export type { HoldDeps } from './application/hold.ts';
export { MAX_GIFT_CARDS, NO_VERIFIED_SHOPPER } from './application/tenders.ts';
export type { CodeAttempts, Tenders, VerifiedShopper } from './application/tenders.ts';
export { createCheckoutService } from './application/service.ts';
export type { CheckoutService, MerchantCheckout, StorefrontCheckout } from './application/service.ts';
export type { CheckoutDeps } from './application/context.ts';
export type { CheckoutRepository, CheckoutTx, HoldData, HoldDataFactory, StoreDirectory } from './application/ports.ts';
export type { AddInput, CartLineView, CartNotice, CartRequest, CartResult, CartView, ChangeInput, UpdateInput } from './application/cart.ts';
export type { CheckoutSettingsView, CouponView, Page, PageInput, SettingsInput, ZoneView } from './application/merchant.ts';
export type { PaymentMethodInput, PaymentMethodsInput, PaymentMethodsView, PaymentMethodView } from './application/payment-methods.ts';
export type { Swept } from './application/sweeper.ts';
export { CART_IDLE_DAYS } from './application/sweeper.ts';
export type { CouponInput, ZoneInput } from './domain/merchant-input.ts';
export type { ShippingSetup, MethodInput, MethodView, AreaView, LocationInput, SlotInput } from './application/shipping-setup.ts';
export type { PickupRecord, SlotRecord } from './application/shipping-ports.ts';
export { RATE_KINDS, bandFee, rateFor, zoneForAddress, cartWeightGrams } from './domain/rates.ts';
export type { RateBand, MethodTerms } from './domain/rates.ts';
export { MAX_LINES, MAX_LINE_QUANTITY, computeQuote } from './domain/totals.ts';
export type { CouponTerms, QuoteInput } from './domain/totals.ts';
export type { CheckoutHold, HoldPort, PaymentMethod, Quote, QuotedLine, QuoteRequest, RequestedLine } from './domain/quote.ts';
export { createCheckoutPages } from './application/checkout-pages.ts';
export type { CheckoutPages, CheckoutPagesDeps } from './application/checkout-pages.ts';
export type { SessionRepository } from './application/session-ports.ts';
export type { CheckoutView, PlacedPage, PlaceForm, PlaceRequest } from './application/sessions.ts';
export type { TrackedPage } from './application/tracking.ts';
export type { PageStyle } from './domain/page-style.ts';
export type { IssueSingleUseCode, SingleUseCode, SwitchOnPaymentMethod } from './application/owner-ports.ts';
