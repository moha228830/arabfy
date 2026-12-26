// PaymentsRepository on Postgres: the holds and the orders statements on one transaction of the store (the app role,
// row level security on). `ordersOn` is what the composition root takes from the orders module's infra, so this module
// reaches it without importing it (spec 5.3).
import { sql } from 'kysely';
import type { Database, Tx } from '../../../kernel/db/index.ts';
import type { OnlineTransaction, WorkContext } from '../../orders/index.ts';
import type { PaymentsRepository } from '../application/ports.ts';
import { forwardMethods } from './forward-sql.ts';
import { holdMethods } from './hold-sql.ts';

export interface OrdersOnTransaction {
  on(tx: Tx, storeId: string, context: WorkContext): Promise<OnlineTransaction>;
  /** Turns a refusal of the database into the orders module's own error. */
  translate(error: unknown): unknown;
}

export function createPostgresPayments(db: Database, orders: OrdersOnTransaction): PaymentsRepository {
  return {
    async inStore(storeId, context, fn) {
      try {
        return await db.withStore(storeId, async (tx) => fn({ ...(await orders.on(tx, storeId, context)), ...holdMethods(tx, storeId), ...forwardMethods(tx, storeId) }));
      } catch (error) {
        throw orders.translate(error);
      }
    },

    // The sweeper sees, across stores, four columns of the holds whose time is up and nothing more (migration 0067).
    async dueHolds(now, limit) {
      const rows = await db.withPlatform(async (tx) => {
        const r = await sql<{ store_id: string; id: string }>`
          SELECT store_id, id FROM payment_holds WHERE status = 'awaiting' AND expires_at <= ${now}::timestamptz ORDER BY expires_at, id LIMIT ${limit}`.execute(tx);
        return r.rows;
      });
      return rows.map((r) => ({ storeId: r.store_id, orderId: r.id }));
    },

    // The same view of the refunds waiting for a gateway (migration 0092).
    async dueForwards(now, limit) {
      const rows = await db.withPlatform(async (tx) => {
        const r = await sql<{ store_id: string; ledger_id: string }>`
          SELECT store_id, ledger_id FROM payment_refund_forwards WHERE status = 'pending' AND next_attempt_at <= ${now}::timestamptz ORDER BY next_attempt_at, ledger_id LIMIT ${limit}`.execute(tx);
        return r.rows;
      });
      return rows.map((r) => ({ storeId: r.store_id, ledgerId: r.ledger_id }));
    },
  };
}
