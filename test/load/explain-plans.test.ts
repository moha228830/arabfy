// SCL-17 (spec 18.1): the hot paths of the program (the storefront page's facts and its render data, the cart read and
// update, placing an order, the panel's order list) have no sequential scan of the stores, orders or products tables.
//
// The program runs for real on a seeded database (three stores of 500 products, and a few hundred orders of the one the
// merchant owns), each path is driven the way a browser drives it, and the SQL each sends is caught as sent. Postgres is
// then asked for the plan of every statement as the role that sent it, with the store set (EXPLAIN, FORMAT JSON). Planning
// runs with sequential scans switched off: a Seq Scan that still shows is a table no index can serve, however few rows
// it holds today; so the test does not pass by luck of the row counts or fail by the planner's mood.
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.ts';
import { startApplication, type Application, type PlatformServices } from '../../src/main.ts';
import { openPostgresStorefrontWith } from '../../src/modules/themes/infra/data/postgres-storefront.ts';
import { send } from '../../tools/perf/flows.ts';
import { PERF_HOST_HEADER } from '../../tools/perf/mix.ts';
import { seedPerfStore } from '../../tools/perf/seed-store.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';
import { planOf, recordQueries, seqScans, type Captured, type PlanRecorder } from './plan-recorder.ts';

/** The tables the spec names, as Postgres names them (the published views read `catalog_products`). */
const GUARDED = new Set(['stores', 'orders', 'catalog_products']);
const ORDERS = 300;
const CHECKOUT_HOST = 'checkout.stores.localhost';
const PLATFORM_HOST = 'arabfy.localhost';
const FORM = { 'content-type': 'application/x-www-form-urlencoded' };
const SAVED_DATABASE = process.env['PGDATABASE'];

let td: TestDatabase;
let app: Application;
let recorder: PlanRecorder;
let storeId = '';
let zoneId = '';
let token = '';
let variants: string[] = [];
const agent = new http.Agent({ keepAlive: true });

const form = (fields: Record<string, string>): string => new URLSearchParams(fields).toString();
const cookieOf = (setCookie: string | string[] | undefined): string => (Array.isArray(setCookie) ? setCookie[0] : setCookie)?.split(';')[0] ?? '';
const shopper = (n: number): { ip: string; phone: string } => ({ ip: `10.1.${String(Math.floor(n / 256) % 256)}.${String(n % 256)}`, phone: `+97455${String(100_000 + n)}` });

async function placeOrder(storefrontPort: number, n: number): Promise<boolean> {
  const who = shopper(n);
  const store = { host: '127.0.0.1', port: storefrontPort };
  const added = await send(agent, { ...store, hostHeader: PERF_HOST_HEADER, method: 'POST', path: '/cart/add', headers: { ...FORM, accept: 'application/json', 'x-forwarded-for': who.ip }, body: form({ id: variants[n % variants.length] ?? '', quantity: '1' }) }, 20_000);
  const cookie = cookieOf(added.reply.headers['set-cookie']);
  const started = await send(agent, { ...store, hostHeader: PERF_HOST_HEADER, method: 'POST', path: '/checkout', headers: { ...FORM, cookie, 'x-forwarded-for': who.ip }, body: '' }, 20_000);
  const session = /\/c\/([A-Za-z0-9_-]+)/u.exec(started.reply.headers.location ?? '')?.[1];
  if (session === undefined) return false;
  const page = await send(agent, { ...store, hostHeader: CHECKOUT_HOST, method: 'GET', path: `/c/${session}?zone=${zoneId}&method=cod`, headers: { 'x-forwarded-for': who.ip } }, 20_000);
  const seen = /name="seen_total" value="([0-9]+)"/u.exec(page.reply.body)?.[1];
  if (seen === undefined) return false;
  const body = form({ name: 'سعد', phone: who.phone, email: '', city: 'الرياض', line1: 'شارع الملك فهد، مبنى 4', line2: '', notes: '', zone_id: zoneId, payment_method: 'cod', coupon: '', seen_total: seen });
  const placed = await send(agent, { ...store, hostHeader: CHECKOUT_HOST, method: 'POST', path: `/c/${session}`, headers: { ...FORM, 'x-forwarded-for': who.ip, 'idempotency-key': randomUUID() }, body }, 20_000);
  return placed.reply.status === 303;
}

beforeAll(async () => {
  td = await createTestDatabase();
  process.env['PGDATABASE'] = td.name;
  const seeded = await seedPerfStore(td.admin, 'perf-shop');
  await seedPerfStore(td.admin, 'second-shop');
  await seedPerfStore(td.admin, 'third-shop');
  storeId = seeded.storeId;
  let services: PlatformServices | undefined;
  app = await startApplication(loadConfig({ APP_PORT: '0', STOREFRONT_PORT: '0', PUBLIC_SCHEME: 'http', TRUST_PROXY: '127.0.0.1', SAMPLE_MEDIA: '1' }), {
    extraPlugins: (s) => {
      services = s;
      return [];
    },
  });
  if (services === undefined) throw new Error('the platform services were not handed over');
  await td.admin.query("UPDATE identity_settings SET value = 'open' WHERE key = 'signup_mode'");
  const registered = await services.identity.register({ email: `plans-${randomUUID().slice(0, 8)}@example.com`, password: 'correct horse battery', ip: '10.9.9.9' });
  token = registered.sessionToken;
  await td.admin.query('UPDATE accounts SET email_confirmed_at = now() WHERE id = $1', [registered.accountId]);
  await td.admin.query("INSERT INTO store_members (store_id, account_id, role, created_at) VALUES ($1, $2, 'owner', now())", [storeId, registered.accountId]);
  zoneId = randomUUID();
  await td.admin.query('INSERT INTO delivery_zones (store_id, id, name_en, fee_amount, active) VALUES ($1, $2, $3, $4, true)', [storeId, zoneId, 'Plans', '1000']);
  await td.admin.query("UPDATE stores SET currency = 'QAR' WHERE id = $1", [storeId]);
  const locationId = randomUUID();
  await td.admin.query("INSERT INTO locations (store_id, id, name, is_default, created_at) VALUES ($1, $2, 'Main', true, now())", [storeId, locationId]);
  await td.admin.query('INSERT INTO inventory_levels (store_id, variant_id, location_id, available) SELECT store_id, id, $2, 100000 FROM catalog_variants WHERE store_id = $1', [storeId, locationId]);
  variants = (await td.admin.query<{ id: string }>('SELECT id FROM catalog_variants WHERE store_id = $1 AND position = 1 ORDER BY sku', [storeId])).rows.map((r) => r.id);
  const port = app.listeners.addresses().find((b) => b.name === 'storefront')?.port ?? 0;
  const lanes = 6;
  await Promise.all(Array.from({ length: lanes }, async (_unused, lane) => {
    for (let n = lane; n < ORDERS; n += lanes) await placeOrder(port, n);
  }));
  await td.admin.query('VACUUM (ANALYZE)');
}, 300_000);

afterAll(async () => {
  recorder?.stop();
  agent.destroy();
  await app?.stop();
  if (SAVED_DATABASE === undefined) delete process.env['PGDATABASE'];
  else process.env['PGDATABASE'] = SAVED_DATABASE;
  await td.drop();
});

/** Drives each hot path with the recorder on and returns what it sent. */
async function drive(): Promise<readonly Captured[]> {
  const storefrontPort = app.listeners.addresses().find((b) => b.name === 'storefront')?.port ?? 0;
  const appPort = app.listeners.addresses().find((b) => b.name === 'app')?.port ?? 0;
  const store = { host: '127.0.0.1', port: storefrontPort, hostHeader: PERF_HOST_HEADER };
  recorder = recordQueries();

  recorder.label('storefront page facts');
  for (const path of ['/', '/collections/perfumes?page=3', '/products/product-17', '/products/product-231']) await send(agent, { ...store, method: 'GET', path }, 20_000);

  recorder.label('storefront render data');
  for (const kind of ['index', 'collection', 'product'] as const) {
    const opened = await openPostgresStorefrontWith({ database: td.name }, storeId, 'ar', {});
    try {
      await opened.data.shop();
      if (kind === 'index') await opened.data.allProducts({ page: 1, pageSize: 24 });
      if (kind === 'collection') {
        await opened.data.collection('perfumes');
        await opened.data.collectionProducts('perfumes', { page: 2, pageSize: 24 });
        await opened.data.collections({ page: 1, pageSize: 24 });
      }
      if (kind === 'product') {
        await opened.data.product('product-17');
        await opened.data.search('perfume', { page: 1, pageSize: 24 });
      }
    } finally {
      await opened.close();
    }
  }

  recorder.label('cart read and update');
  const added = await send(agent, { ...store, method: 'POST', path: '/cart/add', headers: { ...FORM, accept: 'application/json', 'x-forwarded-for': '10.7.7.7' }, body: form({ id: variants[1] ?? '', quantity: '1' }) }, 20_000);
  const cookie = cookieOf(added.reply.headers['set-cookie']);
  await send(agent, { ...store, method: 'GET', path: '/cart', headers: { cookie, accept: 'application/json' } }, 20_000);
  await send(agent, { ...store, method: 'POST', path: '/cart/change', headers: { ...FORM, cookie, accept: 'application/json' }, body: form({ id: variants[1] ?? '', quantity: '3' }) }, 20_000);
  await send(agent, { ...store, method: 'POST', path: '/cart/update', headers: { ...FORM, cookie, accept: 'application/json' }, body: form({ 'updates[]': '2' }) }, 20_000);

  recorder.label('order create');
  expect(await placeOrder(storefrontPort, ORDERS + 1)).toBe(true);

  recorder.label('panel order list');
  const panel = { host: '127.0.0.1', port: appPort, hostHeader: PLATFORM_HOST, method: 'GET' as const, headers: { authorization: `Bearer ${token}` } };
  const first = await send(agent, { ...panel, path: `/v1/stores/${storeId}/sales/orders?limit=50` }, 20_000);
  expect(first.reply.status).toBe(200);
  const next = /"next":"([^"]+)"/u.exec(first.reply.body)?.[1];
  expect(next).toBeDefined();
  const orders = `/v1/stores/${storeId}/sales/orders?limit=50`;
  await send(agent, { ...panel, path: `${orders}&after=${next ?? ''}` }, 20_000);
  await send(agent, { ...panel, path: `${orders}&status=pending_confirmation` }, 20_000);
  await send(agent, { ...panel, path: `${orders}&name=${encodeURIComponent('سعد')}` }, 20_000);
  await send(agent, { ...panel, path: `${orders}&createdFrom=2020-01-01T00:00:00.000Z&createdBefore=2099-01-01T00:00:00.000Z` }, 20_000);
  recorder.stop();
  return recorder.captured();
}

describe('SCL-17: the plans of the hot paths', () => {
  let statements: readonly Captured[] = [];
  beforeAll(async () => {
    statements = await drive();
  }, 120_000);

  it('caught the statements of every hot path, so the check below is not about nothing', () => {
    for (const label of ['storefront page facts', 'storefront render data', 'cart read and update', 'order create', 'panel order list']) {
      expect(statements.filter((s) => s.label === label).length, label).toBeGreaterThan(0);
    }
  });

  it('reads the store by its subdomain index inside resolve_store, which EXPLAIN of its call does not show', async () => {
    const body = (await td.admin.query<{ prosrc: string }>("SELECT prosrc FROM pg_proc WHERE proname = 'resolve_store'")).rows[0]?.prosrc ?? '';
    const client = await td.admin.connect();
    try {
      await client.query('SET enable_seqscan = off');
      const explained = await client.query<{ 'QUERY PLAN': { Plan: Parameters<typeof seqScans>[0] }[] }>(`EXPLAIN (FORMAT JSON) ${body.replaceAll(/\bhost\b/gu, "'perf-shop.stores.localhost'::text")}`);
      expect(seqScans(explained.rows[0]?.['QUERY PLAN'][0]?.Plan ?? {})).toEqual([]);
      expect(JSON.stringify(explained.rows[0])).toMatch(/"Node Type":"Index (?:Only )?Scan"/u);
    } finally {
      client.release();
    }
  });

  it('would notice a table no index can serve', async () => {
    // With no store to narrow it (the platform role reads across stores) and nothing to index, only a sequential scan is left.
    const unindexed: Captured = { label: 'self-check', role: 'arabfy_platform', storeId: undefined, text: 'SELECT id FROM stores WHERE length(subdomain) = $1::int', values: [9] };
    expect(seqScans(await planOf(unindexed, td.name))).toContain('stores');
  });

  it('reads stores, orders and products by index in every one', async () => {
    const found: string[] = [];
    for (const statement of statements) {
      const scanned = seqScans(await planOf(statement, td.name)).filter((table) => GUARDED.has(table));
      for (const table of scanned) found.push(`${statement.label}: Seq Scan on ${table}: ${statement.text.replaceAll(/\s+/gu, ' ').slice(0, 160)}`);
    }
    expect(found).toEqual([]);
  }, 120_000);
});
