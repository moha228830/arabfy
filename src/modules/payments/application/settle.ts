// How a hold ends, once (spec 18.3). Every function here runs on the transaction that holds the hold's row, so two
// things that would end it (a notification, the sweeper, a failed start) take turns and the second finds it ended.
import { AppError } from '../../../kernel/errors.ts';
import { createPaidOrder, type Who } from '../../orders/index.ts';
import type { Hold } from '../domain/holds.ts';
import type { PaymentsTransaction } from './ports.ts';

export const PAYMENT_ACTOR: Who = { kind: 'system', id: 'payment' };

/** Gives back the stock and the coupon use the hold took, in the order the spec locks them (stock, then coupon). Both are safe to ask twice. */
async function giveBack(tx: PaymentsTransaction, hold: Hold): Promise<void> {
  await tx.release(hold.orderId, PAYMENT_ACTOR);
  await tx.releaseHold(hold.orderId);
}

/** The shopper did not pay in time, or the payment failed: the hold ends and what it took goes back. */
export async function endUnpaid(tx: PaymentsTransaction, hold: Hold, status: 'failed' | 'expired', reason: string, at: Date): Promise<void> {
  await giveBack(tx, hold);
  await tx.settleHold(hold.orderId, status, reason, at);
}

/** The money arrived in time: the order is made from the hold, confirmed and collected, and the hold is paid. */
export async function endPaid(
  tx: PaymentsTransaction,
  ctx: { readonly newId: () => string },
  hold: Hold,
  payment: { readonly providerRef: string; readonly idempotencyKey: string },
  at: Date,
): Promise<void> {
  await createPaidOrder(ctx, tx, hold.snapshot, payment, at, hold.storeId);
  await tx.settleHold(hold.orderId, 'paid', '', at);
}

/** Refuses a hold whose stored request is not the one it was made for (a bug or a tampered row): the payment stops, nothing is made. */
export function requireSound(hold: Hold): void {
  if (hold.snapshot.orderId !== hold.orderId || BigInt(hold.snapshot.quote.totalMinor) !== hold.amountMinor || hold.snapshot.quote.currency !== hold.currency) {
    throw new AppError('internal', 'payments.hold_unsound');
  }
}
