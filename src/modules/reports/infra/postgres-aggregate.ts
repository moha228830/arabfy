// Writing the aggregates (spec 18.10): the database's report_apply counts one order, and this chooses which orders, when.
import { sql } from 'kysely';
import type { Database, Tx } from '../../../kernel/db/index.ts';
import type { ConsumerContext } from '../../../kernel/events/index.ts';
import { isCurrencyCode } from '../../../kernel/money/currencies.ts';
import { AppError } from '../../../kernel/errors.ts';
import { timeZoneOf } from '../../overview/index.ts';
import { REPORT_EVENT_TYPES, type OrderCounter } from '../application/consumer.ts';
import type { MaintenanceRepository } from '../application/maintenance.ts';

async function zoneOfStore(tx: Tx): Promise<string> {
  const r = await sql<{ currency: string }>`SELECT currency FROM current_store()`.execute(tx);
  const currency = r.rows[0]?.currency;
  if (currency === undefined || !isCurrencyCode(currency)) throw new AppError('not_found', 'store.not_found');
  return timeZoneOf(currency);
}

async function applyOrders(tx: Tx, storeId: string, orderIds: readonly string[]): Promise<void> {
  const zone = await zoneOfStore(tx);
  // In one order, so two events about the same orders take the same locks in the same order.
  for (const id of [...new Set(orderIds)].toSorted()) await sql`SELECT report_apply(${storeId}::uuid, ${id}::uuid, ${zone}::text)`.execute(tx);
}

export const orderCounter: OrderCounter = {
  count: (context: ConsumerContext, orderIds) => applyOrders(context.tx, context.event.storeId, orderIds),
  async ordersOfShipments(context, shipmentIds) {
    const r = await sql<{ order_id: string }>`SELECT DISTINCT order_id FROM shipments WHERE store_id = ${context.event.storeId} AND id = ANY(${[...shipmentIds]}::uuid[])`.execute(context.tx);
    return r.rows.map((row) => row.order_id);
  },
};

/** How far back the daily check looks for a day to check. */
const CHECK_WINDOW_DAYS = 35;

const HOUR_METRICS = ['orders', 'gross', 'discounts', 'goods_refunded', 'refunded', 'total'] as const;

export function createPostgresMaintenance(db: Pick<Database, 'withStore' | 'withPlatform'>): MaintenanceRepository {
  return {
    async unfinished(version, limit) {
      const rows = await db.withPlatform(async (tx) => {
        const r = await sql<{ id: string }>`
          SELECT s.id FROM stores s LEFT JOIN report_state r ON r.store_id = s.id
           WHERE s.status <> 'deleted' AND (r.store_id IS NULL OR r.version <> ${version} OR r.backfilled_at IS NULL)
           ORDER BY s.id LIMIT ${limit}`.execute(tx);
        return r.rows;
      });
      return rows.map((r) => r.id);
    },

    backfillPage: (storeId, version, pageSize) =>
      db.withStore(storeId, async (tx) => {
        const state = await sql<{ version: number; cursor_number: string; done: boolean }>`
          SELECT version, cursor_number::text AS cursor_number, backfilled_at IS NOT NULL AS done FROM report_state WHERE store_id = ${storeId} FOR UPDATE`.execute(tx);
        let cursor = state.rows[0]?.cursor_number ?? '0';
        if (state.rows[0] === undefined || state.rows[0].version !== version) {
          await sql`SELECT report_reset(${storeId}::uuid)`.execute(tx);
          await sql`INSERT INTO report_state (store_id, version) VALUES (${storeId}, ${version})
                    ON CONFLICT (store_id) DO UPDATE SET version = ${version}, cursor_number = 0, backfilled_at = NULL`.execute(tx);
          cursor = '0';
        } else if (state.rows[0].done) {
          return true;
        }
        const page = await sql<{ id: string; number: string }>`
          SELECT id, number::text AS number FROM orders WHERE store_id = ${storeId} AND number > ${cursor}::bigint ORDER BY number LIMIT ${pageSize}`.execute(tx);
        await applyOrders(tx, storeId, page.rows.map((r) => r.id));
        const last = page.rows.at(-1)?.number ?? cursor;
        const done = page.rows.length < pageSize;
        await sql`UPDATE report_state SET cursor_number = ${last}::bigint, backfilled_at = ${done ? sql`now()` : sql`NULL`} WHERE store_id = ${storeId}`.execute(tx);
        return done;
      }),

    async sample(version, limit) {
      const rows = await db.withPlatform(async (tx) => {
        const r = await sql<{ store_id: string }>`
          SELECT store_id FROM report_state WHERE version = ${version} AND backfilled_at IS NOT NULL ORDER BY random() LIMIT ${limit}`.execute(tx);
        return r.rows;
      });
      return rows.map((r) => r.store_id);
    },

    checkDay: (storeId) =>
      db.withStore(storeId, async (tx) => {
        // An event not yet consumed would look like a difference.
        const waiting = await sql`
          SELECT 1 FROM outbox_events WHERE store_id = ${storeId} AND type = ANY(${[...REPORT_EVENT_TYPES]}::text[]) AND done_at IS NULL AND dead_at IS NULL LIMIT 1`.execute(tx);
        if (waiting.rows.length > 0) return undefined;
        const zone = await zoneOfStore(tx);
        const picked = await sql<{ day: string }>`
          SELECT report_local_day(created_at, ${zone}::text)::text AS day FROM orders
           WHERE store_id = ${storeId} AND created_at > now() - make_interval(days => ${CHECK_WINDOW_DAYS}::integer)
           ORDER BY random() LIMIT 1`.execute(tx);
        const day = picked.rows[0]?.day;
        if (day === undefined) return undefined;
        const sums = sql.join(HOUR_METRICS.map((m) => sql`coalesce(sum(${sql.raw(m)}), 0)::text AS ${sql.raw(m)}`));
        const stored = await sql<Record<string, string>>`SELECT ${sums} FROM report_hours WHERE store_id = ${storeId} AND report_local_day(bucket, ${zone}::text) = ${day}::date`.execute(tx);
        // Every order that could add to that day: placed, paid, refunded, returned, invoiced or shipped on it.
        const raw = await sql<{ m: string; v: string }>`
          WITH bounds AS (SELECT (${day}::date::timestamp AT TIME ZONE ${zone}::text) - interval '1 hour' AS a, ((${day}::date + 1)::timestamp AT TIME ZONE ${zone}::text) + interval '1 hour' AS b),
          touched AS (
            SELECT o.id FROM orders o, bounds WHERE o.store_id = ${storeId} AND o.created_at >= a AND o.created_at < b
            UNION SELECT p.order_id FROM payment_transactions p, bounds WHERE p.store_id = ${storeId} AND p.at >= a AND p.at < b
            UNION SELECT h.order_id FROM order_status_history h, bounds WHERE h.store_id = ${storeId} AND h.at >= a AND h.at < b
          )
          SELECT f.m, sum(f.v)::text AS v
            FROM touched t
            CROSS JOIN LATERAL report_facts_of(${storeId}::uuid, t.id, ${zone}::text, (SELECT collections FROM report_order_facts x WHERE x.store_id = ${storeId} AND x.order_id = t.id)) f
           WHERE f.t = 'hours' AND report_local_day(f.at, ${zone}::text) = ${day}::date
           GROUP BY f.m`.execute(tx);
        const expected = new Map(raw.rows.map((r) => [r.m, BigInt(r.v)]));
        const matches = HOUR_METRICS.every((m) => BigInt(stored.rows[0]?.[m] ?? '0') === (expected.get(m) ?? 0n));
        return { day, matches };
      }),
  };
}
