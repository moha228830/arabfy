// OverviewRepository on Postgres: six small reads inside the store's own transaction (withStore), so row level
// security holds every one of them to this store, and each names the store as well. They run on the indexes of
// the store: the pending orders (orders_pending_idx), the moves of a payment to collected
// (order_status_history_collected_idx) and the stock levels of the store.
import { sql, type RawBuilder } from 'kysely';
import type { Database } from '../../../kernel/db/index.ts';
import { isCurrencyCode } from '../../../kernel/money/currencies.ts';
import { AppError } from '../../../kernel/errors.ts';
import type { LowStockItem } from '../domain/overview.ts';
import type { OverviewRepository } from '../application/ports.ts';

interface LowRow {
  variant_id: string;
  product_id: string;
  title_ar: string;
  title_en: string;
  variant_ar: string;
  variant_en: string;
  available: number;
  threshold: number;
  total: string;
}

/** The store's day: midnight to midnight where the store is, written back as an instant. The week is that day and the six before. */
function boundsOf(now: Date, timeZone: string, weekDays: number): RawBuilder<unknown> {
  return sql`SELECT (date_trunc('day', ${now}::timestamptz AT TIME ZONE ${timeZone}::text) AT TIME ZONE ${timeZone}::text) AS day_start,
                    ((date_trunc('day', ${now}::timestamptz AT TIME ZONE ${timeZone}::text) - make_interval(days => ${weekDays - 1}::integer)) AT TIME ZONE ${timeZone}::text) AS week_start`;
}

export function createPostgresOverview(db: Pick<Database, 'withStore'>): OverviewRepository {
  return {
    read: (storeId, zoneOf, query) =>
      db.withStore(storeId, async (tx) => {
        const profile = await sql<{ currency: string }>`SELECT currency FROM current_store()`.execute(tx);
        const currency = profile.rows[0]?.currency;
        if (currency === undefined || !isCurrencyCode(currency)) throw new AppError('not_found', 'store.not_found');
        const timeZone = zoneOf(currency);

        const waiting = await sql<{ count: string; late: string }>`
          SELECT count(*)::text AS count, (count(*) FILTER (WHERE created_at <= ${query.lateBefore}::timestamptz))::text AS late
            FROM orders WHERE store_id = ${storeId} AND status = 'pending_confirmation'`.execute(tx);

        // Orders made in the store's day and week, apart from the money below: an order that ended without a sale is not one.
        const made = await sql<{ today_minor: string; today_orders: string; week_minor: string; week_orders: string }>`
          WITH bounds AS (${boundsOf(query.now, timeZone, query.weekDays)})
          SELECT (coalesce(sum(o.total_minor) FILTER (WHERE o.created_at >= bounds.day_start), 0))::text AS today_minor,
                 (count(o.id) FILTER (WHERE o.created_at >= bounds.day_start))::text AS today_orders,
                 (coalesce(sum(o.total_minor), 0))::text AS week_minor,
                 count(o.id)::text AS week_orders
            FROM bounds
            LEFT JOIN orders o ON o.store_id = ${storeId} AND o.created_at >= bounds.week_start AND o.status <> ALL (${query.notASale}::text[])`.execute(tx);

        // The cash collected: the move of each order's payment to collected.
        const takings = await sql<{ today_minor: string; today_orders: string; week_minor: string; week_orders: string }>`
          WITH bounds AS (${boundsOf(query.now, timeZone, query.weekDays)}), moved AS (
            -- The latest move to collected of each order, and only an order whose cash is still collected (not voided, not refunded).
            SELECT o.total_minor, c.at
              FROM (SELECT order_id, max(at) AS at FROM order_status_history, bounds
                     WHERE store_id = ${storeId} AND machine = 'payment' AND to_status = 'collected' AND at >= bounds.week_start
                     GROUP BY order_id) c
              JOIN orders o ON o.store_id = ${storeId} AND o.id = c.order_id AND o.payment_status = 'collected'
          )
          SELECT (coalesce(sum(total_minor) FILTER (WHERE at >= bounds.day_start), 0))::text AS today_minor,
                 (count(*) FILTER (WHERE at >= bounds.day_start))::text AS today_orders,
                 (coalesce(sum(total_minor), 0))::text AS week_minor,
                 count(*)::text AS week_orders
            FROM moved, bounds`.execute(tx);

        const low = await sql<LowRow>`
          WITH per AS (
            SELECT variant_id, sum(available)::integer AS available, max(low_threshold) AS configured
              FROM inventory_levels WHERE store_id = ${storeId} GROUP BY variant_id
          ), judged AS (
            SELECT variant_id, available, CASE WHEN configured > 0 THEN configured ELSE ${query.lowStockDefault}::integer END AS threshold FROM per
          )
          SELECT j.variant_id, v.product_id, p.title_ar, p.title_en, v.title_ar AS variant_ar, v.title_en AS variant_en,
                 j.available, j.threshold, (count(*) OVER ())::text AS total
            FROM judged j
            JOIN catalog_variants v ON v.store_id = ${storeId} AND v.id = j.variant_id
            JOIN catalog_products p ON p.store_id = ${storeId} AND p.id = v.product_id AND p.status = 'active'
           WHERE j.available <= j.threshold
           ORDER BY j.available, p.title_ar, v.id
           LIMIT ${query.lowStockListed}`.execute(tx);

        const facts = await sql<{ product: boolean; zone: boolean; payment: boolean; published: boolean }>`
          SELECT EXISTS (SELECT 1 FROM catalog_products WHERE store_id = ${storeId}) AS product,
                 EXISTS (SELECT 1 FROM delivery_zones WHERE store_id = ${storeId} AND active) AS zone,
                 (EXISTS (SELECT 1 FROM order_settings WHERE store_id = ${storeId} AND (btrim(manual_payment_instructions) <> '' OR btrim(manual_payment_instructions_en) <> ''))
                  OR EXISTS (SELECT 1 FROM checkout_settings WHERE store_id = ${storeId})) AS payment,
                 (SELECT status = 'active' FROM current_store()) AS published`.execute(tx);

        const wait = waiting.rows[0];
        const took = takings.rows[0];
        const ordered = made.rows[0];
        const setup = facts.rows[0];
        const items = low.rows.map(
          (r): LowStockItem => ({ variantId: r.variant_id, productId: r.product_id, productTitleAr: r.title_ar, productTitleEn: r.title_en, variantTitleAr: r.variant_ar, variantTitleEn: r.variant_en, available: r.available, threshold: r.threshold }),
        );
        return {
          currency,
          timeZone,
          awaiting: { count: Number(wait?.count ?? 0), late: Number(wait?.late ?? 0) },
          orders: {
            today: { minor: ordered?.today_minor ?? '0', orders: Number(ordered?.today_orders ?? 0) },
            week: { minor: ordered?.week_minor ?? '0', orders: Number(ordered?.week_orders ?? 0) },
          },
          today: { minor: took?.today_minor ?? '0', orders: Number(took?.today_orders ?? 0) },
          week: { minor: took?.week_minor ?? '0', orders: Number(took?.week_orders ?? 0) },
          setup: { product: setup?.product ?? false, zone: setup?.zone ?? false, payment: setup?.payment ?? false, published: setup?.published ?? false },
          lowStock: { count: Number(low.rows[0]?.total ?? 0), items },
        };
      }),
  };
}
