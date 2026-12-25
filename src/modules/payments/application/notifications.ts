// A notification from a provider's server (spec 18.3). The provider checks the signature and says what happened; this
// handles the event in ONE transaction under the hold's row lock, so a repeat, the sweeper and a second server
// each find the hold as the first left it (the money going back to a late payer is asked of the provider after that
// transaction, never inside it):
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
  readonly query?: Readonly<Record<string, string>> | undefined;
}

type Captured = Extract<PaymentEvent, { kind: 'captured' }>;

async function readEvent(provider: PaymentProvider, input: NotificationInput): Promise<PaymentEvent | undefined> {
  try {
    return await provider.parseNotification({ body: input.body, headers: input.headers, query: input.query });
  } catch (error) {
    // Whatever the provider's reason (a bad signature, a body it cannot read), the sender gets one answer and no detail.
    throw new AppError('invalid', 'payments.notification_rejected', { cause: error });
  }
}

/** True when this is the payment the hold started: its reference, if it has one, and the amount in its currency. */
function isTheHoldsPayment(hold: Hold, event: Captured): boolean {
  return (hold.providerRef === null || hold.providerRef === event.providerRef) && event.amountMinor === hold.amountMinor && event.currency === hold.currency;
}

/** What is left to do after the transaction that heard a capture: the stock was gone, so the money goes back (outside any transaction). */
type LateRefund = { readonly hold: Hold; readonly event: Captured };

async function captured(ctx: PaymentsContext, tx: PaymentsTransaction, hold: Hold, event: Captured, at: Date): Promise<LateRefund | undefined> {
  requireSound(hold);
  if (!isTheHoldsPayment(hold, event)) {
    // Money for something else under this order's name: nothing is made, and a person is told.
    await tx.audit({ action: 'payment.capture_mismatch', entityId: hold.orderId, details: { providerRef: event.providerRef, eventId: event.eventId } }, at);
    return undefined;
  }
  const payment = { providerRef: event.providerRef, idempotencyKey: event.eventId };
  if (isAwaiting(hold) && !isPastTime(hold, at)) {
    await endPaid(tx, ctx, hold, payment, at);
    return undefined;
  }
  if (isAwaiting(hold)) await endUnpaid(tx, hold, 'expired', 'time_up', at);
  if (await reserveAgain(tx, hold.snapshot)) {
    await endPaid(tx, ctx, hold, payment, at);
    return undefined;
  }
  return { hold, event };
}

/**
 * The stock is gone: the money goes back through the provider, and the hold says so only once it has. The provider is asked
 * after the transaction that found the stock gone has ended (a gateway's answer is never waited for inside one, and a provider that
 * is down leaves the hold as it was, so the notification's retry asks again).
 */
async function refundLate(ctx: PaymentsContext, provider: PaymentProvider, storeId: string, late: LateRefund): Promise<void> {
  const { hold, event } = late;
  const refund = await provider.refund({
    storeId: hold.storeId,
    orderId: hold.orderId,
    providerRef: event.providerRef,
    amountMinor: hold.amountMinor,
    currency: hold.currency,
    idempotencyKey: `late:${event.eventId}`,
    refundedBeforeMinor: 0n,
  });
  const at = ctx.clock.now();
  await ctx.repository.inStore(storeId, { who: PAYMENT_ACTOR, at }, async (tx) => {
    const current = await tx.lockHold(hold.orderId);
    if (current === undefined || !isWaitingForLateMoney(current)) return;
    if (refund.kind === 'done') {
      await tx.settleHold(hold.orderId, 'refunded_late', 'out_of_stock', at);
      await tx.audit({ action: 'payment.refunded_late', entityId: hold.orderId, details: { providerRef: event.providerRef, refundRef: refund.providerRef, eventId: event.eventId } }, at);
    } else {
      await tx.audit({ action: 'payment.refund_pending', entityId: hold.orderId, details: { providerRef: event.providerRef, eventId: event.eventId } }, at);
    }
  });
}

/** Handles one notification. A bad one is `invalid`; one that changes nothing is a success. */
export async function receiveNotification(ctx: PaymentsContext, input: NotificationInput): Promise<void> {
  const method = input.method;
  if (!isUuid(input.storeId)) throw new AppError('not_found', 'payments.method_unavailable');
  // A store that installed a gateway as an app hears through the one entry of the apps (spec 18.4): checked, recorded, answered, worked later.
  if (isPaymentMethod(method) && paidOnline(method) && ctx.inbound !== undefined && (await ctx.inbound(input.storeId, method, { body: input.body, headers: input.headers, query: input.query }))) return;
  const provider = isPaymentMethod(method) && paidOnline(method) ? await ctx.providers.forMethod(input.storeId, method, 'settle') : undefined;
  if (provider === undefined) throw new AppError('not_found', 'payments.method_unavailable');
  const event = await readEvent(provider, input);
  if (event === undefined) return;
  await applyEvent(ctx, input.storeId, method, event);
}

/**
 * What an event does, given that it is a signed event of this store's provider for this method. The inbound entry of m20 checked
 * and recorded it; its worker calls this, so a repeat (a retry after a crash) finds the hold as the first run left it.
 */
export async function applyEvent(ctx: PaymentsContext, storeId: string, method: string, event: PaymentEvent): Promise<void> {
  // An id that is no uuid names no hold.
  if (!isUuid(event.orderId) || !isPaymentMethod(method)) return;
  const provider = await ctx.providers.forMethod(storeId, method, 'settle');
  if (provider === undefined) throw new AppError('not_found', 'payments.method_unavailable');
  const at = ctx.clock.now();
  const late = await ctx.repository.inStore(storeId, { who: PAYMENT_ACTOR, at }, async (tx) => {
    const hold = await tx.lockHold(event.orderId);
    if (hold === undefined || hold.method !== provider.method) return undefined;
    if (event.kind === 'captured') return isAwaiting(hold) || isWaitingForLateMoney(hold) ? captured(ctx, tx, hold, event, at) : undefined;
    if (event.kind === 'failed' && isAwaiting(hold) && (hold.providerRef === null || hold.providerRef === event.providerRef)) {
      await endUnpaid(tx, hold, 'failed', event.reason.slice(0, 500), at);
    }
    return undefined;
  });
  if (late !== undefined) await refundLate(ctx, provider, storeId, late);
}
