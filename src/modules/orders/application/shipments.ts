// The merchant's work on the parcels of an order (spec 18.7): move one by its own table, split a draft into two, join two drafts.
// The order's delivery status is never set here: after a parcel moves, `syncOrder` asks the rule (deriveFulfilment) where the order
// goes and the database refuses any other state. A cash-on-delivery order is collected once every parcel that stayed has its cash.
import { AppError } from '../../../kernel/errors.ts';
import type { Actor } from '../../../kernel/actor.ts';
import { TRANSITIONS, isCollected, type OrderAction } from '../domain/machines.ts';
import { COD_METHOD } from '../domain/payment-methods.ts';
import {
  SHIPMENT_BUTTONS,
  SHIPPED,
  applyShipmentTransition,
  needsRedraft,
  orderAfterSync,
  shipmentTransitionFor,
  type ShipmentAction,
} from '../domain/shipments.ts';
import type { OrderDetail, OrderView, ShipmentView, Who } from '../domain/types.ts';
import { applyAction, announceMove, detailOf, stateOf } from './actions.ts';
import { asActor, knownOrderId, type OrdersContext } from './context.ts';
import { planMoney, writeMoney } from './ledger.ts';
import type { MoveTransaction } from './ports.ts';
import { allCashIn, shipmentActionsOf } from './shipment-mirror.ts';

/** What a caller may say about a move of one parcel. */
export interface ShipmentRequest {
  readonly action: ShipmentAction;
  readonly reason?: string | undefined;
  readonly refundedToCustomer?: boolean | undefined;
  readonly courierName?: string | undefined;
  readonly trackingNumber?: string | undefined;
}

/** The most parcels one order is split into. */
export const MAX_SHIPMENTS = 20;
const CORRECTIONS: readonly ShipmentAction[] = ['undeliver', 'uncollect_cash'];

/** Where the order stands with its parcels moved: its row follows the rule, the money and the stock follow the move when it ends the order. */
export async function syncOrder(
  ctx: Pick<OrdersContext, 'newId'>,
  tx: MoveTransaction,
  order: OrderView,
  who: Who,
  label: string,
  input: { readonly refundedToCustomer?: boolean | undefined; readonly reason?: string | undefined },
  at: Date,
): Promise<OrderView> {
  const state = stateOf(order, at);
  const next = orderAfterSync(state, order.shipments);
  if (next.fulfilment === state.fulfilment && next.attempts === state.attempts) return order;
  const returning = next.status === 'returned';
  const refunding = returning && isCollected(state.payment);
  if (refunding && input.refundedToCustomer !== true) throw new AppError('invalid', 'orders.refund_required');
  const back = TRANSITIONS.find((t) => t.action === 'back' && t.fromPayment.includes(state.payment));
  const money = returning && back !== undefined ? planMoney(order, 'back', back, await tx.ledgerEntries(order.id), undefined) : undefined;
  await tx.moveOrder({
    orderId: order.id,
    who,
    action: 'sync',
    label,
    reason: input.reason ?? '',
    status: next.status,
    fulfilment: next.fulfilment,
    payment: next.payment,
    attempts: next.attempts,
    refundedAt: refunding ? at : null,
    restocked: order.restocked,
    courier: null,
  });
  if (money !== undefined) await writeMoney(tx, order, money, ctx.newId, who);
  if (returning) {
    await tx.release(order.id, who);
    await tx.releaseHold(order.id);
    await tx.recordReturn({ id: ctx.newId(), orderId: order.id, kind: 'undelivered', restocked: true, refundMinor: refunding ? order.totalMinor : '0', reason: input.reason ?? '' });
  }
  const after = await tx.order(order.id);
  if (after === undefined) throw new AppError('internal', 'orders.vanished');
  await announceMove(tx, order, after, label);
  return after;
}

function words(text: string | undefined, max: number): string {
  const value = (text ?? '').trim();
  if (value.length > max) throw new AppError('invalid', 'orders.text_too_long');
  return value;
}

async function locked(tx: MoveTransaction, orderId: string): Promise<OrderView> {
  const order = await tx.lockOrder(knownOrderId(orderId));
  if (order === undefined) throw new AppError('not_found', 'orders.not_found');
  return order;
}

function shipmentIn(order: OrderView, shipmentId: string): ShipmentView {
  const found = order.shipments.find((s) => s.id === shipmentId);
  if (found === undefined) throw new AppError('not_found', 'orders.shipment_not_found');
  return found;
}

/** One move of one parcel inside the caller's transaction: its table decides, the order follows. Returns the order after it. */
export async function moveParcel(
  ctx: Pick<OrdersContext, 'newId'>,
  tx: MoveTransaction,
  by: Who,
  owner: boolean,
  at: Date,
  orderId: string,
  shipmentId: string,
  request: ShipmentRequest,
): Promise<OrderView> {
  const order = await locked(tx, orderId);
  const shipment = shipmentIn(order, shipmentId);
  const state = { status: shipment.status, attempts: shipment.attempts, cash: shipment.cashCollected };
  const transition = shipmentTransitionFor(state, request.action);
  const late = stateOf(order, at).late;
  if (transition === undefined || !shipmentActionsOf(order, shipment, late).includes(request.action)) {
    throw new AppError('conflict', 'orders.shipment_transition_refused', { details: { action: request.action, status: shipment.status, orderStatus: order.status } });
  }
  if (CORRECTIONS.includes(request.action)) {
    if (!owner) throw new AppError('forbidden', 'orders.owner_only');
    if ((request.reason ?? '').trim() === '') throw new AppError('invalid', 'orders.reason_required');
  }
  const reason = words(request.reason, 500);
  const index = order.shipments.findIndex((s) => s.id === shipmentId);
  const redraft = request.action === 'back' && needsRedraft(order.shipments, index);
  const moved = applyShipmentTransition(state, transition);
  const courier =
    request.action === 'ship' || request.action === 'retry'
      ? { name: words(request.courierName, 120) || shipment.courier.name, trackingNumber: words(request.trackingNumber, 120) || shipment.courier.trackingNumber }
      : null;
  await tx.moveShipment({ shipmentId, who: by, action: request.action, reason, status: moved.status, attempts: moved.attempts, cash: moved.cash, courier });
  if (redraft) {
    const draftId = ctx.newId();
    await tx.insertShipment({ id: draftId, orderId: order.id, lines: shipment.lines });
    await tx.setRedraft(shipmentId, draftId);
  }
  let current = await locked(tx, orderId);
  current = await syncOrder(ctx, tx, current, by, request.action, { refundedToCustomer: request.refundedToCustomer, reason }, at);
  if (current.paymentMethod === COD_METHOD && current.paymentStatus === 'pending' && current.status === 'confirmed' && allCashIn(current.shipments)) {
    current = await applyAction(ctx, tx, current, 'collect' satisfies OrderAction, {}, at, by);
  }
  return current;
}

/** One move of one parcel by the merchant's button. */
export async function performShipment(ctx: OrdersContext, actor: Actor | undefined, orderId: string, shipmentId: string, request: ShipmentRequest): Promise<OrderDetail> {
  if (!SHIPMENT_BUTTONS.includes(request.action)) throw new AppError('invalid', 'orders.shipment_action_unknown');
  return asActor(ctx, actor, 'write_orders', async (tx, who, at) => detailOf(await moveParcel(ctx, tx, { kind: who.kind, id: who.id }, who.kind === 'owner', at, orderId, shipmentId, request), at));
}

/** Takes part of a draft parcel into a new draft: the lines and quantities named leave the first and make the second. */
export async function splitShipment(
  ctx: OrdersContext,
  actor: Actor | undefined,
  orderId: string,
  shipmentId: string,
  parts: readonly { readonly orderLineId: string; readonly quantity: number }[],
): Promise<OrderDetail> {
  return asActor(ctx, actor, 'write_orders', async (tx, _who, at) => {
    const order = await locked(tx, orderId);
    const shipment = shipmentIn(order, shipmentId);
    if (shipment.status !== SHIPPED.unfulfilled || !['pending_confirmation', 'confirmed'].includes(order.status)) throw new AppError('conflict', 'orders.shipment_locked');
    if (order.shipments.filter((s) => s.status !== SHIPPED.cancelled).length >= MAX_SHIPMENTS) throw new AppError('invalid', 'orders.too_many_shipments');
    if (parts.length === 0 || new Set(parts.map((p) => p.orderLineId)).size !== parts.length) throw new AppError('invalid', 'orders.split_invalid');
    for (const part of parts) {
      const held = shipment.lines.find((l) => l.orderLineId === part.orderLineId)?.quantity ?? 0;
      if (!Number.isInteger(part.quantity) || part.quantity < 1 || part.quantity > held) throw new AppError('invalid', 'orders.split_quantity');
    }
    const left = shipment.lines.reduce((sum, l) => sum + l.quantity - (parts.find((p) => p.orderLineId === l.orderLineId)?.quantity ?? 0), 0);
    if (left < 1) throw new AppError('invalid', 'orders.split_leaves_nothing');
    await tx.insertShipment({ id: ctx.newId(), orderId: order.id, lines: parts });
    for (const part of parts) {
      const held = shipment.lines.find((l) => l.orderLineId === part.orderLineId)?.quantity ?? 0;
      await tx.setShipmentLine(shipmentId, part.orderLineId, held - part.quantity);
    }
    const after = await tx.order(order.id);
    if (after === undefined) throw new AppError('internal', 'orders.vanished');
    return detailOf(after, at);
  });
}

/** Joins a draft parcel into another draft: its lines go there, and it is cancelled (it holds nothing now). */
export async function mergeShipments(ctx: OrdersContext, actor: Actor | undefined, orderId: string, fromId: string, intoId: string): Promise<OrderDetail> {
  return asActor(ctx, actor, 'write_orders', async (tx, who, at) => {
    const order = await locked(tx, orderId);
    const from = shipmentIn(order, fromId);
    const into = shipmentIn(order, intoId);
    if (fromId === intoId) throw new AppError('invalid', 'orders.merge_same');
    if (from.status !== SHIPPED.unfulfilled || into.status !== SHIPPED.unfulfilled || !['pending_confirmation', 'confirmed'].includes(order.status)) {
      throw new AppError('conflict', 'orders.shipment_locked');
    }
    for (const line of from.lines) {
      const held = into.lines.find((l) => l.orderLineId === line.orderLineId)?.quantity ?? 0;
      await tx.setShipmentLine(intoId, line.orderLineId, held + line.quantity);
      await tx.setShipmentLine(fromId, line.orderLineId, 0);
    }
    const cancel = shipmentTransitionFor({ status: from.status, attempts: from.attempts, cash: from.cashCollected }, 'cancel');
    if (cancel === undefined) throw new AppError('conflict', 'orders.shipment_locked');
    await tx.moveShipment({ shipmentId: fromId, who: { kind: who.kind, id: who.id }, action: 'cancel', reason: 'merged', status: cancel.toStatus, attempts: 0, cash: false, courier: null });
    const after = await tx.order(order.id);
    if (after === undefined) throw new AppError('internal', 'orders.vanished');
    return detailOf(after, at);
  });
}
