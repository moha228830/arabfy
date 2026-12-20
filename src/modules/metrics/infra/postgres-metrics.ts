// MetricsReader on Postgres: every number of spec 18 is one query over
// funnel_events, read in one read-only transaction as the platform role, so the
// figures agree with each other. Counts of people are counts of ids; nothing
// returned names anyone.
//
// Store events carry the store (`store_ref`) and merchant events the account;
// the account that owns a store is the one on that store's `store_created` event.
import { sql } from 'kysely';
import type { Database, Tx } from '../../../kernel/db/index.ts';
import { shareOf, type ProductMetrics } from '../domain/funnel.ts';
import type { MetricsReader } from '../application/ports.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

async function one<T extends object>(tx: Tx, query: ReturnType<typeof sql<T>>): Promise<T> {
  const row = (await query.execute(tx)).rows[0];
  if (row === undefined) throw new Error('an aggregate query returned no row');
  return row;
}

const num = (value: unknown): number => (value === null || value === undefined ? 0 : Number(value));
const maybe = (value: unknown): number | null => (value === null || value === undefined ? null : Number(value));

export function createPostgresMetricsReader(db: Pick<Database, 'withPlatform'>): MetricsReader {
  return {
    read: (now) => db.withPlatform((tx) => readAll(tx, now)),
  };
}

async function readAll(tx: Tx, now: Date): Promise<ProductMetrics> {
  const fortnightAgo = new Date(now.getTime() - 14 * DAY_MS);
  const monthAgo = new Date(now.getTime() - 28 * DAY_MS);

  const funnel = await one<Record<string, string>>(
    tx,
    sql`
      WITH owner AS (SELECT store_ref, account_id FROM funnel_events WHERE kind = 'store_created' AND account_id IS NOT NULL)
      SELECT
        (SELECT count(DISTINCT account_id) FROM funnel_events WHERE kind = 'signed_up')::text AS signed_up,
        (SELECT count(DISTINCT account_id) FROM owner)::text AS store_created,
        (SELECT count(DISTINCT o.account_id) FROM owner o WHERE EXISTS (SELECT 1 FROM funnel_events e WHERE e.store_ref = o.store_ref AND e.kind = 'store_published'))::text AS store_published,
        (SELECT count(DISTINCT o.account_id) FROM owner o WHERE EXISTS (SELECT 1 FROM funnel_events e WHERE e.store_ref = o.store_ref AND e.kind = 'product_added'))::text AS first_product,
        (SELECT count(DISTINCT o.account_id) FROM owner o WHERE EXISTS (SELECT 1 FROM funnel_events e WHERE e.store_ref = o.store_ref AND e.kind = 'order_placed'))::text AS first_order,
        (SELECT count(DISTINCT store_ref) FROM funnel_events WHERE kind = 'store_created')::text AS stores_created,
        (SELECT count(DISTINCT store_ref) FROM funnel_events WHERE kind = 'store_published')::text AS stores_published`,
  );

  // Sign-up to published-with-products: per store, the later of its first publication and first product, less the owner's sign-up.
  const ready = await one<{ minutes: string | null }>(
    tx,
    sql`
      WITH per_store AS (
        SELECT c.store_ref,
               (SELECT min(at) FROM funnel_events s WHERE s.kind = 'signed_up' AND s.account_id = c.account_id) AS signed_up,
               (SELECT min(at) FROM funnel_events e WHERE e.store_ref = c.store_ref AND e.kind = 'store_published') AS published,
               (SELECT min(at) FROM funnel_events e WHERE e.store_ref = c.store_ref AND e.kind = 'product_added') AS first_product
        FROM funnel_events c WHERE c.kind = 'store_created')
      SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM (greatest(published, first_product) - signed_up)) / 60)::text AS minutes
      FROM per_store WHERE signed_up IS NOT NULL AND published IS NOT NULL AND first_product IS NOT NULL`,
  );

  const firstOrder = await one<{ minutes: string | null }>(
    tx,
    sql`
      WITH per_store AS (
        SELECT store_ref, min(at) FILTER (WHERE kind = 'store_published') AS published, min(at) FILTER (WHERE kind = 'order_placed') AS first_order
        FROM funnel_events WHERE store_ref IS NOT NULL GROUP BY store_ref)
      SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM (first_order - published)) / 60)::text AS minutes
      FROM per_store WHERE published IS NOT NULL AND first_order IS NOT NULL AND first_order >= published`,
  );

  const fortnight = await one<{ eligible: string; received: string }>(
    tx,
    sql`
      WITH published AS (SELECT store_ref, min(at) AS at FROM funnel_events WHERE kind = 'store_published' GROUP BY store_ref)
      SELECT count(*)::text AS eligible,
             count(*) FILTER (WHERE EXISTS (SELECT 1 FROM funnel_events o WHERE o.store_ref = p.store_ref AND o.kind = 'order_placed' AND o.at >= p.at AND o.at <= p.at + interval '14 days'))::text AS received
      FROM published p WHERE p.at <= ${fortnightAgo}`,
  );

  const orders = await one<{ placed: string; expired: string; stores: string; median: string | null }>(
    tx,
    sql`
      SELECT
        (SELECT count(*) FROM funnel_events WHERE kind = 'order_placed')::text AS placed,
        (SELECT count(*) FROM funnel_events WHERE kind = 'order_expired')::text AS expired,
        (SELECT count(DISTINCT store_ref) FROM funnel_events WHERE kind = 'order_placed')::text AS stores,
        (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM (c.at - p.at)) / 60)
           FROM funnel_events c JOIN funnel_events p ON p.kind = 'order_placed' AND p.store_ref = c.store_ref AND p.subject_id = c.subject_id
           WHERE c.kind = 'order_confirmed' AND c.at >= p.at)::text AS median`,
  );

  const rest = await one<Record<string, string>>(
    tx,
    sql`
      SELECT
        (SELECT count(*) FROM funnel_events WHERE kind = 'cart_started')::text AS carts,
        (SELECT count(*) FROM funnel_events WHERE kind = 'build_succeeded')::text AS built,
        (SELECT count(*) FROM funnel_events WHERE kind = 'build_failed')::text AS failed,
        (SELECT coalesce(sum(value), 0) FROM funnel_events WHERE kind = 'ai_cost')::text AS cost,
        (SELECT count(DISTINCT store_ref) FROM funnel_events WHERE kind = 'ai_cost')::text AS cost_stores,
        (SELECT count(*) FROM funnel_events WHERE kind = 'ai_edit')::text AS edits,
        (SELECT count(DISTINCT store_ref) FROM funnel_events WHERE kind = 'ai_edit')::text AS edit_stores,
        (SELECT count(*) FROM funnel_events WHERE kind = 'rollback_used')::text AS rollbacks,
        (SELECT count(DISTINCT store_ref) FROM funnel_events WHERE kind = 'rollback_used')::text AS rollback_stores`,
  );

  const retention = await one<{ eligible: string; retained: string }>(
    tx,
    sql`
      WITH signed AS (SELECT account_id, min(at) AS at FROM funnel_events WHERE kind = 'signed_up' AND account_id IS NOT NULL GROUP BY account_id)
      SELECT count(*)::text AS eligible,
             count(*) FILTER (WHERE EXISTS (SELECT 1 FROM funnel_events a WHERE a.kind = 'merchant_active' AND a.account_id = s.account_id AND a.at >= s.at + interval '28 days'))::text AS retained
      FROM signed s WHERE s.at <= ${monthAgo}`,
  );

  const placed = num(orders.placed);
  const stores = num(orders.stores);
  const carts = num(rest['carts']);
  const built = num(rest['built']);
  const failed = num(rest['failed']);
  const costStores = num(rest['cost_stores']);
  const cost = num(rest['cost']);
  return {
    asOf: now,
    funnel: {
      signedUp: num(funnel['signed_up']),
      storeCreated: num(funnel['store_created']),
      storePublished: num(funnel['store_published']),
      firstProduct: num(funnel['first_product']),
      firstOrder: num(funnel['first_order']),
    },
    storesCreated: num(funnel['stores_created']),
    storesPublished: num(funnel['stores_published']),
    minutesToPublishedWithProducts: maybe(ready.minutes),
    minutesToFirstOrder: maybe(firstOrder.minutes),
    ordersWithin14Days: { eligible: num(fortnight.eligible), received: num(fortnight.received), share: shareOf(num(fortnight.received), num(fortnight.eligible)) },
    confirmation: { medianMinutes: maybe(orders.median), expiredShare: shareOf(num(orders.expired), placed) },
    orders: { total: placed, storesWithOrders: stores, perStore: shareOf(placed, stores) },
    cartToOrder: { carts, orders: placed, share: shareOf(placed, carts) },
    builds: { succeeded: built, failed, successShare: shareOf(built, built + failed) },
    aiCost: { totalMicros: cost, stores: costStores, perStoreMicros: shareOf(cost, costStores) },
    features: {
      aiEdits: num(rest['edits']),
      storesWithAiEdits: num(rest['edit_stores']),
      rollbacks: num(rest['rollbacks']),
      storesWithRollbacks: num(rest['rollback_stores']),
    },
    retention4Weeks: { eligible: num(retention.eligible), retained: num(retention.retained), share: shareOf(num(retention.retained), num(retention.eligible)) },
  };
}
