// A notification from a provider's server (spec 18.3). The provider checks the signature and says what happened; this
// handles the event in ONE transaction under the hold's row lock, so a repeat, the sweeper and a second server
// each find the hold as the first left it:
//   captured, waiting, in time   the order is made from the hold, confirmed and collected; the hold is paid
//   captured, waiting, past time the hold expires first, then it is handled as late
//   captured, expired (late)     the stock is taken again: the order is made if it is there; if not the money goes back
//   failed, waiting              the hold fails and gives back the stock and the coupon use
//   anything on a hold that has ended, or an event that is neither of these: nothing changes
import { AppError } from '../../../kernel/errors.ts';
import { isPaymentMethod, isUuid, paidOnline, reserveAgain } from '../../orders/index.ts';
import { isAwaiting, isPastTime, isWaitingForLateMoney, type Hold } from '../domain/holds.ts';
import type { PaymentEvent, PaymentProvider } from '../domain/provider.ts';
import type { PaymentsContext } from './context.ts';
import type { PaymentsTransaction } from './ports.ts';
import { PAYMENT_ACTOR, endPaid, endUnpaid, requireSound } from './settle.ts';

export interface NotificationInput {
  readonly storeId: string;
  readonly method: string;
  readonly body: Uint8Array;
  readonly headers: Readonly<Record<string, string>>;
}

type Captured = Extract<PaymentEvent, { kind: 'captured' }>;

async function readEvent(provider: PaymentProvider, input: NotificationInput): Promise<PaymentEvent | undefined> {
  try {
    return await provider.parseNotification({ body: input.body, headers: input.headers });
  } catch (error) {
    // Whatever the provider's reason (a bad signature, a body it cannot read), the sender gets one answer and no detail.
    throw new AppError('invalid', 'payments.notification_rejected', { cause: error });
  }
}

/** True when this is the payment the hold started: its reference, if it has one, and the amount in its currency. */
function isTheHoldsPayment(hold: Hold, event: Captured): boolean {
  return (hold.providerRef === null || hold.providerRef === event.providerRef) && event.amountMinor === hold.amountMinor && event.currency === hold.currency;
}

async function captured(ctx: PaymentsContext, provider: PaymentProvider, tx: PaymentsTransaction, hold: Hold, event: Captured, at: Date): Promise<void> {
  requireSound(hold);
  if (!isTheHoldsPayment(hold, event)) {
    // Money for something else under this order's name: nothing is made, and a person is told.
    await tx.audit({ action: 'payment.capture_mismatch', entityId: hold.orderId, details: { providerRef: event.providerRef, eventId: event.eventId } }, at);
    return;
  }
  const payment = { providerRef: event.providerRef, idempotencyKey: event.eventId };
  if (isAwaiting(hold) && !isPastTime(hold, at)) {
    await endPaid(tx, ctx, hold, payment, at);
    return;
  }
  if (isAwaiting(hold)) await endUnpaid(tx, hold, 'expired', 'time_up', at);
  if (await reserveAgain(tx, hold.snapshot)) {
    await endPaid(tx, ctx, hold, payment, at);
    return;
  }
  // The stock is gone: the money goes back through the provider, and the hold says so only once it has.
  const refund = await provider.refund({
    storeId: hold.storeId,
    orderId: hold.orderId,
    providerRef: event.providerRef,
    amountMinor: hold.amountMinor,
    currency: hold.currency,
    idempotencyKey: `late:${event.eventId}`,
  });
  if (refund.kind === 'done') {
    await tx.settleHold(hold.orderId, 'refunded_late', 'out_of_stock', at);
    await tx.audit({ action: 'payment.refunded_late', entityId: hold.orderId, details: { providerRef: event.providerRef, refundRef: refund.providerRef, eventId: event.eventId } }, at);
  } else {
    await tx.audit({ action: 'payment.refund_pending', entityId: hold.orderId, details: { providerRef: event.providerRef, eventId: event.eventId } }, at);
  }
}

/** Handles one notification. A bad one is `invalid`; one that changes nothing is a success. */
export async function receiveNotification(ctx: PaymentsContext, input: NotificationInput): Promise<void> {
  const method = input.method;
  if (!isUuid(input.storeId)) throw new AppError('not_found', 'payments.method_unavailable');
  const provider = isPaymentMethod(method) && paidOnline(method) ? ctx.providers.forMethod(method) : undefined;
  if (provider === undefined) throw new AppError('not_found', 'payments.method_unavailable');
  const event = await readEvent(provider, input);
  // An id that is no uuid names no hold.
  if (event === undefined || !isUuid(event.orderId)) return;
  const at = ctx.clock.now();
  await ctx.repository.inStore(input.storeId, { who: PAYMENT_ACTOR, at }, async (tx) => {
    const hold = await tx.lockHold(event.orderId);
    if (hold === undefined || hold.method !== provider.method) return;
    if (event.kind === 'captured') {
      if (isAwaiting(hold) || isWaitingForLateMoney(hold)) await captured(ctx, provider, tx, hold, event, at);
      return;
    }
    if (event.kind === 'failed' && isAwaiting(hold) && (hold.providerRef === null || hold.providerRef === event.providerRef)) {
      await endUnpaid(tx, hold, 'failed', event.reason.slice(0, 500), at);
    }
  });
}
