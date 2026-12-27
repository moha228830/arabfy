// TrafficReader on Postgres (spec 18.11): sums of the hourly numbers, the period and the buckets taken in the store's
// time zone. All reads are inside the store's own transaction, so another store's numbers cannot be reached.
import { sql, type RawBuilder, type Transaction } from 'kysely';
import type { Database, TenantTables } from '../../../kernel/db/index.ts';
import { AppError } from '../../../kernel/errors.ts';
import type { Device } from '../domain/agents.ts';
import { PAGE_TYPES, type PageType } from '../domain/hit.ts';
import { asSource, TOP_ROWS, type Steps, type TrafficReport } from '../domain/report.ts';
import type { ReportQuery, TrafficReader } from '../application/ports.ts';

interface StepRow {
  key: string;
  sessions: string;
  visitors: string;
  viewed: string;
  carted: string;
  checkout: string;
  ordered: string;
  orders: string;
}

const steps = (r: StepRow | undefined): Steps => ({
  sessions: Number(r?.sessions ?? 0),
  visitors: Number(r?.visitors ?? 0),
  viewedProduct: Number(r?.viewed ?? 0),
  addedToCart: Number(r?.carted ?? 0),
  reachedCheckout: Number(r?.checkout ?? 0),
  ordered: Number(r?.ordered ?? 0),
  orders: Number(r?.orders ?? 0),
});

const SUMS = sql`coalesce(sum(sessions), 0)::text AS sessions, coalesce(sum(visitors), 0)::text AS visitors, coalesce(sum(viewed), 0)::text AS viewed,
  coalesce(sum(carted), 0)::text AS carted, coalesce(sum(checkout), 0)::text AS checkout, coalesce(sum(ordered), 0)::text AS ordered, coalesce(sum(orders), 0)::text AS orders`;

/** The hours of the period: from the first day's midnight in the store's zone to the midnight after the last day's. */
function within(column: string, query: ReportQuery, zone: string): RawBuilder<unknown> {
  return sql`${sql.raw(column)} >= (${query.from}::date::timestamp AT TIME ZONE ${zone}::text) AND ${sql.raw(column)} < ((${query.to}::date + 1)::timestamp AT TIME ZONE ${zone}::text)`;
}

async function byKey(tx: Transaction<TenantTables>, storeId: string, dim: string, query: ReportQuery, zone: string, limit: number): Promise<readonly StepRow[]> {
  const r = await sql<StepRow>`
    SELECT key, ${SUMS} FROM traffic_hourly
     WHERE store_id = ${storeId} AND dim = ${dim} AND ${within('hour', query, zone)}
     GROUP BY key ORDER BY sum(sessions) DESC, key LIMIT ${limit}`.execute(tx);
  return r.rows;
}

interface Titled {
  id: string;
  title_ar: string;
  title_en: string;
}

/** The titles of the products, collections and pages named by a list of ids; one that is gone has none. */
async function titlesOf(tx: Transaction<TenantTables>, storeId: string, ids: readonly string[]): Promise<ReadonlyMap<string, Titled>> {
  if (ids.length === 0) return new Map();
  const list = sql`(${sql.join(ids.map((id) => sql`${id}::uuid`))})`;
  const r = await sql<Titled>`
    SELECT id, title_ar, title_en FROM catalog_products WHERE store_id = ${storeId} AND id IN ${list}
    UNION ALL SELECT id, title_ar, title_en FROM catalog_collections WHERE store_id = ${storeId} AND id IN ${list}
    UNION ALL SELECT id, title_ar, title_en FROM content_pages WHERE store_id = ${storeId} AND id IN ${list}`.execute(tx);
  return new Map(r.rows.map((row) => [row.id, row]));
}

const UUID = /^[0-9a-f-]{36}$/u;

export function createPostgresTrafficReader(db: Pick<Database, 'withStore'>): TrafficReader {
  return {
    read: (storeId, zoneOf, queryFor) =>
      db.withStore(storeId, async (tx): Promise<TrafficReport> => {
        const profile = await sql<{ currency: string }>`SELECT currency FROM current_store()`.execute(tx);
        const currency = profile.rows[0]?.currency;
        if (currency === undefined) throw new AppError('not_found', 'store.not_found');
        const zone = zoneOf(currency);
        const query = queryFor(zone);

        const totals = await sql<StepRow>`SELECT '' AS key, ${SUMS} FROM traffic_hourly WHERE store_id = ${storeId} AND dim = 'total' AND ${within('hour', query, zone)}`.execute(tx);
        const series = await sql<{ date: string; sessions: string; visitors: string; orders: string }>`
          SELECT to_char(date_trunc(${query.grain}::text, hour AT TIME ZONE ${zone}::text), 'YYYY-MM-DD') AS date,
                 sum(sessions)::text AS sessions, sum(visitors)::text AS visitors, sum(orders)::text AS orders
            FROM traffic_hourly WHERE store_id = ${storeId} AND dim = 'total' AND ${within('hour', query, zone)}
           GROUP BY 1 ORDER BY 1`.execute(tx);

        const sources = await byKey(tx, storeId, 'source', query, zone, 10);
        const campaigns = await byKey(tx, storeId, 'campaign', query, zone, TOP_ROWS);
        const landing = await byKey(tx, storeId, 'landing', query, zone, TOP_ROWS);
        const devices = await byKey(tx, storeId, 'device', query, zone, 3);
        const products = await sql<{ product_id: string; viewed: string; carted: string }>`
          SELECT product_id, sum(viewed)::text AS viewed, sum(carted)::text AS carted FROM traffic_product_hourly
           WHERE store_id = ${storeId} AND ${within('hour', query, zone)}
           GROUP BY product_id ORDER BY sum(viewed) DESC, product_id LIMIT ${TOP_ROWS}`.execute(tx);

        const landingIds = landing.map((r) => r.key.slice(r.key.indexOf(':') + 1)).filter((id) => UUID.test(id));
        const titles = await titlesOf(tx, storeId, [...new Set([...landingIds, ...products.rows.map((r) => r.product_id)])]);

        return {
          timeZone: zone,
          grain: query.grain,
          from: query.from,
          to: query.to,
          totals: steps(totals.rows[0]),
          series: series.rows.map((r) => ({ date: r.date, sessions: Number(r.sessions), visitors: Number(r.visitors), orders: Number(r.orders) })),
          sources: sources.map((r) => ({ ...steps(r), source: asSource(r.key) })),
          campaigns: campaigns.map((r) => {
            const [campaign = '', utmSource = '', utmMedium = ''] = r.key.split('\t');
            return { ...steps(r), campaign, utmSource, utmMedium };
          }),
          landingPages: landing.map((r) => {
            const colon = r.key.indexOf(':');
            const page: PageType = PAGE_TYPES.find((p) => p === r.key.slice(0, colon)) ?? 'page';
            const id = r.key.slice(colon + 1);
            const title = titles.get(id);
            return { ...steps(r), page, id, titleAr: title?.title_ar ?? '', titleEn: title?.title_en ?? '' };
          }),
          products: products.rows.map((r) => ({ productId: r.product_id, titleAr: titles.get(r.product_id)?.title_ar ?? '', titleEn: titles.get(r.product_id)?.title_en ?? '', viewed: Number(r.viewed), addedToCart: Number(r.carted) })),
          devices: devices.map((r) => ({ ...steps(r), device: (['mobile', 'tablet', 'desktop'] as const).find((d): d is Device => d === r.key) ?? 'desktop' })),
        };
      }),
  };
}
