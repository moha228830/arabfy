// The orders service: every use case, built on one context. main.ts builds it with the
// Postgres repository and the real checkout; a test builds it with a fake checkout.
import type { Actor } from '../../../kernel/actor.ts';
import { expireDue, expireOrder, perform, type ActionRequest } from './actions.ts';
import { contextOf, type OrdersDeps } from './context.ts';
import { placeOrder, type PlaceOrderInput } from './place.ts';
import { collectionList, getOrder, listOrders, orderHistory, orderSheet, whatsappLink, type ListOrdersInput } from './queries.ts';
import { blockPhone, getSettings, listBlocked, unblockPhone, updateSettings, type SettingsPatch } from './settings.ts';
import { eraseShopper } from './erasure.ts';
import { paymentLedger, refundOrder } from './refunds.ts';
import type { TrackingEvent } from '../domain/carrier.ts';
import type { RefundInput } from '../domain/refunds.ts';
import { carrierSettlements, recordSettlement } from './settlements.ts';
import type { SettlementInput } from '../domain/settlements.ts';
import { sweepCarrierTracking, type SweepOptions } from './tracking-sweep.ts';
import { applyTracking, hasOpenCarrierWork } from './tracking.ts';
import { cancelWaybill, createWaybill, printLabel, refreshTracking } from './waybills.ts';
import { decideReturn, listReturns, receiveReturn, requestReturn, type ReceiveInput, type ReturnRequest } from './returns.ts';
import { mergeShipments, performShipment, splitShipment, type ShipmentRequest } from './shipments.ts';
import { trackOrder, type TrackOrderInput } from './shopper.ts';

export function createOrdersService(deps: OrdersDeps) {
  const ctx = contextOf(deps);
  return {
    /** For checkout: places the order in one transaction (spec 10.2). No actor: the shopper has none. */
    placeOrder: (input: PlaceOrderInput) => placeOrder(ctx, input),
    /** For the tracking page. */
    trackOrder: (input: TrackOrderInput) => trackOrder(ctx, input),
    /** For the worker. */
    expireDue: (limit?: number) => expireDue(ctx, limit),
    expireOrder: (storeId: string, orderId: string) => expireOrder(ctx, storeId, orderId),

    listOrders: (actor: Actor | undefined, input?: ListOrdersInput) => listOrders(ctx, actor, input),
    getOrder: (actor: Actor | undefined, orderId: string) => getOrder(ctx, actor, orderId),
    orderHistory: (actor: Actor | undefined, orderId: string) => orderHistory(ctx, actor, orderId),
    perform: (actor: Actor | undefined, orderId: string, request: ActionRequest) => perform(ctx, actor, orderId, request),
    /** Spec 18.7: one parcel of an order moves by its own table; a draft parcel is split in two or joined to another. */
    performShipment: (actor: Actor | undefined, orderId: string, shipmentId: string, request: ShipmentRequest) => performShipment(ctx, actor, orderId, shipmentId, request),
    splitShipment: (actor: Actor | undefined, orderId: string, shipmentId: string, parts: readonly { readonly orderLineId: string; readonly quantity: number }[]) => splitShipment(ctx, actor, orderId, shipmentId, parts),
    mergeShipments: (actor: Actor | undefined, orderId: string, fromId: string, intoId: string) => mergeShipments(ctx, actor, orderId, fromId, intoId),
    /** Spec 18.7: a parcel's waybill with a carrier, and what the carrier reports (the tracking of the apps framework's inbound entry ends here). */
    createWaybill: (actor: Actor | undefined, orderId: string, shipmentId: string, carrierApp: string) => createWaybill(ctx, actor, orderId, shipmentId, carrierApp),
    cancelWaybill: (actor: Actor | undefined, orderId: string, shipmentId: string) => cancelWaybill(ctx, actor, orderId, shipmentId),
    refreshTracking: (actor: Actor | undefined, orderId: string, shipmentId: string) => refreshTracking(ctx, actor, orderId, shipmentId),
    printLabel: (actor: Actor | undefined, orderId: string, shipmentId: string) => printLabel(ctx, actor, orderId, shipmentId),
    hasOpenCarrierWork: (storeId: string, carrierApp: string) => hasOpenCarrierWork(ctx, storeId, carrierApp),
    applyTracking: (storeId: string, carrierApp: string, event: TrackingEvent) => applyTracking(ctx, storeId, carrierApp, event),
    /** Spec 18.7.1, for the worker: asks the carriers that send no notifications about their open parcels. */
    sweepTracking: (options: SweepOptions) => sweepCarrierTracking(ctx, options),
    /** Spec 18.7.1: what each carrier owes the merchant for cash on delivery, and the payments the merchant recorded. */
    carrierSettlements: (actor: Actor | undefined) => carrierSettlements(ctx, actor),
    recordSettlement: (actor: Actor | undefined, input: SettlementInput) => recordSettlement(ctx, actor, input),
    /** Spec 18.7: returns of delivered lines, decided and received by the merchant. */
    requestReturn: (actor: Actor | undefined, orderId: string, request: ReturnRequest) => requestReturn(ctx, actor, orderId, request),
    decideReturn: (actor: Actor | undefined, orderId: string, returnId: string, decision: { readonly approve: boolean; readonly note?: string | undefined }) => decideReturn(ctx, actor, orderId, returnId, decision),
    receiveReturn: (actor: Actor | undefined, orderId: string, returnId: string, input: ReceiveInput) => receiveReturn(ctx, actor, orderId, returnId, input),
    listReturns: (actor: Actor | undefined, orderId: string) => listReturns(ctx, actor, orderId),
    /** Spec 18.3: a partial refund by lines, and the ledger of the order's payments. */
    refundOrder: (actor: Actor | undefined, orderId: string, input: RefundInput) => refundOrder(ctx, actor, orderId, input),
    paymentLedger: (actor: Actor | undefined, orderId: string) => paymentLedger(ctx, actor, orderId),
    orderSheet: (actor: Actor | undefined, orderId: string) => orderSheet(ctx, actor, orderId),
    whatsappLink: (actor: Actor | undefined, orderId: string, kind: 'confirm' | 'update') => whatsappLink(ctx, actor, orderId, kind),
    collectionList: (actor: Actor | undefined) => collectionList(ctx, actor),

    getSettings: (actor: Actor | undefined) => getSettings(ctx, actor),
    updateSettings: (actor: Actor | undefined, patch: SettingsPatch) => updateSettings(ctx, actor, patch),
    listBlocked: (actor: Actor | undefined) => listBlocked(ctx, actor),
    blockPhone: (actor: Actor | undefined, input: { readonly phone: string; readonly reason?: string | undefined }) => blockPhone(ctx, actor, input),
    unblockPhone: (actor: Actor | undefined, entryId: string) => unblockPhone(ctx, actor, entryId),
    /** Spec 17 (SEC-10): replaces a shopper's name, phone, e-mail and address in their orders; the amounts stay. */
    eraseShopper: (actor: Actor | undefined, input: { readonly phone: string }) => eraseShopper(ctx, actor, input),
  };
}

export type OrdersService = ReturnType<typeof createOrdersService>;
