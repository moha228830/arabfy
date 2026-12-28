// A real store behind a real HTTPS port for SEC-8 (spec 4.2, 10.2, 11.3): Postgres of its own (bootstrap and the
// migrations), the store's theme published with a script of ours in `assets/theme.js`, the real render pool,
// the real storefront, cart and checkout-page routes on ONE listener answering every host, the way main.ts builds
// the stores' listener. Chromium resolves `*.localhost` itself; the Host header tells the hosts apart. HTTPS,
// because Chromium keeps no `__Host-` cookie over plain http (spec 4.2, SEC-7).
import { recordMarketingConsent } from '../../src/modules/customers/infra/consent-sql.ts';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify, { type FastifyInstance } from 'fastify';
import { systemClock } from '../../src/kernel/clock.ts';
import { createDatabase } from '../../src/kernel/db/index.ts';
import { runMigrations } from '../../src/kernel/db/migrate.ts';
import { mergeMessages } from '../../src/kernel/http/merge-messages.ts';
import { KERNEL_MESSAGES, createMessageCatalog } from '../../src/kernel/http/messages.ts';
import type { UrlConfig } from '../../src/kernel/http/urls.ts';
import { CATALOG_MESSAGES } from '../../src/modules/catalog/http/messages.ts';
import { checkoutPagesRoutes } from '../../src/modules/checkout/http/checkout-pages-routes.ts';
import { CHECKOUT_MESSAGES } from '../../src/modules/checkout/http/messages.ts';
import { PAGES_MESSAGES } from '../../src/modules/checkout/http/pages-messages.ts';
import { storefrontCartRoutes } from '../../src/modules/checkout/http/storefront-cart-routes.ts';
import { createPostgresCheckout, postgresHoldData } from '../../src/modules/checkout/infra/postgres-checkout.ts';
import { createPostgresSessions } from '../../src/modules/checkout/infra/postgres-sessions.ts';
import { createCheckoutHold, createCheckoutPages, createCheckoutService, type CheckoutPages, type CheckoutService } from '../../src/modules/checkout/index.ts';
import { ORDERS_MESSAGES } from '../../src/modules/orders/http/messages.ts';
import { createOrdersService } from '../../src/modules/orders/index.ts';
import { createPostgresOrders } from '../../src/modules/orders/infra/postgres-orders.ts';
import { createPreviewTokens } from '../../src/modules/themes/application/preview-token.ts';
import { createStorefront } from '../../src/modules/themes/application/storefront/index.ts';
import { storefrontRoutes } from '../../src/modules/themes/http/storefront-routes.ts';
import { createPostgresPreviewTokenStore } from '../../src/modules/themes/infra/postgres-preview-tokens.ts';
import { createRenderPool } from '../../src/modules/themes/infra/render/index.ts';
import { createPostgresStorefrontPorts } from '../../src/modules/themes/infra/storefront/index.ts';
import { adminClient, adminPool, dropDatabase } from '../support/admin.ts';
import type { TestDatabase } from '../support/test-database.ts';
import { seedProduct, seedStore, seedVersion } from '../themes/db-seed.ts';
import { baseThemeFiles } from '../themes/storefront-kit.ts';
import { createPlatformFonts, PLATFORM_FONTS_DIR } from '../../src/modules/themes/infra/fonts/platform-fonts.ts';

const BOOTSTRAP = fileURLToPath(new URL('../../db/bootstrap.sql', import.meta.url));

export const SUBDOMAIN = 'shopa';
export const HANDLE = 'shirt';
export const SECRET_ADDRESS = 'Secret Street 12, Block 4';

export interface Recorded {
  readonly host: string;
  readonly path: string;
  readonly method: string;
  readonly dest: string | undefined;
  readonly mode: string | undefined;
}

/** What a script on the store's page may be told about the world, so it can try to reach it. */
export interface Links {
  /** The page of a session that has not made an order, on the checkout host. */
  readonly sessionUrl: string;
  readonly sessionToken: string;
  /** The tracking page of an order, on the checkout host. */
  readonly trackingUrl: string;
  readonly trackingToken: string;
  /** The same two paths asked on the store host itself. */
  readonly sessionPath: string;
  readonly trackingPath: string;
}

export interface CheckoutRig {
  readonly port: number;
  readonly urls: UrlConfig;
  readonly storeUrl: string;
  readonly checkoutUrl: string;
  readonly variantId: string;
  /** Everything the listener was asked, with the browser's own words about why (Sec-Fetch-*). */
  readonly requests: Recorded[];
  readonly checkout: CheckoutService;
  readonly pages: CheckoutPages;
  readonly links: Links;
  /** A cart with the shirt in it, as a cart cookie value. */
  newCart(): Promise<string>;
  /** A session for a new cart, and its token. */
  newSession(): Promise<string>;
  close(): Promise<void>;
}

function selfSignedCertificate(): { key: string; cert: string } {
  const dir = mkdtempSync(join(tmpdir(), 'arabfy-cert-'));
  try {
    const keyFile = join(dir, 'key.pem');
    const certFile = join(dir, 'cert.pem');
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost', '-keyout', keyFile, '-out', certFile], { stdio: 'ignore' });
    return { key: readFileSync(keyFile, 'utf8'), cert: readFileSync(certFile, 'utf8') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      probe.close(() => (address === null || typeof address === 'string' ? reject(new Error('no port')) : resolve(address.port)));
    });
  });
}

export async function startCheckoutRig(script: (links: Links) => string): Promise<CheckoutRig> {
  const name = `arabfy_c_${randomBytes(6).toString('hex')}`;
  const maintenance = await adminClient('postgres');
  try {
    await maintenance.query(`CREATE DATABASE "${name}"`);
  } finally {
    await maintenance.end();
  }
  const inDatabase = await adminClient(name);
  try {
    await inDatabase.query(await readFile(BOOTSTRAP, 'utf8'));
  } finally {
    await inDatabase.end();
  }
  await runMigrations({ database: name });
  const admin = adminPool(name);
  const db = createDatabase({ database: name });
  // The seeds of the themes tests take a test database; this one has only what they use.
  const td: TestDatabase = { name, db, admin, asMigrator: () => Promise.reject(new Error('not used')), rawPool: () => {
      throw new Error('not used');
    }, drop: () => Promise.resolve() };

  const port = await freePort();
  const urls: UrlConfig = { scheme: 'https', platformDomain: 'arabfy.localhost', storesDomain: 'stores.localhost', port };
  const store = await seedStore(td, SUBDOMAIN, { nameAr: 'متجر أ', nameEn: 'Shop A', currency: 'SAR' });
  await admin.query("UPDATE stores SET status = 'active' WHERE id = $1", [store.id]);
  await admin.query("INSERT INTO locations (store_id, id, name, is_default, created_at) VALUES ($1, gen_random_uuid(), 'Main', true, now())", [store.id]);
  const product = await seedProduct(td, store.id, { handle: HANDLE, titleAr: 'قميص', titleEn: 'Shirt', variants: [{ price: 4500, available: null }] });
  const variantId = product.variantIds[0] ?? '';
  await admin.query('INSERT INTO delivery_zones (store_id, id, name_en, fee_amount) VALUES ($1, gen_random_uuid(), $2, 1000)', [store.id, 'Riyadh']);
  const zone = (await admin.query<{ id: string }>('SELECT id FROM delivery_zones WHERE store_id = $1', [store.id])).rows[0]?.id ?? '';

  const checkout = createCheckoutService({ repository: createPostgresCheckout(db), stores: { resolve: (subdomain) => db.resolveStore(subdomain) }, clock: systemClock });
  const orders = createOrdersService({ repository: createPostgresOrders(db, createCheckoutHold({ data: postgresHoldData, clock: systemClock }), systemClock), clock: systemClock });
  const pages = createCheckoutPages({ sessions: createPostgresSessions(db, recordMarketingConsent), stores: { resolve: (subdomain) => db.resolveStore(subdomain) }, orders, clock: systemClock });

  const newCart = async (): Promise<string> => {
    const added = await checkout.addToCart({ subdomain: SUBDOMAIN, token: undefined, variantId, quantity: 1 });
    if (added.token === undefined) throw new Error('no cart');
    return added.token;
  };
  const newSession = async (): Promise<string> => {
    const started = await pages.start({ subdomain: SUBDOMAIN, cartToken: await newCart() });
    if (started === undefined) throw new Error('no session');
    return started.token;
  };

  const checkoutUrl = `https://checkout.stores.localhost:${String(port)}`;
  const sessionToken = await newSession();
  const orderSession = await newSession();
  const placed = await pages.place({
    token: orderSession,
    idempotencyKey: randomBytes(12).toString('hex'),
    ip: '10.20.30.40',
    language: 'en',
    form: { name: 'Saad', phone: '0512345678', email: '', city: 'Riyadh', line1: SECRET_ADDRESS, line2: '', notes: '', zoneId: zone, methodId: '', pickupId: '', slotId: '', method: 'cod', coupon: '', seenTotal: '' },
  });
  const trackingToken = placed.order.trackingToken;
  const links: Links = {
    sessionUrl: `${checkoutUrl}/c/${sessionToken}`,
    sessionToken,
    trackingUrl: `${checkoutUrl}/o/${SUBDOMAIN}/${trackingToken}`,
    trackingToken,
    sessionPath: `/c/${sessionToken}`,
    trackingPath: `/o/${SUBDOMAIN}/${trackingToken}`,
  };

  // The theme is published with the script the test wrote, which knows the links above.
  await seedVersion(td, store.id, { final: 'published', files: { ...(await baseThemeFiles()), 'assets/theme.js': script(links) } });

  // The render workers connect from the environment: point them at this database.
  process.env['PGDATABASE'] = name;
  const renderer = createRenderPool({ size: 1 });
  await renderer.ready();
  const storefront = createStorefront({
    urls,
    ...createPostgresStorefrontPorts(db),
    previews: createPreviewTokens({ store: createPostgresPreviewTokenStore(db), clock: systemClock }),
    renderer,
    log: { error: () => undefined },
  });
  const requests: Recorded[] = [];
  const { key, cert } = selfSignedCertificate();
  const app: FastifyInstance = Fastify({ logger: false, https: { key, cert } });
  app.addHook('onRequest', (request, _reply, done) => {
    const dest = request.headers['sec-fetch-dest'];
    const mode = request.headers['sec-fetch-mode'];
    requests.push({ host: String(request.headers.host), path: request.url, method: request.method, dest: typeof dest === 'string' ? dest : undefined, mode: typeof mode === 'string' ? mode : undefined });
    done();
  });
  const messages = createMessageCatalog(mergeMessages(KERNEL_MESSAGES, CATALOG_MESSAGES, CHECKOUT_MESSAGES, ORDERS_MESSAGES, PAGES_MESSAGES));
  await app.register(storefrontCartRoutes({ checkout, urls }));
  // The platform's fonts at /_fonts/, as src/compose/storefront.ts serves them: the pages link the Arabic face.
  await app.register(checkoutPagesRoutes({ pages, urls, messages, platformFonts: createPlatformFonts({ dir: PLATFORM_FONTS_DIR }) }));
  await app.register(storefrontRoutes({ storefront, urls }));
  await app.listen({ host: '127.0.0.1', port });

  return {
    port,
    urls,
    storeUrl: `https://${SUBDOMAIN}.stores.localhost:${String(port)}`,
    checkoutUrl,
    variantId,
    requests,
    checkout,
    pages,
    links,
    newCart,
    newSession,
    async close() {
      await app.close();
      await renderer.close();
      await db.close();
      await admin.end();
      await dropDatabase(name);
    },
  };
}
