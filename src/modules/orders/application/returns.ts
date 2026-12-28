// Returns (spec 18.7): the merchant asks back delivered lines, decides, and records what came back. Each line that came back is
// restocked or written off; the money goes back through the partial refund of spec 18.3, linked to the return, never above what is
// still refundable. When everything delivered is back, the order itself becomes «returned» by its own table (return_after), once.
import type { Actor } from '../../../kernel/actor.ts';
import { AppError } from '../../../kernel/errors.ts';
import { isCollected } from '../domain/machines.ts';
import { refundable } from '../domain/ledger.ts';
import type { OrderView } from '../domain/types.ts';
import type { RefundTo } from '../domain/refunds.ts';
import { lineRefund } from './refunds.ts';
import { DISPOSITIONS, RETURNED, returnableQuantity, returnLineAmount, type Disposition, type ReturnView } from '../domain/returns.ts';
import { SHIPPED } from '../domain/shipments.ts';
import { applyAction } from './actions.ts';
import { asActor, knownOrderId, type OrdersContext } from './context.ts';
import { giftShare, sumsOf } from './ledger.ts';
import type { MoveTransaction, OrdersTransaction } from './ports.ts';
import type { ReceivedLine } from './return-ports.ts';

export const MAX_RETURN_LINES = 50;

export interface ReturnRequest {
  readonly lines: readonly { readonly lineId: string; readonly quantity: number }[];
  readonly reason?: string | undefined;
  /** The delivery fee goes back with this return (once per order, and only what no other return or refund took). */
  readonly refundShipping?: boolean | undefined;
}

export interface ReceiveInput {
  readonly lines: readonly { readonly lineId: string; readonly receivedQuantity: number; readonly disposition: Disposition }[];
  /** The merchant ticks that the money went back to the shopper: it is recorded as paid by the ledger. */
  readonly note?: string | undefined;
  /** Where the money goes when gift cards paid part of the order (spec 18.14). */
  readonly refundTo?: RefundTo | undefined;
}

function text(value: string | undefined, what: string): string {
  const v = (value ?? '').trim();
  if (v.length > 500) throw new AppError('invalid', `returns.${what}_too_long`);
  return v;
}

/** What each line of the order had delivered: its quantity in the parcels that arrived. */
function deliveredOf(order: OrderView, lineId: string): number {
  return order.shipments.filter((s) => s.status === SHIPPED.delivered).reduce((sum, s) => sum + (s.lines.find((l) => l.orderLineId === lineId)?.quantity ?? 0), 0);
}

async function lockedOrder(tx: OrdersTransaction, orderId: string): Promise<OrderView> {
  const order = await tx.lockOrder(knownOrderId(orderId));
  if (order === undefined) throw new AppError('not_found', 'orders.not_found');
  return order;
}

function returnIn(returns: readonly ReturnView[], returnId: string): ReturnView {
  const found = returns.find((r) => r.id === returnId);
  if (found === undefined) throw new AppError('not_found', 'returns.not_found');
  return found;
}

/** The delivery fee that is still free to go back: what the order charged, less what refunds and live returns took. */
function shippingLeft(order: OrderView, refunded: bigint, returns: readonly ReturnView[]): bigint {
  const asked = returns.filter((r) => r.status !== RETURNED.refused && r.status !== RETURNED.received).reduce((sum, r) => sum + BigInt(r.refundShippingMinor), 0n);
  const left = BigInt(order.deliveryMinor) - refunded - asked;
  return left > 0n ? left : 0n;
}

export async function requestReturn(ctx: OrdersContext, actor: Actor | undefined, orderId: string, request: ReturnRequest): Promise<ReturnView> {
  const reason = text(request.reason, 'reason');
  return asActor(ctx, actor, 'write_orders', async (tx, who) => {
    const order = await lockedOrder(tx, orderId);
    if (order.status !== 'confirmed' && order.status !== 'completed') throw new AppError('conflict', 'returns.order_not_returnable');
    if (!isCollected(order.paymentStatus)) throw new AppError('conflict', 'returns.not_collected');
    if (request.lines.length === 0 || request.lines.length > MAX_RETURN_LINES || new Set(request.lines.map((l) => l.lineId)).size !== request.lines.length) throw new AppError('invalid', 'returns.lines_invalid');
    const returns = await tx.returnsOf(order.id);
    for (const asked of request.lines) {
      const line = order.lines.find((l) => l.id === asked.lineId);
      if (line === undefined) throw new AppError('invalid', 'returns.line_unknown');
      if (!Number.isInteger(asked.quantity) || asked.quantity < 1) throw new AppError('invalid', 'returns.quantity_invalid');
      if (asked.quantity > returnableQuantity(deliveredOf(order, line.id), returns, line.id)) throw new AppError('conflict', 'returns.quantity_exceeds');
    }
    const refundedShipping = (await tx.refundsOf(order.id)).reduce((sum, r) => sum + BigInt(r.shippingMinor), 0n);
    const shipping = request.refundShipping === true ? shippingLeft(order, refundedShipping, returns) : 0n;
    if (request.refundShipping === true && shipping === 0n) throw new AppError('conflict', 'returns.shipping_claimed');
    const id = ctx.newId();
    await tx.insertReturn({ id, orderId: order.id, reason, refundShippingMinor: shipping, lines: request.lines.map((l) => ({ orderLineId: l.lineId, quantity: l.quantity })) }, { kind: who.kind, id: who.id });
    return returnIn(await tx.returnsOf(order.id), id);
  });
}

export async function decideReturn(ctx: OrdersContext, actor: Actor | undefined, orderId: string, returnId: string, decision: { readonly approve: boolean; readonly note?: string | undefined }): Promise<ReturnView> {
  const note = text(decision.note, 'note');
  return asActor(ctx, actor, 'write_orders', async (tx) => {
    const order = await lockedOrder(tx, orderId);
    const returns = await tx.returnsOf(order.id);
    if (returnIn(returns, returnId).status !== RETURNED.requested) throw new AppError('conflict', 'returns.transition_refused');
    await tx.decideReturn(returnId, decision.approve ? 'approved' : 'refused', note);
    return returnIn(await tx.returnsOf(order.id), returnId);
  });
}

/** Everything delivered is back: each line's received quantities over all returns equal what was delivered, and the order is whole and paid. */
function everythingBack(order: OrderView, returns: readonly ReturnView[]): boolean {
  if (order.status !== 'completed') return false;
  return order.lines.every((line) => {
    const delivered = deliveredOf(order, line.id);
    const back = returns.filter((r) => r.status === RETURNED.received).reduce((sum, r) => sum + (r.lines.find((l) => l.orderLineId === line.id)?.receivedQuantity ?? 0), 0);
    return delivered > 0 && back === delivered && delivered === line.quantity;
  });
}

/** What the units of a returned line are worth to the shopper: for an order of a registered store its net paid share (as a partial refund gives it back), else the net value. */
function returnAmount(order: OrderView, lines: Parameters<typeof returnLineAmount>[1], lineId: string, earlier: number, quantity: number): bigint {
  const line = order.lines.find((l) => l.id === lineId);
  if (order.tax !== undefined && line !== undefined) return lineRefund(order, line, earlier, quantity);
  return returnLineAmount(BigInt(order.discountMinor), lines, lineId, earlier, quantity);
}

async function refundFor(
  ctx: OrdersContext,
  tx: MoveTransaction,
  order: OrderView,
  ret: ReturnView,
  received: readonly ReceivedLine[],
  who: { readonly kind: string; readonly id: string },
  to: RefundTo | undefined,
): Promise<{ readonly refundId: string; readonly refundedMinor: bigint } | null> {
  const prior = await tx.refundsOf(order.id);
  const lines = order.lines.map((l) => ({ id: l.id, quantity: l.quantity, lineTotalMinor: BigInt(l.lineTotalMinor) }));
  const parts = received
    .filter((r) => r.receivedQuantity > 0)
    .map((r) => {
      const earlier = prior.reduce((sum, p) => sum + (p.lines.find((l) => l.lineId === r.orderLineId)?.quantity ?? 0), 0);
      return { line: r, earlier, amount: returnAmount(order, lines, r.orderLineId, earlier, r.receivedQuantity) };
    });
  if (parts.length === 0) return null;
  const shipping = BigInt(ret.refundShippingMinor);
  const amount = parts.reduce((sum, p) => sum + p.amount, 0n) + shipping;
  if (amount === 0n) return null;
  const entries = await tx.ledgerEntries(order.id);
  if (amount > refundable(sumsOf(entries))) throw new AppError('conflict', 'payments.refund_exceeds');
  const id = ctx.newId();
  await tx.addRefund(
    {
      id,
      orderId: order.id,
      amountMinor: amount,
      shippingMinor: shipping,
      reason: `return ${String(ret.number)}`,
      returnId: ret.id,
      lines: parts.map((p) => {
        const line = order.lines.find((l) => l.id === p.line.orderLineId);
        return { lineId: p.line.orderLineId, variantId: line?.variantId ?? '', quantity: p.line.receivedQuantity, amountMinor: p.amount.toString(), restock: p.line.disposition === 'restock' };
      }),
    },
    who,
  );
  const written = await tx.appendLedger(
    { id: ctx.newId(), orderId: order.id, kind: 'refund', amountMinor: amount, giftMinor: giftShare(entries, amount, to), currency: order.currency, provider: order.paymentMethod, providerRef: null, idempotencyKey: `refund:${id}`, refundId: id },
    who,
  );
  if (!written) throw new AppError('internal', 'payments.refund_not_written');
  for (const p of parts) {
    const line = order.lines.find((l) => l.id === p.line.orderLineId);
    if (p.line.disposition === 'restock' && line !== undefined) await tx.restockLine({ orderId: order.id, variantId: line.variantId, quantity: p.line.receivedQuantity, refundId: id }, who);
  }
  return { refundId: id, refundedMinor: amount };
}

/** What came back: each line restocked or written off, the money returned by line, and the order «returned» once all is back. */
export async function receiveReturn(ctx: OrdersContext, actor: Actor | undefined, orderId: string, returnId: string, input: ReceiveInput): Promise<ReturnView> {
  return asActor(ctx, actor, 'write_orders', async (tx, who, at) => {
    const by = { kind: who.kind, id: who.id };
    const order = await lockedOrder(tx, orderId);
    const returns = await tx.returnsOf(order.id);
    const ret = returnIn(returns, returnId);
    if (ret.status !== RETURNED.approved) throw new AppError('conflict', 'returns.transition_refused');
    if (!isCollected(order.paymentStatus)) throw new AppError('conflict', 'returns.not_collected');
    const said = new Map(input.lines.map((l) => [l.lineId, l]));
    if (said.size !== input.lines.length || said.size !== ret.lines.length) throw new AppError('invalid', 'returns.lines_invalid');
    const received: ReceivedLine[] = ret.lines.map((asked) => {
      const got = said.get(asked.orderLineId);
      if (got === undefined) throw new AppError('invalid', 'returns.lines_invalid');
      if (!DISPOSITIONS.includes(got.disposition)) throw new AppError('invalid', 'returns.disposition_invalid');
      if (!Number.isInteger(got.receivedQuantity) || got.receivedQuantity < 0 || got.receivedQuantity > asked.quantity) throw new AppError('invalid', 'returns.received_invalid');
      return { orderLineId: asked.orderLineId, receivedQuantity: got.receivedQuantity, disposition: got.disposition, refundMinor: 0n };
    });
    const refund = await refundFor(ctx, tx, order, ret, received, by, input.refundTo);
    const amounts = new Map<string, bigint>();
    if (refund !== null) {
      const lines = order.lines.map((l) => ({ id: l.id, quantity: l.quantity, lineTotalMinor: BigInt(l.lineTotalMinor) }));
      const prior = await tx.refundsOf(order.id);
      for (const r of received) {
        const earlier = prior.filter((p) => p.id !== refund.refundId).reduce((sum, p) => sum + (p.lines.find((l) => l.lineId === r.orderLineId)?.quantity ?? 0), 0);
        if (r.receivedQuantity > 0) amounts.set(r.orderLineId, returnAmount(order, lines, r.orderLineId, earlier, r.receivedQuantity));
      }
    }
    await tx.receiveReturn(returnId, received.map((r) => ({ ...r, refundMinor: amounts.get(r.orderLineId) ?? 0n })), refund);
    const after = await tx.returnsOf(order.id);
    const fresh = await tx.order(order.id);
    if (fresh !== undefined && everythingBack(fresh, after)) {
      const restocked = after.some((r) => r.lines.some((l) => l.disposition === 'restock' && (l.receivedQuantity ?? 0) > 0));
      await applyAction(ctx, tx, fresh, 'return_after', { reason: 'every delivered line came back', refundedToCustomer: true, restock: false, restockedAlready: restocked }, at, by);
    }
    return returnIn(after, returnId);
  });
}

export function listReturns(ctx: OrdersContext, actor: Actor | undefined, orderId: string): Promise<readonly ReturnView[]> {
  return asActor(ctx, actor, 'read_orders', async (tx) => {
    const order = await tx.order(knownOrderId(orderId));
    if (order === undefined) throw new AppError('not_found', 'orders.not_found');
    return tx.returnsOf(order.id);
  });
}
