// The program of the m8 load test, a process of its own: `startApplication` as a deployment starts it (both listeners, the
// panel, checkout, orders, the background timers), on the 500-product store of tools/perf/seed-store.ts, with a merchant
// who owns that store and a delivery zone. Started by tools/perf/app-load.ts, which reads one line from it:
//
//   PERF app {"appPort":..,"storefrontPort":..,"token":"..","storeId":"..","zoneId":"..","variants":[..]}
//
// Local measurement only. It serves nothing a deployment would, and it sets TRUST_PROXY to loopback so the generator can
// give every shopper an address of their own (the per-address order cap is a rule of the product, not of the test).
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { loadConfig } from '../../src/config.ts';
import { connectionConfig } from '../../src/kernel/db/config.ts';
import { startApplication, type PlatformServices } from '../../src/main.ts';
import { PERF_SUBDOMAIN } from './seed-store.ts';

const database = process.env['ARABFY_PERF_DB'] ?? 'arabfy_perf_app';
process.env['PGDATABASE'] = database;
const admin = new pg.Pool({ ...connectionConfig(process.env['ARABFY_ADMIN_USER'] ?? 'postgres', { database }), max: 2 });

let services: PlatformServices | undefined;
const app = await startApplication(
  loadConfig({
    APP_PORT: '0',
    STOREFRONT_PORT: '0',
    PUBLIC_SCHEME: 'http',
    TRUST_PROXY: '127.0.0.1',
    MEDIA_DIR: `./var/perf-media-${database}`,
    SAMPLE_MEDIA: '1',
  }),
  {
    extraPlugins: (s) => {
      services = s;
      return [];
    },
  },
);
if (services === undefined) throw new Error('the platform services were not handed over');

const store = await admin.query<{ id: string }>('SELECT id FROM stores WHERE subdomain = $1', [PERF_SUBDOMAIN]);
const storeId = store.rows[0]?.id ?? '';
const registered = await services.identity.register({ email: `perf-${randomUUID().slice(0, 8)}@example.com`, password: 'correct horse battery', ip: '10.9.9.9' });
await admin.query('UPDATE accounts SET email_confirmed_at = now() WHERE id = $1', [registered.accountId]);
await admin.query("INSERT INTO store_members (store_id, account_id, role, created_at) VALUES ($1, $2, 'owner', now()) ON CONFLICT DO NOTHING", [storeId, registered.accountId]);
// A second program on the same database (scale-out.ts) finds the zone, the location and the stock the first one made.
const existingZone = await admin.query<{ id: string }>("SELECT id FROM delivery_zones WHERE store_id = $1 AND name_en = 'Perf'", [storeId]);
const zoneId = existingZone.rows[0]?.id ?? randomUUID();
if (existingZone.rows.length === 0) {
  await admin.query('INSERT INTO delivery_zones (store_id, id, name_en, fee_amount, active) VALUES ($1, $2, $3, $4, true)', [storeId, zoneId, 'Perf', '1000']);
  // The m1 seed gives the profile QAR and leaves the store row on its default currency; an order needs the two to agree.
  await admin.query("UPDATE stores SET currency = 'QAR' WHERE id = $1", [storeId]);
  const locationId = randomUUID();
  await admin.query("INSERT INTO locations (store_id, id, name, is_default, created_at) VALUES ($1, $2, 'Main', true, now())", [storeId, locationId]);
  await admin.query('INSERT INTO inventory_levels (store_id, variant_id, location_id, available) SELECT store_id, id, $2, 100000 FROM catalog_variants WHERE store_id = $1', [storeId, locationId]);
}
const variants = await admin.query<{ id: string }>('SELECT v.id FROM catalog_variants v WHERE v.store_id = $1 AND v.position = 1 ORDER BY v.sku', [storeId]);
await admin.end();

const bound = app.listeners.addresses();
const port = (name: string): number => bound.find((b) => b.name === name)?.port ?? 0;
console.log(`PERF app ${JSON.stringify({ appPort: port('app'), storefrontPort: port('storefront'), token: registered.sessionToken, storeId, zoneId, variants: variants.rows.map((r) => r.id) })}`);

const stop = (): void => void app.stop().then(() => process.exit(0));
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
