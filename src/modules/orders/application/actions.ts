// The merchant's actions and the system's (spec 10.3), all through one function.
// `applyAction` reads the order as it is NOW (the row is locked, so a confirm and an
// expiry take turns, ORD-9), finds the row of the table of moves that fits, writes the
// move the table says, gives back what the move gives back (stock, coupon) and writes
// the events. The database checks every move again against its own copy of the table.
import { AppError } from '../../../kernel/errors.ts';
import {
  ACTIONS,
  CORRECTION_DAYS,
  actionsFrom,
  applyTransition,
  awaitsConfirmation,
  isCollected,
  transitionFor,
  type OrderAction,
  type OrderState,
} from '../domain/machines.ts';
import type { OrderDetail, OrderView, Who } from '../domain/types.ts';
import { asActor, knownOrderId, type OrdersContext } from './context.ts';
import type { Actor } from '../../../kernel/actor.ts';
import { captureAlreadyTaken, planMoney, writeMoney } from './ledger.ts';
import type { MoveTransaction } from './ports.ts';
import { mirrorOrderAction, shipmentActionsOf } from './shipment-mirror.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

/** What a caller may say about an action: why, the courier, and the two ticks the spec asks for. */
export interface ActionInput {
  readonly reason?: string | undefined;
  /** "I paid the money back to the customer": required by every move that ends an order with collected money. */
  readonly refundedToCustomer?: boolean | undefined;
  /** For a return after delivery: does the stock go back. */
  readonly restock?: boolean | undefined;
  /** For a return after delivery that came back line by line (spec 18.7): the stock was put back (or written off) as it came, so none goes back now. */
  readonly restockedAlready?: boolean | undefined;
  readonly courierName?: string | undefined;
  readonly trackingNumber?: string | undefined;
  /** Wipes the saved courier before the fields sent with it are written (ORD-26: leaving a field empty keeps it). */
  readonly clearCourier?: boolean | undefined;
  /**
   * For `collect` from a payment gateway (spec 18.3): its reference for the payment, and the key that makes a second
   * notification of the same capture write nothing. Without it the capture is the merchant's own, keyed by the order.
   */
  readonly payment?: { readonly providerRef: string; readonly idempotencyKey: string } | undefined;
}

/** The actions a merchant may take through the panel (the system's `expire` has its own door). */
export const MERCHANT_ACTIONS: readonly OrderAction[] = ACTIONS.filter((a) => a !== 'expire');

/** The corrections are the owner's alone, with a written reason (spec 10.3). */
const OWNER_ONLY: readonly OrderAction[] = ['fix_uncollect', 'fix_undeliver'];
const NEEDS_REASON: readonly OrderAction[] = ['fix_uncollect', 'fix_undeliver'];

export function stateOf(order: OrderView, at: Date): OrderState {
  const late = order.status === 'completed' && order.completedAt !== null && at.getTime() - order.completedAt.getTime() >= CORRECTION_DAYS * DAY_MS;
  return { status: order.status, fulfilment: order.fulfilmentStatus, payment: order.paymentStatus, method: order.paymentMethod, attempts: order.deliveryAttempts, late };
}

/** The detail a panel shows: the order, and what it may do now. */
export function detailOf(order: OrderView, at: Date): OrderDetail {
  const state = stateOf(order, at);
  return {
    ...order,
    allowedActions: actionsFrom(state).map((a) => a.action).filter((a) => MERCHANT_ACTIONS.includes(a)),
    shipmentActions: Object.fromEntries(order.shipments.map((s) => [s.id, shipmentActionsOf(order, s, state.late)])),
    correctionsClosed: state.late,
    overdue: order.status === 'confirmed' && at.getTime() - order.updatedAt.getTime() >= CORRECTION_DAYS * DAY_MS,
  };
}

function words(text: string | undefined, max: number): string {
  const value = (text ?? '').trim();
  if (value.length > max) throw new AppError('invalid', 'orders.text_too_long');
  return value;
}

/** The courier the order carries after a ship or retry: what was saved, with only the fields that were sent changed. */
function courierAfter(order: OrderView, input: ActionInput): { readonly name: string; readonly trackingNumber: string } {
  const kept = input.clearCourier === true ? { name: '', trackingNumber: '' } : order.courier;
  return { name: words(input.courierName, 120) || kept.name, trackingNumber: words(input.trackingNumber, 120) || kept.trackingNumber };
}

export async function announceMove(tx: Pick<MoveTransaction, 'announce'>, before: OrderView, after: OrderView, action: string): Promise<void> {
  if (after.status !== before.status) {
    const total = Number(after.totalMinor);
    await tx.announce({
      type: 'order.status_changed',
      entityType: 'order',
      entityId: after.id,
      entityVersion: after.version,
      payload: {
        status: after.status,
        previousStatus: before.status,
        fulfilmentStatus: after.fulfilmentStatus,
        paymentStatus: after.paymentStatus,
        action,
        paid: isCollected(after.paymentStatus),
        itemIds: after.lines.map((l) => l.id).slice(0, 100),
        ...(Number.isSafeInteger(total) ? { total } : {}),
      },
    });
  }
  if (after.status === 'cancelled' && before.status !== after.status) {
    await tx.announce({ type: 'order.cancelled', entityType: 'order', entityId: after.id, entityVersion: after.version, payload: { channel: after.channel } });
  }
  if (after.status === 'confirmed' && awaitsConfirmation(before.status)) {
    await tx.announce({ type: 'order.confirmed', entityType: 'order', entityId: after.id, entityVersion: after.version, payload: { channel: after.channel } });
  }
}

/**
 * Moves an order by one action inside the caller's transaction. The order has been read with its row locked.
 * Throws `conflict` when the table has no row for this action from this state, and `invalid` when the row
 * needs a tick or a reason the caller did not give. Nothing changes in either case.
 */
export async function applyAction(
  ctx: Pick<OrdersContext, 'newId'>,
  tx: MoveTransaction,
  order: OrderView,
  action: OrderAction,
  input: ActionInput,
  at: Date,
  who: Who,
): Promise<OrderView> {
  // The same payment notification again is the same capture: nothing is written and the order does not move twice.
  if (action === 'collect' && input.payment !== undefined && (await captureAlreadyTaken(tx, order, input.payment.idempotencyKey))) return order;
  const state = stateOf(order, at);
  const transition = transitionFor(state, action);
  if (transition === undefined) {
    throw new AppError('conflict', 'orders.transition_refused', {
      details: { action, status: order.status, fulfilmentStatus: order.fulfilmentStatus, paymentStatus: order.paymentStatus },
    });
  }
  const reason = words(input.reason, 500);
  if (NEEDS_REASON.includes(action) && reason === '') throw new AppError('invalid', 'orders.reason_required');
  if (transition.refund === 'required' && input.refundedToCustomer !== true) throw new AppError('invalid', 'orders.refund_required');
  const next = applyTransition(state, transition);
  const restock = action === 'return_after' ? input.restock === true : order.restocked;
  // Read before the move: the rows as they are decide the amount, and a correction after a refund is refused before anything changes.
  const movesMoney = action === 'collect' || action === 'fix_uncollect' || transition.refund === 'required';
  const held = action === 'collect' ? await tx.giftOutstanding(order.id) : 0n;
  const money = movesMoney ? planMoney(order, action, transition, await tx.ledgerEntries(order.id), input.payment, held) : undefined;

  const courier = action === 'ship' || action === 'retry' ? courierAfter(order, input) : null;
  await mirrorOrderAction(tx, order, action, next, courier, who, reason);
  await tx.moveOrder({
    orderId: order.id,
    who,
    action,
    reason,
    status: next.status,
    fulfilment: next.fulfilment,
    payment: next.payment,
    attempts: next.attempts,
    refundedAt: transition.refund === 'required' ? at : null,
    restocked: restock,
    courier,
  });

  if (money !== undefined) await writeMoney(tx, order, money, ctx.newId, who);

  // What the order took goes back once (the database's log makes a second call a no-op), in the order of the spec's locks.
  if (transition.stock === 'release' || (transition.stock === 'optional' && restock)) await tx.release(order.id, who);
  if (transition.coupon) await tx.releaseHold(order.id);
  if (next.status === 'returned') {
    await tx.recordReturn({
      id: ctx.newId(),
      orderId: order.id,
      kind: action === 'return_after' ? 'after_delivery' : 'undelivered',
      restocked: input.restockedAlready ?? (transition.stock === 'release' || restock),
      refundMinor: transition.refund === 'required' ? order.totalMinor : '0',
      reason,
    });
  }

  const after = await tx.order(order.id);
  if (after === undefined) throw new AppError('internal', 'orders.vanished');
  await announceMove(tx, order, after, action);
  return after;
}

export type ActionRequest = ActionInput & { readonly action: OrderAction };

/** One merchant action on one order (the panel's buttons). */
export async function perform(ctx: OrdersContext, actor: Actor | undefined, orderId: string, request: ActionRequest): Promise<OrderDetail> {
  const action = request.action;
  if (!MERCHANT_ACTIONS.includes(action)) throw new AppError('invalid', 'orders.action_unknown');
  return asActor(ctx, actor, 'write_orders', async (tx, who, at) => {
    if (OWNER_ONLY.includes(action) && who.kind !== 'owner') throw new AppError('forbidden', 'orders.owner_only');
    const order = await tx.lockOrder(knownOrderId(orderId));
    if (order === undefined) throw new AppError('not_found', 'orders.not_found');
    return detailOf(await applyAction(ctx, tx, order, action, request, at, { kind: who.kind, id: who.id }), at);
  });
}

const SYSTEM_EXPIRY: Who = { kind: 'system', id: 'expiry' };

/**
 * Ends one order whose time to confirm is up (ORD-6). It does nothing when the order is no longer
 * waiting, or its time is not up: a merchant who confirmed a moment ago won the turn (ORD-9).
 */
export async function expireOrder(ctx: OrdersContext, storeId: string, orderId: string): Promise<boolean> {
  const at = ctx.clock.now();
  return ctx.repository.inStore(storeId, { who: SYSTEM_EXPIRY, at }, async (tx) => {
    const order = await tx.lockOrder(orderId);
    if (order === undefined || !awaitsConfirmation(order.status) || order.confirmDeadline.getTime() > at.getTime()) return false;
    await applyAction(ctx, tx, order, 'expire', { reason: 'confirm_timeout' }, at, SYSTEM_EXPIRY);
    return true;
  });
}

/** The worker's job: ends every order whose time is up. Each in its own transaction; one that fails does not hold the others back. */
export async function expireDue(ctx: OrdersContext, limit = 100): Promise<{ readonly expired: number }> {
  const due = await ctx.repository.dueOrders(ctx.clock.now(), limit);
  let expired = 0;
  let failure: unknown;
  for (const { storeId, orderId } of due) {
    try {
      if (await expireOrder(ctx, storeId, orderId)) expired += 1;
    } catch (error) {
      failure ??= error;
    }
  }
  if (failure !== undefined) throw new AppError('internal', 'orders.expiry_failed', { cause: failure });
  return { expired };
}
