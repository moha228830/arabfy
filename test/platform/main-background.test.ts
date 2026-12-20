// The running program delivers its own events (spec 14, 15): the outbox dispatcher and the notifications worker
// run on timers inside `startApplication`, with no test calling a consumer by hand. A real order is placed through
// the real checkout hold, and the merchant's mail, the panel notice and the funnel row appear by themselves.
import { randomUUID } from 'node:crypto';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../../src/config.ts';
import { OWNER_SCOPES, type Actor } from '../../src/kernel/actor.ts';
import { systemClock } from '../../src/kernel/clock.ts';
import { createCatalogService } from '../../src/modules/catalog/index.ts';
import { createPostgresCatalog } from '../../src/modules/catalog/infra/postgres-catalog.ts';
import { startApplication, type Application, type PlatformServices } from '../../src/main.ts';
import { makeVariantVia } from '../checkout/kit.ts';
import { mediaImagesOf } from '../catalog/kit.ts';
import { MEDIA_URLS } from '../catalog/kit.ts';
import { createPostgresMedia } from '../../src/modules/media/infra/postgres-media.ts';
import { freshIp, freshPhone } from '../orders/kit.ts';
import { insertStore } from '../support/tenant-tables.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';

const FREE_PORTS = { APP_PORT: '0', STOREFRONT_PORT: '0' };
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

async function boot(): Promise<{ app: Application; services: PlatformServices }> {
  let captured: PlatformServices | undefined;
  running = await startApplication(loadConfig(FREE_PORTS), {
    background: FAST,
    extraPlugins: (services) => {
      captured = services;
      return [];
    },
  });
  if (captured === undefined) throw new Error('extraPlugins was not asked for');
  return { app: running, services: captured };
}

async function shopWithProduct(services: PlatformServices): Promise<{ storeId: string; variantId: string; zoneId: string; email: string }> {
  const email = `bg-${randomUUID().slice(0, 8)}@example.com`;
  const registered = await services.identity.register({ email, password: 'correct horse battery', ip: freshIp() });
  await td.admin.query('UPDATE accounts SET email_confirmed_at = now() WHERE id = $1', [registered.accountId]);
  const principal = { kind: 'account', id: registered.accountId } as const;
  const store = await services.stores.createStore(principal, { name: 'Background shop', subdomain: `bg-${randomUUID().slice(0, 8)}`, currency: 'SAR' });
  const owner: Actor = { kind: 'owner', id: registered.accountId, storeId: store.id, scopes: OWNER_SCOPES };
  const catalog = createCatalogService({ repository: createPostgresCatalog(td.db, systemClock), media: mediaImagesOf(createPostgresMedia(td.db), MEDIA_URLS), clock: systemClock });
  const variant = await makeVariantVia(catalog, owner, { priceMinor: 4500n, stock: 5 });
  const zoneId = randomUUID();
  await td.admin.query('INSERT INTO delivery_zones (store_id, id, name_en, fee_amount, active) VALUES ($1, $2, $3, $4, true)', [store.id, zoneId, 'Riyadh', '1000']);
  return { storeId: store.id, variantId: variant.variantId, zoneId, email };
}

describe('the running program delivers its own events', () => {
  it('turns a real order into the merchant mail, the panel notice and a funnel row, with nobody calling a consumer', async () => {
    const { app, services } = await boot();
    const shop = await shopWithProduct(services);
    const placed = await app.orders.placeOrder({
      storeId: shop.storeId,
      checkoutSession: randomUUID(),
      idempotencyKey: randomUUID(),
      ip: freshIp(),
      channel: 'online_store',
      language: 'ar',
      customer: { name: 'سعد', phone: freshPhone() },
      address: { city: 'الرياض', line1: 'شارع الملك فهد، مبنى 4' },
      request: { lines: [{ variantId: shop.variantId, quantity: 1 }], zoneId: shop.zoneId, paymentMethod: 'cod' },
    });

    await vi.waitFor(
      async () => {
        const mail = await td.admin.query<{ status: string; to_address: string }>("SELECT status, to_address FROM notification_mails WHERE store_id = $1 AND kind = 'new_order' AND recipient = 'merchant'", [shop.storeId]);
        expect(mail.rows).toHaveLength(1);
        expect(mail.rows[0]?.to_address).toBe(shop.email);
        // The worker, not the consumer, sends: the row is marked sent by the timer too.
        expect(mail.rows[0]?.status).toBe('sent');
        const notice = await td.admin.query("SELECT 1 FROM panel_notifications WHERE store_id = $1 AND kind = 'new_order' AND entity_id = $2", [shop.storeId, placed.orderId]);
        expect(notice.rows).toHaveLength(1);
        const funnel = await td.admin.query("SELECT 1 FROM funnel_events WHERE store_ref = $1 AND kind = 'order_placed' AND subject_id = $2", [shop.storeId, placed.orderId]);
        expect(funnel.rows).toHaveLength(1);
      },
      { timeout: 15_000, interval: 100 },
    );
  }, 60_000);

  it('expires an order whose time is up, with nobody calling the use case', async () => {
    const { app, services } = await boot();
    const shop = await shopWithProduct(services);
    const placed = await app.orders.placeOrder({
      storeId: shop.storeId,
      checkoutSession: randomUUID(),
      idempotencyKey: randomUUID(),
      ip: freshIp(),
      channel: 'online_store',
      language: 'ar',
      customer: { name: 'سعد', phone: freshPhone() },
      address: { city: 'الرياض', line1: 'شارع الملك فهد، مبنى 4' },
      request: { lines: [{ variantId: shop.variantId, quantity: 1 }], zoneId: shop.zoneId, paymentMethod: 'cod' },
    });
    // The deadline is fixed when the order is made: the test makes it past by switching the immutability trigger off for one statement.
    const client = await td.admin.connect();
    try {
      await client.query('ALTER TABLE orders DISABLE TRIGGER USER');
      await client.query("UPDATE orders SET confirm_deadline = now() - interval '1 minute', created_at = now() - interval '2 minutes' WHERE id = $1", [placed.orderId]);
      await client.query('ALTER TABLE orders ENABLE TRIGGER USER');
    } finally {
      client.release();
    }
    await vi.waitFor(
      async () => {
        const row = await td.admin.query<{ status: string }>('SELECT status FROM orders WHERE id = $1', [placed.orderId]);
        expect(row.rows[0]?.status).toBe('expired');
      },
      { timeout: 15_000, interval: 100 },
    );
  }, 60_000);

  it('writes signed_up when a registration succeeds, once per account, and nothing for a refused one', async () => {
    const { services } = await boot();
    const email = `su-${randomUUID().slice(0, 8)}@example.com`;
    const registered = await services.identity.register({ email, password: 'correct horse battery', ip: freshIp() });
    const rows = await td.admin.query<{ kind: string; store_ref: string | null }>("SELECT kind, store_ref FROM funnel_events WHERE account_id = $1", [registered.accountId]);
    expect(rows.rows).toEqual([{ kind: 'signed_up', store_ref: null }]);
    const before = await td.admin.query<{ n: string }>("SELECT count(*) AS n FROM funnel_events WHERE kind = 'signed_up'");
    await expect(services.identity.register({ email: `other-${email}`, password: 'short', ip: freshIp() })).rejects.toBeDefined();
    const after = await td.admin.query<{ n: string }>("SELECT count(*) AS n FROM funnel_events WHERE kind = 'signed_up'");
    expect(after.rows[0]?.n).toBe(before.rows[0]?.n);
  }, 60_000);

  it('stops its timers on stop: an event announced after the program is closed is left for the next run', async () => {
    const { app } = await boot();
    await app.stop();
    running = undefined;
    const storeId = await insertStore(td, `bg-stop-${randomUUID().slice(0, 8)}`);
    await td.admin.query(
      `INSERT INTO outbox_events (store_id, id, type, entity_type, entity_id, entity_version, payload, created_at, next_attempt_at)
       VALUES ($1, $2, 'inventory.low', 'inventory_level', $3, 1, '{"available": 1, "threshold": 2}'::jsonb, now(), now())`,
      [storeId, randomUUID(), randomUUID()],
    );
    await new Promise((resolve) => setTimeout(resolve, 400));
    const waiting = await td.admin.query('SELECT 1 FROM outbox_events WHERE store_id = $1 AND done_at IS NULL', [storeId]);
    expect(waiting.rows).toHaveLength(1);
  }, 60_000);
});
