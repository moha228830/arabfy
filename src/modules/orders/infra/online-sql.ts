// The stock statement the payments module needs on an order's transaction (migration 0068).
import { sql } from 'kysely';
import type { Tx } from '../../../kernel/db/index.ts';
import type { LateStock } from '../application/online-ports.ts';

export function lateStockMethods(tx: Tx, at: Date): LateStock {
  return {
    // One atomic function: all of the stock or none of it, and an answer instead of an error when it is short.
    async reserveLate(input, by) {
      const r = await sql<{ taken: boolean }>`
        SELECT stock_reserve_late(${input.orderId}::uuid, ${[...input.variantIds]}::uuid[], ${[...input.quantities]}::integer[], ${by.kind}, ${by.id}, ${at}::timestamptz) AS taken`.execute(tx);
      return r.rows[0]?.taken === true;
    },
  };
}
