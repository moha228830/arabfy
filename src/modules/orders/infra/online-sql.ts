// What the payments module takes again on an order's transaction when money came late (migration 0068): the stock, and the coupon's use.
import { sql } from 'kysely';
import type { Tx } from '../../../kernel/db/index.ts';
import type { HoldPort } from '../application/checkout.ts';
import type { LateStock } from '../application/online-ports.ts';

export function lateStockMethods(tx: Tx, at: Date, hold: Pick<HoldPort, 'retakeCoupon'>): LateStock {
  return {
    // One atomic function: all of the stock or none of it, and an answer instead of an error when it is short.
    async reserveLate(input, by) {
      const r = await sql<{ taken: boolean }>`
        SELECT stock_reserve_late(${input.orderId}::uuid, ${[...input.variantIds]}::uuid[], ${[...input.quantities]}::integer[], ${by.kind}, ${by.id}, ${at}::timestamptz) AS taken`.execute(tx);
      const taken = r.rows[0]?.taken === true;
      // The shopper paid the price with the coupon on it, so the use the expiry gave back counts again, past the limit
      // if it must: the next shopper then meets the limit as it truly stands.
      if (taken) await hold.retakeCoupon(input.orderId);
      return taken;
    },
  };
}
