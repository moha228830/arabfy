// The holds whose time is up (spec 18.3): each ends `expired`, and the stock and the coupon use it took go back, once.
// Each in its own transaction under the hold's row lock, so two sweepers (two instances, or a sweeper and a
// notification) take turns and the second finds nothing to do.
import { isAwaiting, isPastTime } from '../domain/holds.ts';
import type { PaymentsContext } from './context.ts';
import { PAYMENT_ACTOR, endUnpaid } from './settle.ts';

/** Ends one hold whose time is up; false when it is not (it was paid or ended first, or its time is not up). */
export async function expireHold(ctx: PaymentsContext, storeId: string, orderId: string): Promise<boolean> {
  const at = ctx.clock.now();
  return ctx.repository.inStore(storeId, { who: PAYMENT_ACTOR, at }, async (tx) => {
    const hold = await tx.lockHold(orderId);
    if (hold === undefined || !isAwaiting(hold) || !isPastTime(hold, at)) return false;
    await endUnpaid(tx, hold, 'expired', 'time_up', at);
    return true;
  });
}

/** The worker's job: ends every hold whose time is up. One that fails does not hold the others back. */
export async function expireDueHolds(ctx: PaymentsContext, limit = 100): Promise<{ readonly expired: number }> {
  const due = await ctx.repository.dueHolds(ctx.clock.now(), limit);
  let expired = 0;
  let failure: unknown;
  for (const { storeId, orderId } of due) {
    try {
      if (await expireHold(ctx, storeId, orderId)) expired += 1;
    } catch (error) {
      failure ??= error;
    }
  }
  if (failure !== undefined) throw failure;
  return { expired };
}
