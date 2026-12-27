// The report queries, on the aggregate tables only (spec 18.10): no report reads an order, a payment or an invoice.
// Names (products, collections, codes, customers) are read at read time; the aggregates hold ids. Every query runs in
// the store's own transaction and names the store as well.
import { sql, type RawBuilder } from 'kysely';
import type { Database, Tx } from '../../../kernel/db/index.ts';
import { AppError } from '../../../kernel/errors.ts';
import type { ReportReader, Row, Scope } from '../application/ports.ts';
import { addDays } from '../domain/reports.ts';

const ERASED = { ar: 'عميل محذوف', en: 'Deleted customer' } as const;
const GONE = { ar: 'محذوف', en: 'Deleted' } as const;

/**
 * The hour buckets of the range: a wide filter on the index (a day either side), then the exact local day. `day` is the day
 * in which the hour starts where the store is.
 */
function inRange(scope: Scope): RawBuilder<unknown> {
  const { from, to } = scope.range;
  return sql`store_id = ${scope.storeId}
    AND bucket >= (${addDays(from, -1)}::date::timestamp AT TIME ZONE ${scope.zone}::text)
    AND bucket < (${addDays(to, 2)}::date::timestamp AT TIME ZONE ${scope.zone}::text)
    AND report_local_day(bucket, ${scope.zone}::text) BETWEEN ${from}::date AND ${to}::date`;
}

const HOUR_COLUMNS = ['orders', 'gross', 'discounts', 'goods_refunded', 'shipping', 'cod_fees', 'tax', 'total', 'refunds', 'refunded', 'returns', 'returned_minor', 'returned_orders', 'new_orders', 'returning_orders'];

async function all(tx: Tx, query: RawBuilder<Row>): Promise<readonly Row[]> {
  return (await query.execute(tx)).rows;
}

function nameQuery(kind: 'product' | 'variant' | 'collection' | 'discount' | 'customer', lang: 'ar' | 'en'): RawBuilder<unknown> {
  const title = sql.raw(lang === 'ar' ? 'title_ar' : 'title_en');
  const other = sql.raw(lang === 'ar' ? 'title_en' : 'title_ar');
  const gone = GONE[lang];
  if (kind === 'product') return sql`coalesce((SELECT coalesce(nullif(p.${title}, ''), p.${other}) FROM catalog_products p WHERE p.store_id = g.store_id AND p.id = g.key), ${gone})`;
  if (kind === 'variant') {
    return sql`coalesce((SELECT concat_ws(' - ', coalesce(nullif(p.${title}, ''), p.${other}), nullif(coalesce(nullif(v.${title}, ''), v.${other}), ''))
                 FROM catalog_variants v JOIN catalog_products p ON p.store_id = v.store_id AND p.id = v.product_id WHERE v.store_id = g.store_id AND v.id = g.key), ${gone})`;
  }
  if (kind === 'collection') return sql`coalesce((SELECT coalesce(nullif(c.${title}, ''), c.${other}) FROM catalog_collections c WHERE c.store_id = g.store_id AND c.id = g.key), ${gone})`;
  if (kind === 'discount') return sql`coalesce((SELECT coalesce(d.code, nullif(d.title, '')) FROM coupons d WHERE d.store_id = g.store_id AND d.id = g.key), ${gone})`;
  return sql`coalesce((SELECT CASE WHEN c.erased_at IS NULL THEN nullif(c.name, '') END FROM customers c WHERE c.store_id = g.store_id AND c.id = g.key), ${ERASED[lang]})`;
}

export function createPostgresReportReader(db: Pick<Database, 'withStore'>): ReportReader {
  return {
    storeFacts: (storeId) =>
      db.withStore(storeId, async (tx) => {
        const r = await sql<{ currency: string; registered: boolean }>`
          SELECT currency, coalesce((SELECT registered FROM store_tax_settings WHERE store_id = ${storeId}), false) AS registered FROM current_store()`.execute(tx);
        const found = r.rows[0];
        if (found === undefined) throw new AppError('not_found', 'store.not_found');
        return { currency: found.currency, taxRegistered: found.registered };
      }),

    days: (scope) =>
      db.withStore(scope.storeId, async (tx) => {
        const sums = sql.join(HOUR_COLUMNS.map((c) => sql`sum(${sql.raw(c)})::text AS ${sql.raw(c)}`));
        return (await all(tx, sql<Row>`SELECT report_local_day(bucket, ${scope.zone}::text)::text AS day, ${sums} FROM report_hours WHERE ${inRange(scope)} GROUP BY 1 ORDER BY 1`)).map((row) => ({ ...row, day: row['day'] ?? '' }));
      }),

    payments: (scope) =>
      db.withStore(scope.storeId, (tx) =>
        all(tx, sql<Row>`SELECT method, sum(collected)::text AS collected, sum(captures)::text AS captures, sum(refunded)::text AS refunded, sum(refunds)::text AS refunds
          FROM report_method_hours WHERE ${inRange(scope)} GROUP BY method HAVING sum(captures) <> 0 OR sum(refunds) <> 0 ORDER BY method`)),

    carriers: (scope) =>
      db.withStore(scope.storeId, (tx) =>
        all(tx, sql<Row>`SELECT carrier, sum(parcels)::text AS parcels, sum(cod_collected)::text AS cod_collected, sum(settled)::text AS settled
          FROM report_carrier_hours WHERE ${inRange(scope)} GROUP BY carrier HAVING sum(parcels) <> 0 OR sum(cod_collected) <> 0 OR sum(settled) <> 0 ORDER BY carrier`)),

    items: (scope, kind, limit) =>
      db.withStore(scope.storeId, async (tx) => {
        // A year of a big store groups hundreds of thousands of day rows: without this it spills to disk.
        await sql`SET LOCAL work_mem = '64MB'`.execute(tx);
        const order = kind === 'discount' ? sql`g.discounts` : sql`g.gross - g.discounts - g.refunded`;
        if (kind === 'customer') {
          // one row per customer, ranked since the beginning: read off report_items_top_customers_idx
          return all(tx, sql<Row>`
            SELECT g.key::text AS id, ${nameQuery(kind, scope.lang)} AS name, g.units::text AS units, g.orders::text AS orders, g.gross::text AS gross,
                   g.discounts::text AS discounts, g.refunded::text AS refunded
              FROM report_items g WHERE g.store_id = ${scope.storeId} AND g.kind = 'customer' AND (g.orders <> 0 OR g.refunded <> 0)
             ORDER BY (g.gross - g.discounts - g.refunded) DESC, g.key LIMIT ${limit}`);
        }
        return all(tx, sql<Row>`
          WITH g AS (
            SELECT store_id, key, sum(units) AS units, sum(orders) AS orders, sum(gross) AS gross, sum(discounts) AS discounts, sum(refunded) AS refunded
              FROM report_items WHERE store_id = ${scope.storeId} AND kind = ${kind} AND day BETWEEN ${scope.range.from}::date AND ${scope.range.to}::date
             GROUP BY store_id, key HAVING sum(units) <> 0 OR sum(orders) <> 0 OR sum(refunded) <> 0 OR sum(discounts) <> 0
          ), top AS (SELECT * FROM g ORDER BY ${order} DESC, key LIMIT ${limit})
          SELECT g.key::text AS id, ${nameQuery(kind, scope.lang)} AS name, g.units::text AS units, g.orders::text AS orders, g.gross::text AS gross,
                 g.discounts::text AS discounts, g.refunded::text AS refunded
            FROM top g ORDER BY ${order} DESC, g.key`);
      }),

    tax: (scope) =>
      db.withStore(scope.storeId, (tx) =>
        all(tx, sql<Row>`SELECT to_char(report_local_day(bucket, ${scope.zone}::text), 'YYYY-MM') AS period, rate,
            sum(taxable)::text AS taxable, sum(vat)::text AS vat, sum(credit_taxable)::text AS credit_taxable, sum(credit_vat)::text AS credit_vat
          FROM report_tax_hours WHERE ${inRange(scope)} GROUP BY 1, 2 HAVING sum(taxable) <> 0 OR sum(vat) <> 0 OR sum(credit_taxable) <> 0 OR sum(credit_vat) <> 0 ORDER BY 1, 2`)),
  };
}
