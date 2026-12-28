// OrdersRepository on Postgres through the kernel's withStore (the app role, row level
// security on, one transaction). The rules themselves (the table of moves, the
// invariants, the history, the number) are the database's, in migration 0017; this file
// says which statement to run and turns the database's refusals into the module's errors.
import { sql } from 'kysely';
import { systemClock, type Clock } from '../../../kernel/clock.ts';
import type { Database, Tx } from '../../../kernel/db/index.ts';
import { appendEvent } from '../../../kernel/events/append.ts';
import type { CheckoutHold } from '../application/checkout.ts';
import type { OrdersRepository } from '../application/ports.ts';
import { translate } from './errors.ts';
import { ledgerMethods } from './ledger-sql.ts';
import { orderMethods } from './orders-sql.ts';
import { placeMethods } from './place-sql.ts';
import { returnMethods } from './returns-sql.ts';
import { settlementMethods } from './settlements-sql.ts';
import { shipmentMethods } from './shipments-sql.ts';
import { shopperMethods } from './shopper-sql.ts';
import { lateStockMethods } from './online-sql.ts';
import type { OnlineTransaction } from '../application/online-ports.ts';
import type { WorkContext } from '../application/ports.ts';

/**
 * The orders transaction on a transaction somebody else opened (the payments module's, which makes a hold and an order in
 * one): the actor and the time stamped, checkout's hold and every statement of the module on it.
 */
export async function ordersTransactionOn(tx: Tx, storeId: string, context: WorkContext, checkout: CheckoutHold<Tx>, clock: Clock): Promise<OnlineTransaction> {
  // The transaction's own time and the actor: what the history and the deadlines are stamped with.
  await sql`
    SELECT set_config('app.store_at', ${context.at.toISOString()}, true), set_config('app.order_actor_kind', ${context.who.kind}, true),
           set_config('app.order_actor_id', ${context.who.id}, true)`.execute(tx);
  const hold = checkout.on(tx, storeId);
  return {
    priceAndHold: (orderId, request) => hold.priceAndHold(orderId, request),
    releaseHold: (orderId) => hold.releaseHold(orderId),
    retakeCoupon: (orderId) => hold.retakeCoupon(orderId),
    ...placeMethods(tx, storeId, context.who, context.at),
    ...orderMethods(tx, storeId, context.at),
    ...ledgerMethods(tx, storeId, context.at),
    ...shipmentMethods(tx, storeId, context.at),
    ...settlementMethods(tx, storeId, context.at),
    ...returnMethods(tx, storeId, context.at),
    ...shopperMethods(tx, storeId, context.who, context.at),
    ...lateStockMethods(tx, context.at, hold),
    async announce(event) {
      await appendEvent(tx, event, clock);
    },
  };
}

/** `checkout` is the hold of the checkout module on this database's transaction: the only place the raw transaction meets it. */
export function createPostgresOrders(db: Database, checkout: CheckoutHold<Tx>, clock: Clock = systemClock): OrdersRepository {
  return {
    async inStore(storeId, context, fn) {
      try {
        return await db.withStore(storeId, async (tx) => fn(await ordersTransactionOn(tx, storeId, context, checkout, clock)));
      } catch (error) {
        throw translate(error);
      }
    },

    // The worker sees, across stores, the four columns of the orders whose time is up and nothing more (migration 0017).
    async dueOrders(now, limit) {
      const rows = await db.withPlatform(async (tx) => {
        const r = await sql<{ store_id: string; id: string }>`
          SELECT store_id, id FROM orders WHERE status = 'pending_confirmation' AND confirm_deadline <= ${now}::timestamptz
           ORDER BY confirm_deadline, id LIMIT ${limit}`.execute(tx);
        return r.rows;
      });
      return rows.map((r) => ({ storeId: r.store_id, orderId: r.id }));
    },

    // The sweep sees, across stores, the few columns of the open parcels with a waybill (migration 0120) and nothing more.
    async dueCarrierPolls(query) {
      const rows = await db.withPlatform(async (tx) => {
        const r = await sql<{ store_id: string; id: string; carrier_app: string; waybill: string; pending: boolean }>`
          SELECT store_id, id, carrier_app, waybill, pending FROM (
            SELECT store_id, id, carrier_app, waybill, courier_tracking = '' AS pending, carrier_polled_at, coalesce(carrier_waybill_at, created_at) AS made,
                   row_number() OVER (PARTITION BY store_id ORDER BY coalesce(carrier_polled_at, 'epoch'::timestamptz), id) AS place
              FROM shipments
             WHERE waybill <> '' AND status IN ('unfulfilled', 'preparing', 'out_for_delivery', 'delivery_failed')
               AND (carrier_app = ANY(${[...query.apps]}::text[]) OR courier_tracking = '')
               AND coalesce(carrier_waybill_at, created_at) > ${query.now}::timestamptz - make_interval(secs => ${query.maxAgeMs / 1000}::double precision)
               AND (carrier_polled_at IS NULL OR carrier_polled_at <= ${query.now}::timestamptz - make_interval(secs => ${query.everyMs / 1000}::double precision))
          ) due WHERE place <= ${query.perStore} ORDER BY coalesce(carrier_polled_at, 'epoch'::timestamptz), id LIMIT ${query.limit}`.execute(tx);
        return r.rows;
      });
      return rows.map((r) => ({ storeId: r.store_id, shipmentId: r.id, carrierApp: r.carrier_app, waybill: r.waybill, pending: r.pending }));
    },
  };
}
