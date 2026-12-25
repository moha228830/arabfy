// The orders module's public surface (spec 5.2): its use cases and the shapes they take
// and return. Postgres lives in infra/ and is built in the composition root, which also
// hands in checkout's `CheckoutHold` (the price and the coupon, on the order's transaction).
export { createOrdersService } from './application/service.ts';
export type { OrdersService } from './application/service.ts';
export type { OrdersDeps } from './application/context.ts';
export type { OrdersRepository, OrdersTransaction } from './application/ports.ts';
export type { CheckoutHold, HoldPort, Quote, QuoteRequest, QuotedLine, RequestedLine } from './application/checkout.ts';
export type { PlaceOrderInput } from './application/place.ts';
export type { ActionInput, ActionRequest } from './application/actions.ts';
export { MERCHANT_ACTIONS } from './application/actions.ts';
export type { LedgerEntryView, PaymentLedgerView, RefundInput, RefundLineView, RefundResult, RefundView } from './domain/refunds.ts';
export type { ListOrdersInput } from './application/queries.ts';
export type { SettingsPatch } from './application/settings.ts';
export type { TrackOrderInput } from './application/shopper.ts';
export type { ErasureResult } from './application/erasure.ts';
export {
  ACTIONS,
  CONFIRM_LATE_HOURS,
  TRANSITIONS,
  actionsFrom,
  applyTransition,
  awaitsConfirmation,
  derive,
  invariantProblems,
  shopperLead,
  shopperStage,
  transitionFor,
} from './domain/machines.ts';
export type { FulfilmentStatus, OrderAction, OrderState, OrderStatus, PaymentMethod, PaymentStatus, Transition } from './domain/machines.ts';
export { DEFAULT_PAYMENT_METHOD, PAYMENT_METHOD_IDS, PAYMENT_METHOD_RULES, isPaymentMethod, methodsCollecting, methodsShown, paidOnline, paymentMethodRule, showsInstructions } from './domain/payment-methods.ts';
export type { Collect, PaymentMethodRule, PaymentSetup, Shown } from './domain/payment-methods.ts';
export { CHANNELS } from './domain/types.ts';
export type {
  BlockedPhone,
  Channel,
  CollectionList,
  HistoryEntry,
  OrderDetail,
  OrderPage,
  OrderSettings,
  OrderSheet,
  OrderSummary,
  OrderView,
  PlacedOrder,
  TrackingView,
  WhatsappLink,
} from './domain/types.ts';
