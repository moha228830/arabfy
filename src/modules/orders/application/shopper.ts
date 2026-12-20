// What the shopper's own pages need after the order: to look it up by its tracking link
// or by its number and phone (spec 10.4, ORD-20). Every miss answers with the same words,
// whether the number was wrong or the phone was; and too many misses from one source are
// refused for a while, even a right guess.
import { AppError } from '../../../kernel/errors.ts';
import { normalizePhoneFor } from '../../../kernel/phone.ts';
import type { TrackingQuery, TrackingView, Who } from '../domain/types.ts';
import type { OrdersContext } from './context.ts';
import { requireIp } from './input.ts';

/** Ten wrong guesses in a quarter of an hour, per address and per order number. */
export const TRACKING_LIMIT = { misses: 10, windowMs: 15 * 60 * 1000 } as const;
const TRACKING: Who = { kind: 'shopper', id: 'tracking' };
const NOBODY = '+000000000000';

export interface TrackOrderInput {
  readonly storeId: string;
  readonly ip: string;
  readonly query: TrackingQuery;
}

export async function trackOrder(ctx: OrdersContext, input: TrackOrderInput): Promise<TrackingView> {
  const ip = requireIp(input.ip);
  const at = ctx.clock.now();
  const result = await ctx.repository.inStore(input.storeId, { who: TRACKING, at }, async (tx) => {
    const query = input.query;
    if ('token' in query) return tx.track({ token: query.token.slice(0, 64) }, ip, TRACKING_LIMIT);
    // A phone that is no phone of the store's country cannot match: it is looked up as nobody's and counted as a miss.
    const phone = normalizePhoneFor(query.phone, await tx.currency()) ?? NOBODY;
    const number = Number.isSafeInteger(query.number) && query.number > 0 ? query.number : 0;
    return tx.track({ number, phone }, ip, TRACKING_LIMIT);
  });
  if (result.kind === 'limited') throw new AppError('limit', 'orders.tracking_limited');
  if (result.kind === 'miss' || result.view === undefined) throw new AppError('not_found', 'orders.tracking_not_found');
  return result.view;
}
