// The sweeper of idle carts (spec 10.1): a cart nobody touched for 30 days is
// deleted with its lines. It is a use case only; the worker that schedules it is
// not built yet. The list of stores is read with the platform role and each store
// is swept inside its own transaction, so the sweeper never writes as the platform.
import type { CheckoutContext } from './context.ts';

export const CART_IDLE_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface Swept {
  readonly stores: number;
  readonly carts: number;
}

export async function sweepIdleCarts(ctx: CheckoutContext): Promise<Swept> {
  const before = new Date(ctx.clock.now().getTime() - CART_IDLE_DAYS * DAY_MS);
  const stores = await ctx.repository.storesWithIdleCarts(before);
  let carts = 0;
  for (const storeId of stores) carts += await ctx.repository.inStore(storeId, (tx) => tx.deleteIdleCarts(before));
  return { stores: stores.length, carts };
}
