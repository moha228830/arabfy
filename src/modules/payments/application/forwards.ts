// Money given back through a gateway (spec 18.4, PAY-15). A refund of a card order is a ledger row written in the order's own
// transaction; the migration queues it here in the same transaction; this is the worker that tells the gateway, outside any
// transaction. Each refund is asked once however often the worker comes back: a gateway that answers is believed, and a refund
// whose answer was lost is asked again with what the gateway had already given back, so it cannot give twice.
import { AppError } from '../../../kernel/errors.ts';
import type { PaymentsContext } from './context.ts';
import { PAYMENT_ACTOR } from './settle.ts';

/** After this many tries a refund is given up on and the merchant is told to give the money back by hand. */
export const MAX_FORWARD_ATTEMPTS = 8;

async function finish(ctx: PaymentsContext, storeId: string, ledgerId: string, orderId: string, outcome: 'done' | 'refused', result: { providerRef: string | null; reason: string }): Promise<void> {
  const at = ctx.clock.now();
  await ctx.repository.inStore(storeId, { who: PAYMENT_ACTOR, at }, async (tx) => {
    await tx.finishForward(ledgerId, outcome, result, at);
    await tx.audit(
      { action: outcome === 'done' ? 'payment.refund_forwarded' : 'payment.refund_refused', entityId: orderId, details: { ledgerId, reason: result.reason.slice(0, 100) } },
      at,
    );
  });
}

/** Sends one refund; false when it was not this worker's to send (done, not due, taken, or waiting for an earlier refund). */
export async function forwardRefund(ctx: PaymentsContext, storeId: string, ledgerId: string): Promise<boolean> {
  const at = ctx.clock.now();
  const job = await ctx.repository.inStore(storeId, { who: PAYMENT_ACTOR, at }, (tx) => tx.claimForward(ledgerId, at));
  if (job === undefined) return false;
  if (job.providerRef === null) {
    // The order was collected by hand: the gateway never heard of this payment, so the merchant gives the money back by hand.
    await finish(ctx, storeId, ledgerId, job.orderId, 'refused', { providerRef: null, reason: 'no_payment_at_gateway' });
    return true;
  }
  const exhausted = job.attempts >= MAX_FORWARD_ATTEMPTS;
  try {
    const provider = await ctx.providers.forMethod(storeId, 'card', 'settle');
    if (provider === undefined) throw new AppError('unavailable', 'payments.method_unavailable');
    const result = await provider.refund({
      storeId,
      orderId: job.orderId,
      providerRef: job.providerRef,
      amountMinor: job.amountMinor,
      currency: job.currency,
      idempotencyKey: job.idempotencyKey,
      refundedBeforeMinor: job.refundedBeforeMinor,
    });
    if (result.kind === 'done') await finish(ctx, storeId, ledgerId, job.orderId, 'done', { providerRef: result.providerRef, reason: '' });
    else await finish(ctx, storeId, ledgerId, job.orderId, 'refused', { providerRef: null, reason: result.kind === 'refused' ? result.reason : 'offline' });
    return true;
  } catch (error) {
    if (!exhausted) return false;
    await finish(ctx, storeId, ledgerId, job.orderId, 'refused', { providerRef: null, reason: error instanceof AppError ? error.code : 'gateway_unavailable' });
    return true;
  }
}

/** The worker's job: sends the refunds that are due. One that fails does not hold the others back. */
export async function forwardDueRefunds(ctx: PaymentsContext, limit = 50): Promise<{ readonly sent: number }> {
  const due = await ctx.repository.dueForwards(ctx.clock.now(), limit);
  let sent = 0;
  for (const { storeId, ledgerId } of due) {
    try {
      if (await forwardRefund(ctx, storeId, ledgerId)) sent += 1;
    } catch {
      // The row was taken: its next try is already set; the failure of this one is not the others'.
    }
  }
  return { sent };
}
