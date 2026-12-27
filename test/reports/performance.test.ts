// RPT-12 (spec 18.10): a year report of a store with 1,000,000 orders answers in under 300 ms. The aggregate tables are seeded
// directly (they are all a report reads): every hour of the year, 500 products and 1,000 variants sold every day, and 500,000 days
// on which a customer ordered.
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createReportKit, type ReportKit, type TaxShop } from './kit.ts';

let kit: ReportKit;
let shop: TaxShop;
beforeAll(async () => {
  kit = await createReportKit();
  shop = await kit.newShop();
  const store = shop.merchant.storeId;
  // 1,000,000 orders over the 8,760 hours of 2030
  await kit.admin.query(
    `INSERT INTO report_hours (store_id, bucket, orders, gross, discounts, total, goods_refunded, refunded, refunds)
     SELECT $1, h, 114, 1140000, 1000, 1139000, 10, 10, 1 FROM generate_series('2029-12-01T00:00Z'::timestamptz, '2030-12-31T23:00Z', interval '1 hour') AS h`,
    [store],
  );
  for (const [kind, keys] of [['product', 500], ['variant', 1000]] as const) {
    await kit.admin.query(
      `WITH k AS (SELECT gen_random_uuid() AS key, gen_random_uuid() AS sub FROM generate_series(1, $2::int))
       INSERT INTO report_items (store_id, kind, day, key, sub, units, orders, gross, discounts, refunded)
       SELECT $1, $3, d::date, k.key, CASE WHEN $3 = 'variant' THEN k.sub ELSE '00000000-0000-0000-0000-000000000000' END, 3, 3, 30000, 100, 0
         FROM k CROSS JOIN generate_series('2030-01-01'::date, '2030-12-31'::date, interval '1 day') AS d`,
      [store, keys, kind],
    );
  }
  await kit.admin.query(
    `INSERT INTO report_items (store_id, kind, day, key, units, orders, gross)
     SELECT $1, 'customer', '2030-01-01'::date + (n % 365), md5('c' || (n % 200000))::uuid, 0, 2, 20000 FROM generate_series(1, 500000) AS n
     ON CONFLICT (store_id, kind, day, key, sub) DO NOTHING`,
    [store],
  );
  await kit.admin.query('ANALYZE report_hours; ANALYZE report_items');
}, 180_000);
afterAll(async () => {
  await kit.close();
});

describe('a year of a big store', () => {
  it.each(['sales', 'refunds', 'customers', 'products', 'variants', 'collections', 'payments', 'discounts', 'carriers', 'top-customers'])(
    '%s answers within 300 ms',
    async (kind) => {
      const read = () => kit.reports.read(shop.merchant.actor, kind, { from: '2030-01-01', to: '2030-12-31', by: 'month' });
      await read();
      const started = performance.now();
      const view = await read();
      const took = performance.now() - started;
      console.log(`${kind}: ${took.toFixed(0)} ms, ${view.rows.length} rows`);
      expect(took).toBeLessThan(300);
    },
    30_000,
  );

  it('reads the hour buckets of the year through their index', async () => {
    const plan = await kit.http.h.td.db.withStore(shop.merchant.storeId, (tx) =>
      sql<{ 'QUERY PLAN': string }>`
        EXPLAIN (ANALYZE, BUFFERS) SELECT report_local_day(bucket, 'Asia/Riyadh')::text AS day, sum(orders), sum(gross) FROM report_hours
         WHERE store_id = ${shop.merchant.storeId} AND bucket >= '2029-12-31T00:00Z' AND bucket < '2031-01-02T00:00Z'
           AND report_local_day(bucket, 'Asia/Riyadh') BETWEEN '2030-01-01' AND '2030-12-31' GROUP BY 1`.execute(tx),
    );
    const text = plan.rows.map((r) => r['QUERY PLAN']).join('\n');
    console.log(text);
    expect(text).toMatch(/report_hours_pkey|Bitmap|Index/u);
  });
});
