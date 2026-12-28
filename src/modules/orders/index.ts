// The orders module's public surface (spec 5.2): its use cases and the shapes they take
// and return. Postgres lives in infra/ and is built in the composition root, which also
// hands in checkout's `CheckoutHold` (the price and the coupon, on the order's transaction).
export { createOrdersService } from './application/service.ts';
export type { OrdersService } from './application/service.ts';
export type { OrdersDeps } from './application/context.ts';
export { isUuid } from './application/context.ts';
export type { OrdersRepository, OrdersTransaction } from './application/ports.ts';
export type { CheckoutHold, HoldPort, Quote, QuoteRequest, QuotedLine, RequestedLine } from './application/checkout.ts';
export { holdPrepared, prepareOnline, createPaidOrder, reserveAgain } from './application/online.ts';
export type { HeldOrder, OnlineContext, PreparedOnline } from './application/online.ts';
export type { LateStock, OnlineTransaction } from './application/online-ports.ts';
export { parseSnapshot } from './application/online-snapshot.ts';
export type { OrderSnapshot } from './application/online-snapshot.ts';
export type { WorkContext } from './application/ports.ts';
export type { PlaceOrderInput } from './application/place.ts';
export { MAX_ORDERS_PER_IP_PER_HOUR, MAX_PENDING_PER_PHONE } from './application/place.ts';
export type { ActionInput, ActionRequest } from './application/actions.ts';
export { MERCHANT_ACTIONS } from './application/actions.ts';
export type { CarrierDirectory } from './application/context.ts';
export { FACT_STEPS, TRACKING_FACTS } from './domain/carrier.ts';
export type { CancelResult, Carrier, CarrierLabel, CarrierParcel, CarrierWaybill, TrackingEvent, TrackingFact, TrackingNotification } from './domain/carrier.ts';
export type { ReceiveInput, ReturnRequest } from './application/returns.ts';
export type { SweepOptions, SweepResult } from './application/tracking-sweep.ts';
export { MAX_SETTLEMENT_PARCELS } from './domain/settlements.ts';
export type { CarrierOwed, CarrierSettlements, OwedParcel, SettlementInput, SettlementView } from './domain/settlements.ts';
export { DISPOSITIONS, RETURN_STATUSES, returnLineAmount } from './domain/returns.ts';
export type { Disposition, ReturnLineView, ReturnStatus, ReturnView } from './domain/returns.ts';
export type { ShipmentRequest } from './application/shipments.ts';
export { SHIPMENT_ACTIONS, SHIPMENT_STATUSES, SHIPMENT_TRANSITIONS, deriveFulfilment, shareOfTotal } from './domain/shipments.ts';
export type { ShipmentAction, ShipmentStatus } from './domain/shipments.ts';
export type { LedgerEntryView, PaymentLedgerView, RefundInput, RefundLineView, RefundResult, RefundView } from './domain/refunds.ts';
export type { ListOrdersInput } from './application/queries.ts';
export type { SettingsPatch } from './application/settings.ts';
export type { TrackOrderInput } from './application/shopper.ts';
export type { ErasureResult } from './application/erasure.ts';
export type { AddedOrderLine, AddOfferLine } from './application/offer-line.ts';
export {
  ACTIONS,
  CONFIRM_LATE_HOURS,
  TRANSITIONS,
  actionsFrom,
  applyTransition,
  awaitsConfirmation,
  isEnded,
  derive,
  invariantProblems,
  shopperLead,
  shopperStage,
  transitionFor,
} from './domain/machines.ts';
export type { FulfilmentStatus, OrderAction, OrderState, OrderStatus, PaymentMethod, PaymentStatus, Transition } from './domain/machines.ts';
export { isCashOnDelivery, isCollected, notStarted, nothingCollected, stillOpen } from './domain/machines.ts';
export { COD_METHOD, GIFT_ONLY_METHOD, DEFAULT_PAYMENT_METHOD, PAYMENT_METHOD_IDS, PAYMENT_METHOD_RULES, isPaymentMethod, defaultTerms, methodsCollecting, methodsOffered, methodsShown, termsFor, paidOnline, paymentMethodRule, showsInstructions } from './domain/payment-methods.ts';
export type { Collect, MethodTerms, PaymentMethodRule, PaymentSetup, Shown } from './domain/payment-methods.ts';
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
  OrderTaxView,
  TrackedTax,
  OrderLineTaxView,
  PlacedOrder,
  TrackingView,
  WhatsappLink,
  Who,
} from './domain/types.ts';
