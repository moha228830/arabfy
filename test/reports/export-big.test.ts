// RPT-15 (spec 18.10): a store with 200,000 orders exports them a page at a time; no transaction of the program stays open for the
// whole run.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createReportKit, type ReportKit, type TaxShop } from './kit.ts';

const ORDERS = 200_000;
let kit: ReportKit;
let shop: TaxShop;
beforeAll(async () => {
  kit = await createReportKit();
  shop = await kit.newShop();
  const client = await kit.admin.connect();
  try {
    await client.query('BEGIN');
    // seeded rows, not placed orders: the guards of placement are not what is under test
    await client.query("SET LOCAL session_replication_role = 'replica'");
    await client.query(
      `INSERT INTO orders (store_id, id, number, channel, status, fulfilment_status, payment_status, payment_method, currency, subtotal_minor, discount_minor,
         delivery_minor, cod_fee_minor, total_minor, phone, contact_name, language, placed_ip, tracking_token, confirm_deadline, created_at, updated_at)
       SELECT $1, gen_random_uuid(), n, 'online_store', 'pending_confirmation', 'unfulfilled', 'pending', 'cod', 'SAR', 1000, 0, 0, 0, 1000,
              '+9665' || lpad((n % 40000)::text, 8, '0'), 'seed ' || n, 'ar', '203.0.113.1', 'seed-' || n, now(), now(), now()
         FROM generate_series(1, $2::int) AS n`,
      [shop.merchant.storeId, ORDERS],
    );
    await client.query('COMMIT');
  } finally {
    client.release();
  }
}, 180_000);
afterAll(async () => {
  await kit.close();
});

describe('a big store', () => {
  it('exports every order without one long transaction', async () => {
    await kit.exports.request(shop.merchant.actor, 'list-orders', { lang: 'en' });
    let oldest = 0;
    const state = { running: true };
    const started = Date.now();
    const watch = (async () => {
      while (state.running) {
        const seen = await kit.row<{ age: string | null }>(
          `SELECT max(extract(epoch FROM clock_timestamp() - xact_start))::text AS age FROM pg_stat_activity
            WHERE datname = current_database() AND pid <> pg_backend_pid() AND usename = 'arabfy_app'`,
        );
        oldest = Math.max(oldest, Number(seen?.age ?? '0'));
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    })();
    expect(await kit.exports.runDue()).toBe(1);
    state.running = false;
    await watch;
    const took = (Date.now() - started) / 1000;
    const done = await kit.exports.latest(shop.merchant.actor, 'list-orders');
    expect(done?.status).toBe('ready');
    const url = new URL(done?.downloadPath ?? '', 'http://x');
    const file = await kit.exports.download(shop.merchant.storeId, done?.id ?? '', url.searchParams.get('expires') ?? '', url.searchParams.get('signature') ?? '');
    expect(Buffer.from(file.bytes).toString('utf8').trim().split('\r\n')).toHaveLength(ORDERS + 1);
    console.log(`exported ${ORDERS} orders in ${took.toFixed(1)} s; the oldest transaction seen was ${oldest.toFixed(2)} s`);
    expect(oldest).toBeLessThan(Math.max(2, took / 4));
  }, 180_000);
});
