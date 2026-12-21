// The numbers of the metrics screen and the owner lookup of the plan change, on the platform role (read only).
// Everything is a count or a sum over a platform table: stores, store_sales_daily (migration 0035, kept by a
// trigger on orders because the platform role may not read orders), order_allowance_cycles and platform_alerts.
// Nothing here reads a shopper, a phone or an email. One transaction, so the figures agree with each other.
import { sql } from 'kysely';
import type { Database } from '../../../kernel/db/index.ts';
import type { AdminReader } from '../application/ports.ts';

const DAYS = 30;
const NEAR_PERCENT = 80;
const LIST_LIMIT = 50;

export function createPostgresPlatformMetrics(db: Pick<Database, 'withPlatform'>): Pick<AdminReader, 'metrics' | 'ownerAccountOf'> {
  return {
    ownerAccountOf: (storeId) =>
      db.withPlatform(async (tx) => (await sql<{ owner: string | null }>`SELECT owner_account_id::text AS owner FROM stores WHERE id = ${storeId}`.execute(tx)).rows[0]?.owner ?? undefined),

    metrics: (now) =>
      db.withPlatform(async (tx) => {
        const stores = await sql<{ active: string; pending: string; suspended: string; new7: string; new30: string }>`
          SELECT count(*) FILTER (WHERE status = 'active')::text AS active,
                 count(*) FILTER (WHERE status = 'pending_review')::text AS pending,
                 count(*) FILTER (WHERE status = 'suspended')::text AS suspended,
                 count(*) FILTER (WHERE status <> 'deleted' AND created_at > ${now}::timestamptz - interval '7 days')::text AS new7,
                 count(*) FILTER (WHERE status <> 'deleted' AND created_at > ${now}::timestamptz - interval '30 days')::text AS new30
            FROM stores`.execute(tx);
        const daily = await sql<{ day: string; currency: string; orders: string; total: string }>`
          SELECT to_char(day, 'YYYY-MM-DD') AS day, currency, sum(orders)::text AS orders, sum(total_minor)::text AS total
            FROM store_sales_daily
           WHERE day > (${now}::timestamptz AT TIME ZONE 'UTC')::date - ${DAYS}::int AND day <= (${now}::timestamptz AT TIME ZONE 'UTC')::date
           GROUP BY day, currency ORDER BY day DESC, currency`.execute(tx);
        // The cycle each store is in now: the one its owner's anchor day puts `now` in (the function of migration 0025).
        const near = await sql<{ store_id: string; name: string; used: number; allowance: number }>`
          SELECT s.id AS store_id, s.name, c.orders_count AS used, c.allowance
            FROM stores s
            JOIN accounts a ON a.id = s.owner_account_id
            LEFT JOIN account_plans ap ON ap.account_id = s.owner_account_id
            JOIN order_allowance_cycles c ON c.store_id = s.id AND c.cycle_start = plan_cycle_start(coalesce(ap.started_at, a.created_at), ${now}::timestamptz)
           WHERE s.status <> 'deleted' AND c.allowance IS NOT NULL AND c.orders_count * 100 >= ${NEAR_PERCENT} * c.allowance
           ORDER BY c.orders_count::numeric / c.allowance DESC, s.name, s.id LIMIT ${LIST_LIMIT}`.execute(tx);
        const alert = await sql<{ value_permille: number | null; sample: number; firing: boolean }>`SELECT value_permille, sample, firing FROM platform_alerts WHERE key = 'build_success'`.execute(tx);
        const s = stores.rows[0];
        const a = alert.rows[0];
        return {
          stores: { active: Number(s?.active ?? 0), pendingReview: Number(s?.pending ?? 0), suspended: Number(s?.suspended ?? 0), newLast7: Number(s?.new7 ?? 0), newLast30: Number(s?.new30 ?? 0) },
          daily: daily.rows.map((r) => ({ day: r.day, currency: r.currency, orders: Number(r.orders), totalMinor: r.total })),
          nearAllowance: near.rows.map((r) => ({ storeId: r.store_id, storeName: r.name, used: r.used, allowance: r.allowance, percent: Math.floor((r.used * 100) / r.allowance) })),
          buildSuccess: { ratePermille: a?.value_permille ?? undefined, sample: a?.sample ?? 0, firing: a?.firing ?? false },
        };
      }),
  };
}
