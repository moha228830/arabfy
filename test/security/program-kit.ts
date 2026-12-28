// The whole program for the security tests that must see what a visitor sees and what the log shows: `startApplication`
// with its real listeners on a Postgres of its own, asked over real sockets with a Host header the way a proxy
// would pass it. Nothing is stubbed except the studio (it is not configured), so every route kind of the stores'
// listener is the one production runs.
import { randomUUID } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import type { RoutePlugin } from '../../src/kernel/http/routes.ts';
import type { GuardedFetch } from '../../src/kernel/http/fetch-guard.ts';
import { OWNER_SCOPES, type Actor } from '../../src/kernel/actor.ts';
import { systemClock } from '../../src/kernel/clock.ts';
import { loadConfig } from '../../src/config.ts';
import { createCatalogService } from '../../src/modules/catalog/index.ts';
import { createPostgresCatalog } from '../../src/modules/catalog/infra/postgres-catalog.ts';
import { createPostgresMedia } from '../../src/modules/media/infra/postgres-media.ts';
import type { BackgroundIntervals } from '../../src/compose/background.ts';
import { startApplication, type Application, type PlatformServices } from '../../src/main.ts';
import { MEDIA_URLS, mediaImagesOf } from '../catalog/kit.ts';
import { makeVariantVia } from '../checkout/kit.ts';
import { baseThemeFiles } from '../themes/storefront-kit.ts';
import { seedVersion } from '../themes/db-seed.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';

export const FAST = { dispatchMs: 40, workerMs: 40, expireMs: 40, retentionMs: 3_600_000, retentionFirstMs: 3_600_000 };

export interface Answer {
  readonly status: number;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly body: string;
}

export interface Shop {
  readonly storeId: string;
  readonly subdomain: string;
  readonly host: string;
  readonly variantId: string;
  /** A variant with ONE in stock: two of it in a cart is a conflict at the order. */
  readonly scarceVariantId: string;
  readonly zoneId: string;
  readonly email: string;
  readonly accountId: string;
}

export interface Program {
  readonly td: TestDatabase;
  readonly app: Application;
  readonly services: PlatformServices;
  readonly domains: { readonly stores: string; readonly platform: string };
  /** The port of the stores' listener, for a test that drives it with a real browser. */
  readonly storefrontPort: number;
  /** The port of the application listener, for a browser that drives the panel. */
  readonly appPort: number;
  /** One request to the stores' listener (`storefront: true`) or to the application listener, with the Host header given. */
  send(options: { readonly host: string; readonly method?: string; readonly path: string; readonly headers?: Readonly<Record<string, string>>; readonly body?: string; readonly storefront?: boolean }): Promise<Answer>;
  /** A store with a published theme, one product, one delivery zone and a merchant who owns it. */
  shop(options?: { readonly status?: string }): Promise<Shop>;
  stop(): Promise<void>;
}

export async function bootProgram(options: { readonly scheme: 'http' | 'https'; readonly background?: Partial<BackgroundIntervals>; readonly plugins?: readonly RoutePlugin[]; readonly env?: Readonly<Record<string, string>>; readonly appsFetch?: GuardedFetch }): Promise<Program> {
  const td = await createTestDatabase();
  const savedDatabase = process.env['PGDATABASE'];
  process.env['PGDATABASE'] = td.name;
  await td.admin.query("UPDATE identity_settings SET value = 'open' WHERE key = 'signup_mode'");
  let captured: PlatformServices | undefined;
  const config = loadConfig({ APP_PORT: '0', STOREFRONT_PORT: '0', PUBLIC_SCHEME: options.scheme, ...options.env });
  const app = await startApplication(config, {
    background: { ...FAST, ...options.background },
    ...(options.appsFetch === undefined ? {} : { appsFetch: options.appsFetch }),
    extraPlugins: (services) => {
      captured = services;
      return [...(options.plugins ?? [])];
    },
  });
  if (captured === undefined) throw new Error('extraPlugins was not asked for');
  const services = captured;
  const portOf = (name: string): number => app.listeners.addresses().find((b) => b.name === name)?.port ?? 0;

  const send: Program['send'] = (call) =>
    new Promise((resolve, reject) => {
      const payload = call.body === undefined ? undefined : Buffer.from(call.body);
      const headers: Record<string, string> = { host: call.host, ...call.headers };
      if (payload !== undefined) headers['content-length'] = String(payload.length);
      const req = httpRequest({ host: '127.0.0.1', port: portOf(call.storefront === false ? 'app' : 'storefront'), method: call.method ?? 'GET', path: call.path, headers, agent: false }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
      });
      req.on('error', reject);
      req.end(payload);
    });

  return {
    storefrontPort: portOf('storefront'),
    appPort: portOf('app'),
    td,
    app,
    services,
    domains: { stores: config.urls.storesDomain, platform: config.urls.platformDomain },
    send,
    async shop(shopOptions = {}) {
      const email = `sec-${randomUUID().slice(0, 8)}@example.com`;
      const registered = await services.identity.register({ email, password: 'correct horse battery', ip: '10.9.9.9' });
      await td.admin.query('UPDATE accounts SET email_confirmed_at = now() WHERE id = $1', [registered.accountId]);
      const subdomain = `sec-${randomUUID().slice(0, 8)}`;
      const store = await services.stores.createStore({ kind: 'account', id: registered.accountId }, { name: 'Security shop', subdomain, currency: 'SAR' });
      const owner: Actor = { kind: 'owner', id: registered.accountId, storeId: store.id, scopes: OWNER_SCOPES };
      const catalog = createCatalogService({ repository: createPostgresCatalog(td.db, systemClock), media: mediaImagesOf(createPostgresMedia(td.db), MEDIA_URLS), clock: systemClock });
      const variant = await makeVariantVia(catalog, owner, { priceMinor: 4500n, stock: 50 });
      const scarce = await makeVariantVia(catalog, owner, { priceMinor: 1000n, stock: 1 });
      const zoneId = randomUUID();
      await td.admin.query('INSERT INTO delivery_zones (store_id, id, name_en, fee_amount, active) VALUES ($1, $2, $3, $4, true)', [store.id, zoneId, 'Riyadh', '1000']);
      // A store is born pending review; the review is an admin's act, so the test makes it past with the guard off for one statement.
      const client = await td.admin.connect();
      try {
        await client.query('ALTER TABLE stores DISABLE TRIGGER USER');
        await client.query(
          `UPDATE stores SET status = $2, suspended_at = CASE WHEN $2 = 'suspended' THEN now() END, closed_at = CASE WHEN $2 = 'closed' THEN now() END WHERE id = $1`,
          [store.id, shopOptions.status ?? 'active'],
        );
        await client.query('ALTER TABLE stores ENABLE TRIGGER USER');
      } finally {
        client.release();
      }
      await seedVersion(td, store.id, { final: 'published', files: await baseThemeFiles() });
      return { storeId: store.id, subdomain, host: `${subdomain}.${config.urls.storesDomain}`, variantId: variant.variantId, scarceVariantId: scarce.variantId, zoneId, email, accountId: registered.accountId };
    },
    async stop() {
      await app.stop();
      if (savedDatabase === undefined) delete process.env['PGDATABASE'];
      else process.env['PGDATABASE'] = savedDatabase;
      await td.drop();
    },
  };
}
