// Audit item 3: «order expiry was not proven in a real boot». The real program (`startApplication`, which builds
// `composeBackground` and calls `begin()` once its doors are open) ends an order nobody answered in time: the order
// becomes `expired`, its stock goes back, the merchant's list and the shopper's tracking page both say so.
// Only the intervals are shortened (the program's own default is one minute, pinned in test/orders/expiry-timer.test.ts).
import { randomUUID } from 'node:crypto';
import { request } from 'node:http';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../../src/config.ts';
import { OWNER_SCOPES, type Actor } from '../../src/kernel/actor.ts';
import { systemClock } from '../../src/kernel/clock.ts';
import { DEFAULT_INTERVALS } from '../../src/compose/background.ts';
import { createCatalogService } from '../../src/modules/catalog/index.ts';
import { createPostgresCatalog } from '../../src/modules/catalog/infra/postgres-catalog.ts';
import { createPostgresMedia } from '../../src/modules/media/infra/postgres-media.ts';
import { startApplication, type Application, type PlatformServices } from '../../src/main.ts';
import { mediaImagesOf, MEDIA_URLS } from '../catalog/kit.ts';
import { makeVariantVia } from '../checkout/kit.ts';
import { freshIp, freshPhone } from '../orders/kit.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';

const FAST = { dispatchMs: 40, workerMs: 40, expireMs: 40, retentionMs: 3_600_000, retentionFirstMs: 3_600_000 };

let td: TestDatabase;
let running: Application | undefined;
const SAVED_DATABASE = process.env['PGDATABASE'];

beforeAll(async () => {
  td = await createTestDatabase();
  process.env['PGDATABASE'] = td.name;
  await td.admin.query("UPDATE identity_settings SET value = 'open' WHERE key = 'signup_mode'");
  return async () => {
    if (SAVED_DATABASE === undefined) delete process.env['PGDATABASE'];
    else process.env['PGDATABASE'] = SAVED_DATABASE;
    await td.drop();
  };
});
afterEach(async () => {
  await running?.stop();
  running = undefined;
});

/** One request with a chosen Host header (fetch will not set one). */
function get(port: number, host: string, path: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, headers: { host }, agent: false }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => (body += chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('the real program expires an order nobody answered', () => {
  it('runs the expiry job in production, every minute, with no option needed', () => {
    // `startApplication(config)` passes no intervals in production: the job runs on the defaults.
    expect(DEFAULT_INTERVALS.expireMs).toBe(60_000);
  });

  it('turns an overdue order into `expired`, gives the stock back, and shows it to the merchant and on the tracking page', async () => {
    let services: PlatformServices | undefined;
    running = await startApplication(loadConfig({ APP_PORT: '0', STOREFRONT_PORT: '0' }), {
      background: FAST,
      extraPlugins: (captured) => {
        services = captured;
        return [];
      },
    });
    if (services === undefined) throw new Error('extraPlugins was not asked for');
    const app = running;

    const email = `exp-${randomUUID().slice(0, 8)}@example.com`;
    const registered = await services.identity.register({ email, password: 'correct horse battery', ip: freshIp() });
    await td.admin.query('UPDATE accounts SET email_confirmed_at = now() WHERE id = $1', [registered.accountId]);
    const subdomain = `ex-${randomUUID().slice(0, 8)}`;
    const store = await services.stores.createStore({ kind: 'account', id: registered.accountId }, { name: 'Expiry shop', subdomain, currency: 'SAR' });
    await td.admin.query("UPDATE stores SET status = 'active' WHERE id = $1", [store.id]);
    const owner: Actor = { kind: 'owner', id: registered.accountId, storeId: store.id, scopes: OWNER_SCOPES };
    const catalog = createCatalogService({ repository: createPostgresCatalog(td.db, systemClock), media: mediaImagesOf(createPostgresMedia(td.db), MEDIA_URLS), clock: systemClock });
    const variant = await makeVariantVia(catalog, owner, { priceMinor: 4500n, stock: 5 });
    const zoneId = randomUUID();
    await td.admin.query('INSERT INTO delivery_zones (store_id, id, name_en, fee_amount, active) VALUES ($1, $2, $3, $4, true)', [store.id, zoneId, 'Riyadh', '1000']);

    const stock = async (): Promise<number> => Number((await td.admin.query<{ available: number }>('SELECT available FROM inventory_levels WHERE variant_id = $1', [variant.variantId])).rows[0]?.available);
    const placed = await app.orders.placeOrder({
      storeId: store.id,
      checkoutSession: randomUUID(),
      idempotencyKey: randomUUID(),
      ip: freshIp(),
      channel: 'online_store',
      language: 'ar',
      customer: { name: 'سعد', phone: freshPhone() },
      address: { city: 'الرياض', line1: 'شارع الملك فهد، مبنى 4' },
      request: { lines: [{ variantId: variant.variantId, quantity: 2 }], zoneId, paymentMethod: 'cod' },
    });
    expect(await stock()).toBe(3);

    // Still inside its time, the order is left alone by every tick of the real timer.
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect((await td.admin.query<{ status: string }>('SELECT status FROM orders WHERE id = $1', [placed.orderId])).rows[0]?.status).toBe('pending_confirmation');
    expect(await stock()).toBe(3);

    // The deadline is fixed when the order is made: the test makes it past by switching the immutability trigger off for one statement.
    const client = await td.admin.connect();
    try {
      await client.query('ALTER TABLE orders DISABLE TRIGGER USER');
      await client.query("UPDATE orders SET confirm_deadline = now() - interval '1 minute', created_at = now() - interval '2 minutes' WHERE id = $1", [placed.orderId]);
      await client.query('ALTER TABLE orders ENABLE TRIGGER USER');
    } finally {
      client.release();
    }

    await vi.waitFor(async () => expect((await td.admin.query<{ status: string }>('SELECT status FROM orders WHERE id = $1', [placed.orderId])).rows[0]?.status).toBe('expired'), { timeout: 15_000, interval: 100 });
    // The stock came back, once.
    await vi.waitFor(async () => expect(await stock()).toBe(5), { timeout: 5_000, interval: 50 });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(await stock()).toBe(5);

    // The merchant sees it expired.
    const list = await app.orders.listOrders(owner, {});
    expect(list.items.find((o) => o.id === placed.orderId)?.status).toBe('expired');

    // The shopper's tracking page says so, over the real storefront listener.
    const storefront = app.listeners.addresses().find((b) => b.name === 'storefront');
    if (storefront === undefined) throw new Error('no storefront listener');
    const config = loadConfig({ APP_PORT: '0', STOREFRONT_PORT: '0' });
    const reply = await get(storefront.port, `checkout.${config.urls.storesDomain}`, `/o/${subdomain}/${placed.trackingToken}`);
    expect(reply.status).toBe(200);
    expect(reply.body).toContain('انتهت مهلة تأكيد الطلب');
  }, 60_000);
});
