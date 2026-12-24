// SCL-13 (spec 18.1): the whole program works behind PgBouncer in transaction mode (pool_mode = transaction, one server
// connection per role, so the stores of the test really do share one). The migrator and the render sessions connect to
// the database directly (PGHOST_DIRECT), and what a transaction sets about one store is gone when it ends.
import { lookup } from 'node:dns/promises';
import { randomUUID } from 'node:crypto';
import { request } from 'node:http';
import { sql } from 'kysely';
import pg from 'pg';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.ts';
import { OWNER_SCOPES, type Actor } from '../../src/kernel/actor.ts';
import { systemClock } from '../../src/kernel/clock.ts';
import { connectionConfig } from '../../src/kernel/db/config.ts';
import { createDatabase, type Database } from '../../src/kernel/db/index.ts';
import { startApplication, type Application, type PlatformServices } from '../../src/main.ts';
import { createCatalogService } from '../../src/modules/catalog/index.ts';
import { createPostgresCatalog } from '../../src/modules/catalog/infra/postgres-catalog.ts';
import { createPostgresMedia } from '../../src/modules/media/infra/postgres-media.ts';
import { mediaImagesOf, MEDIA_URLS } from '../catalog/kit.ts';
import { makeVariantVia } from '../checkout/kit.ts';
import { freshIp, freshPhone } from '../orders/kit.ts';
import { seedVersion } from '../themes/db-seed.ts';
import { baseThemeFiles } from '../themes/storefront-kit.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';

const BOUNCER = 'pgbouncer';
const DIRECT = process.env['PGHOST'] ?? 'db';
const SAVED = { PGHOST: process.env['PGHOST'], PGDATABASE: process.env['PGDATABASE'], PGHOST_DIRECT: process.env['PGHOST_DIRECT'] };

let td: TestDatabase;
let direct: pg.Pool;
let app: Application;
let services: PlatformServices;
let behind: Database;
let storeA: string;
let storeB: string;
let subdomain: string;
let placed: { orderId: string };
let bouncerAddress: string;

type Tx = Parameters<Parameters<Database['withStore']>[1]>[0];

const whoAmI = (tx: Tx) =>
  sql<{ store: string; pid: number }>`SELECT current_setting('app.store_id') AS store, pg_backend_pid() AS pid`.execute(tx).then((r) => r.rows[0]);

function restore(name: keyof typeof SAVED): void {
  const value = SAVED[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

function getAs(port: number, host: string, path: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const call = request({ host: '127.0.0.1', port, path, headers: { host }, agent: false }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => (body += chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    call.on('error', reject);
    call.end();
  });
}

async function newStore(owner: string, name: string): Promise<{ id: string; subdomain: string }> {
  const handle = `pb-${randomUUID().slice(0, 8)}`;
  const store = await services.stores.createStore({ kind: 'account', id: owner }, { name, subdomain: handle, currency: 'SAR' });
  await direct.query("UPDATE stores SET status = 'active' WHERE id = $1", [store.id]);
  return { id: store.id, subdomain: handle };
}

beforeAll(async () => {
  td = await createTestDatabase();
  // Everything below that talks to the cluster itself (seeding, looking) does so directly, whatever PGHOST says.
  direct = new pg.Pool({ ...connectionConfig('postgres', { host: DIRECT, database: td.name }), max: 2 });
  bouncerAddress = (await lookup(BOUNCER)).address;
  process.env['PGDATABASE'] = td.name;
  process.env['PGHOST_DIRECT'] = DIRECT;
  process.env['PGHOST'] = BOUNCER;
  behind = createDatabase({ host: BOUNCER, database: td.name });
  await direct.query("UPDATE identity_settings SET value = 'open' WHERE key = 'signup_mode'");

  let captured: PlatformServices | undefined;
  app = await startApplication(loadConfig({ APP_PORT: '0', STOREFRONT_PORT: '0' }), {
    extraPlugins: (platform) => {
      captured = platform;
      return [];
    },
  });
  if (captured === undefined) throw new Error('extraPlugins was not asked for');
  services = captured;
  return async () => {
    await app.stop();
    await behind.close();
    await direct.end();
    for (const name of ['PGHOST', 'PGDATABASE', 'PGHOST_DIRECT'] as const) restore(name);
    await td.drop();
  };
}, 90_000);


describe('SCL-13: the program behind PgBouncer', () => {
  it('registers an account and opens two stores (writes under RLS, one transaction per use case)', async () => {
    const registered = await services.identity.register({ email: `pb-${randomUUID().slice(0, 8)}@example.com`, password: 'correct horse battery', ip: freshIp() });
    await direct.query('UPDATE accounts SET email_confirmed_at = now() WHERE id = $1', [registered.accountId]);
    const a = await newStore(registered.accountId, 'Shop A');
    const b = await newStore(registered.accountId, 'Shop B');
    [storeA, storeB, subdomain] = [a.id, b.id, a.subdomain];
    const owner: Actor = { kind: 'owner', id: registered.accountId, storeId: a.id, scopes: OWNER_SCOPES };
    const catalog = createCatalogService({ repository: createPostgresCatalog(behind, systemClock), media: mediaImagesOf(createPostgresMedia(behind), MEDIA_URLS), clock: systemClock });
    const variant = await makeVariantVia(catalog, owner, { priceMinor: 4500n, stock: 5 });
    const zoneId = randomUUID();
    await direct.query('INSERT INTO delivery_zones (store_id, id, name_en, fee_amount, active) VALUES ($1, $2, $3, $4, true)', [a.id, zoneId, 'Riyadh', '1000']);

    // placeOrder is many statements in one transaction and takes advisory transaction locks (phone and address limits).
    placed = await app.orders.placeOrder({
      storeId: a.id,
      checkoutSession: randomUUID(),
      idempotencyKey: randomUUID(),
      ip: freshIp(),
      channel: 'online_store',
      language: 'ar',
      customer: { name: 'سعد', phone: freshPhone() },
      address: { city: 'الرياض', line1: 'شارع الملك فهد، مبنى 4' },
      request: { lines: [{ variantId: variant.variantId, quantity: 2 }], zoneId, paymentMethod: 'cod' },
    });
    const stock = await direct.query<{ available: number }>('SELECT available FROM inventory_levels WHERE variant_id = $1', [variant.variantId]);
    expect(Number(stock.rows[0]?.available)).toBe(3);
  }, 60_000);

  it('answers a platform read and the merchant\'s list of orders', async () => {
    const stores = await behind.withPlatform((tx) => sql<{ id: string }>`SELECT id FROM stores ORDER BY created_at`.execute(tx));
    expect(stores.rows.map((r) => r.id)).toEqual(expect.arrayContaining([storeA, storeB]));
    const owner: Actor = { kind: 'owner', id: randomUUID(), storeId: storeA, scopes: OWNER_SCOPES };
    const list = await app.orders.listOrders(owner, {});
    expect(list.items.map((o) => o.id)).toContain(placed.orderId);
  });

  it('renders a storefront page, whose data comes over a direct render session', async () => {
    await seedVersion({ ...td, admin: direct }, storeA, { final: 'published', files: await baseThemeFiles() });
    const port = app.listeners.addresses().find((b) => b.name === 'storefront')?.port;
    if (port === undefined) throw new Error('no storefront listener');
    const domain = loadConfig({ APP_PORT: '0', STOREFRONT_PORT: '0' }).urls.storesDomain;
    const page = await getAs(port, `${subdomain}.${domain}`, '/');
    expect(page.status).toBe(200);
    expect(page.body).toContain('Shop A');
  });

  it('keeps the program on the pooler and the render and migrator connections off it', async () => {
    const seen = await direct.query<{ usename: string; addr: string }>(
      `SELECT usename, host(client_addr) AS addr FROM pg_stat_activity WHERE datname = $1 AND usename LIKE 'arabfy_%'`,
      [td.name],
    );
    const addressesOf = (role: string): string[] => [...new Set(seen.rows.filter((r) => r.usename === role).map((r) => r.addr))];
    expect(addressesOf('arabfy_app')).toEqual([bouncerAddress]);
    expect(addressesOf('arabfy_render').length).toBeGreaterThan(0);
    expect(addressesOf('arabfy_render')).not.toContain(bouncerAddress);
    // The application's many connections are served by the one server connection the pooler keeps for the role.
    expect(seen.rows.filter((r) => r.usename === 'arabfy_app').length).toBeLessThanOrEqual(1);
  });
});

describe('SCL-13: what a transaction says about a store does not outlive it', () => {
  it('shows each store its own id on one shared server connection, even when the transactions interleave', async () => {
    const runs = await Promise.all(
      Array.from({ length: 40 }, (_, i) => {
        const wanted = i % 2 === 0 ? storeA : storeB;
        return behind.withStore(wanted, async (tx) => {
          await sql`SELECT pg_sleep(0.005)`.execute(tx);
          return { wanted, seen: await whoAmI(tx) };
        });
      }),
    );
    for (const run of runs) expect(run.seen?.store).toBe(run.wanted);
    expect(new Set(runs.map((r) => r.seen?.pid)).size).toBe(1);
  });

  it('leaves no store setting on the connection once the transaction ends, and the next store sees only its own rows', async () => {
    const inA = await behind.withStore(storeA, async (tx) => whoAmI(tx));
    const raw = new pg.Pool({ ...connectionConfig('arabfy_app', { host: BOUNCER, database: td.name }), max: 1 });
    try {
      const after = await raw.query<{ store: string | null; pid: number }>(`SELECT current_setting('app.store_id', true) AS store, pg_backend_pid() AS pid`);
      expect(after.rows[0]?.pid).toBe(inA?.pid);
      expect(after.rows[0]?.store ?? '').toBe('');
    } finally {
      await raw.end();
    }
    const zonesSeenByB = await behind.withStore(storeB, (tx) => sql<{ n: string }>`SELECT count(*) AS n FROM delivery_zones`.execute(tx));
    expect(zonesSeenByB.rows[0]?.n).toBe('0');
    const zonesSeenByA = await behind.withStore(storeA, (tx) => sql<{ n: string }>`SELECT count(*) AS n FROM delivery_zones`.execute(tx));
    expect(zonesSeenByA.rows[0]?.n).toBe('1');
  });

  it('keeps the role limits on connections the pooler opened', async () => {
    const limits = await behind.withStore(storeA, (tx) => sql<{ s: string; l: string }>`SELECT current_setting('statement_timeout') AS s, current_setting('lock_timeout') AS l`.execute(tx));
    expect(limits.rows[0]).toEqual({ s: '5s', l: '2s' });
  });
});

