// The composition root (spec 5): the only file that knows every module's
// infrastructure. It reads the settings, opens the database, builds the servers,
// hands each module's routes to the one application server, opens the listeners
// under the binding rule (spec 12.3) and closes everything on SIGTERM.
//
// Four listeners, two roles:
//   core      app (/v1, /api)   the application server: every declared route lives here
//             storefront        the stores' host: store pages and theme files
//   workshop  relay             the model relay, behind a job token
//             tools             the tool door, behind a job token
// Only the relay and the tool door bind the workshop address; no listener binds a wildcard.
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify, { type FastifyInstance } from 'fastify';
import pg from 'pg';
import { loadConfig, listenerPlans, type AppConfig, type StudioConfig } from './config.ts';
import { systemClock, type Clock } from './kernel/clock.ts';
import { connectionConfig } from './kernel/db/config.ts';
import { createDatabase, type Database } from './kernel/db/index.ts';
import { createPostgresAudit } from './kernel/http/postgres-audit.ts';
import { listenAll, type RunningListeners } from './kernel/http/listen.ts';
import { mergeMessages } from './kernel/http/merge-messages.ts';
import { KERNEL_MESSAGES, createMessageCatalog, type Dictionary, type Language } from './kernel/http/messages.ts';
import type { RoutePlugin } from './kernel/http/routes.ts';
import { createHttpServer, type HttpServer } from './kernel/http/server.ts';
import { CATALOG_MESSAGES } from './modules/catalog/http/messages.ts';
import { catalogRoutes } from './modules/catalog/http/catalog-routes.ts';
import { createPostgresCatalog } from './modules/catalog/infra/postgres-catalog.ts';
import { createCatalogService, type MediaImages } from './modules/catalog/index.ts';
import { identityRoutes } from './modules/identity/http/account-routes.ts';
import { IDENTITY_MESSAGES } from './modules/identity/http/messages.ts';
import { createPostgresIdentity } from './modules/identity/infra/create-identity.ts';
import { createLogMailSender } from './modules/identity/infra/log-mail-sender.ts';
import type { Identity } from './modules/identity/index.ts';
import { installMediaBody } from './modules/media/http/body.ts';
import { installMediaHost } from './modules/media/http/media-host.ts';
import { MEDIA_MESSAGES } from './modules/media/http/messages.ts';
import { mediaRoutes } from './modules/media/http/media-routes.ts';
import { createDiskBlobStore } from './modules/media/infra/disk-blob-store.ts';
import { createDiskDerivatives } from './modules/media/infra/disk-derivatives.ts';
import { createSharpImages } from './modules/media/infra/sharp-images.ts';
import { createPostgresMedia } from './modules/media/infra/postgres-media.ts';
import { createMediaService, mediaUrl, type MediaRepository, type MediaService } from './modules/media/index.ts';
import { contentRoutes } from './modules/content/http/content-routes.ts';
import { CONTENT_MESSAGES } from './modules/content/http/messages.ts';
import { ORDERS_MESSAGES } from './modules/orders/http/messages.ts';
import { ordersRoutes } from './modules/orders/http/orders-routes.ts';
import { createPostgresOrders } from './modules/orders/infra/postgres-orders.ts';
import { createOrdersService, type OrdersService } from './modules/orders/index.ts';
import { CHECKOUT_MESSAGES } from './modules/checkout/http/messages.ts';
import { merchantRoutes as checkoutRoutes } from './modules/checkout/http/merchant-routes.ts';
import { storefrontCartRoutes } from './modules/checkout/http/storefront-cart-routes.ts';
import { checkoutPagesRoutes } from './modules/checkout/http/checkout-pages-routes.ts';
import { PAGES_MESSAGES } from './modules/checkout/http/pages-messages.ts';
import { createPostgresCheckout, postgresHoldData } from './modules/checkout/infra/postgres-checkout.ts';
import { createPostgresSessions } from './modules/checkout/infra/postgres-sessions.ts';
import { createCheckoutHold, createCheckoutPages, createCheckoutService, type CheckoutHold, type CheckoutPages, type StorefrontCheckout } from './modules/checkout/index.ts';
import { storefrontFormRoutes } from './modules/content/http/storefront-form-routes.ts';
import { createLogFormMailer } from './modules/content/infra/log-form-mailer.ts';
import { createPostgresContent } from './modules/content/infra/postgres-content.ts';
import { createContentService, type FormIntake } from './modules/content/index.ts';
import { storeRoutes } from './modules/stores/http/store-routes.ts';
import { STORES_MESSAGES } from './modules/stores/http/messages.ts';
import { createPostgresStores } from './modules/stores/infra/postgres-stores.ts';
import { createStoresService, type StoresService } from './modules/stores/index.ts';
import { createPreviewTokens } from './modules/themes/application/preview-token.ts';
import { createPageCache, createStorefront } from './modules/themes/application/storefront/index.ts';
import { storefrontRoutes } from './modules/themes/http/storefront-routes.ts';
import { createCartReader } from './storefront-cart.ts';
import { compatRoutes, merchantPage } from './modules/compat/http/routes.ts';
import { panelPage } from './modules/compat/http/panel-page.ts';
import { mediaOrigin, type UrlConfig } from './kernel/http/urls.ts';
import { createPostgresPreviewTokenStore } from './modules/themes/infra/postgres-preview-tokens.ts';
import { openStorefrontData } from './modules/themes/infra/data/open.ts';
import { openPostgresStorefrontWith } from './modules/themes/infra/data/postgres-storefront.ts';
import { CONTENT_SEEDS } from './modules/themes/infra/data/sample-data.ts';
import { createGateDeps } from './modules/themes/infra/gate/index.ts';
import { createRenderPool, type RenderPool } from './modules/themes/infra/render/index.ts';
import { createPostgresStorefrontPorts, createSampleMedia } from './modules/themes/infra/storefront/index.ts';
import { runGate } from './modules/themes/index.ts';
import { createJobTokenVerifier } from './modules/studio/application/jobs/token-verifier.ts';
import {
  DEFAULT_DENIED_TOOLS,
  createRelay,
  sharedAbortRegistry,
  type RelayConfig,
} from './modules/studio/application/relay/index.ts';
import {
  advisoryBrowser,
  createToolDoor,
  type GateRunner,
  type ToolAuditEntry,
  type ToolsConfig,
} from './modules/studio/application/tools/index.ts';
import { createImageUsage, usdToMicroUsd } from './modules/studio/application/usage/index.ts';
import type { CostCaps } from './modules/studio/domain/usage.ts';
import { relayRoutes } from './modules/studio/http/relay-routes.ts';
import { toolsRoutes } from './modules/studio/http/tools-routes.ts';
import { createPostgresJobStore } from './modules/studio/infra/jobs/postgres-job-store.ts';
import { createOpenRouterGateway } from './modules/studio/infra/relay/openrouter-gateway.ts';
import { createFalImageProvider } from './modules/studio/infra/tools/fal-image-provider.ts';
import { createPostgresImageCounter } from './modules/studio/infra/tools/postgres-image-counter.ts';
import { createPostgresStoreFacts } from './modules/studio/infra/tools/postgres-store-facts.ts';
import { createStorefrontStoreReader } from './modules/studio/infra/tools/storefront-store-reader.ts';
import { createPostgresReservationLock } from './modules/studio/infra/usage/postgres-reservation-lock.ts';
import { createPostgresUsage } from './modules/studio/infra/usage/postgres-usage-ledger.ts';
import { createPostgresUsageLimits } from './modules/studio/infra/usage/postgres-usage-limits.ts';

// The merchant page, copied from nobel unchanged (spec 13.1).
const WEB_ROOT = fileURLToPath(new URL('../apps/web/', import.meta.url));
const PANEL_ROOT = fileURLToPath(new URL('../apps/panel/dist/', import.meta.url));
const SAMPLE_MEDIA_ROOT = fileURLToPath(new URL('../themes/sample-media/', import.meta.url));

// The relay's and the tool door's limits (spec 12.5, 12.6).
const RELAY_LIMITS = { maxOutputTokens: 8192, maxContextTokens: 100_000, estimateMicroUsd: 10_000n };
const TOOLS_LIMITS: ToolsConfig = {
  maxImagesPerJob: 6,
  imageEstimateMicroUsd: 3000n,
  maxImageBytes: 2 * 1024 * 1024,
  imageTimeoutMs: 60_000,
};

/** One JSON line on stdout: what a log shipper reads. Never a token, a body or a customer's data. */
function logLine(event: string, fields: Readonly<Record<string, unknown>>): void {
  process.stdout.write(`${JSON.stringify({ at: new Date().toISOString(), event, ...fields })}\n`);
}

/** The route plugins of the kernel itself. Each module's plugins are added where the module is composed. */
const kernelRoutes: RoutePlugin = (routes) => {
  routes.get('/v1/health', { kind: 'public' }, () => ({ status: 'ok' }));
};

/** What the composition root has built by the time a module brings its own routes. */
export interface PlatformServices {
  readonly identity: Identity;
  readonly stores: StoresService;
  readonly db: Database;
  readonly clock: Clock;
}

/**
 * What a module that is composed elsewhere (the compat module) adds to the one
 * application server. Both are optional; the program runs without them.
 */
export interface ApplicationOptions {
  /** Called once, after identity and stores exist, to get more route plugins for the application server. */
  readonly extraPlugins?: (services: PlatformServices) => readonly RoutePlugin[];
  /** Message dictionaries for the codes those plugins raise. A code that two parts word differently is an error. */
  readonly extraMessages?: Readonly<Record<Language, Dictionary>>;
}

export interface Application {
  readonly listeners: RunningListeners;
  /** What orders call inside their order transaction to price the lines and hold the coupon (spec 10.2). */
  readonly checkoutHold: CheckoutHold;
  /** The orders use cases: checkout's page places the order, the worker expires them (the next wave wires both). */
  readonly orders: OrdersService;
  stop(): Promise<void>;
}

function quietFastify(): FastifyInstance {
  return Fastify({ logger: false });
}

/** The storefront's page cache holds this many bytes of rendered pages in memory (spec 11.6). */
const PAGE_CACHE_BYTES = 64 * 1024 * 1024;

function storefrontServer(config: AppConfig, db: Database, renderer: RenderPool, media: MediaService, forms: FormIntake, stores: StoresService, cart: StorefrontCheckout, pages: CheckoutPages): FastifyInstance {
  const ports = createPostgresStorefrontPorts(db);
  const previews = createPreviewTokens({ store: createPostgresPreviewTokenStore(db), clock: systemClock });
  const storefront = createStorefront({
    urls: config.urls,
    ...ports,
    previews,
    renderer,
    cart: createCartReader(cart),
    cache: createPageCache({ maxBytes: PAGE_CACHE_BYTES }),
    log: { error: (event, fields) => logLine(event, fields) },
  });
  // Behind the proxy the visitor's address is the one the proxy names: the form limit counts it (spec 9.5).
  const app = Fastify({ logger: false, ...(config.trustProxy === undefined ? {} : { trustProxy: [...config.trustProxy] }) });
  // The media host (media.<stores domain>) is answered first; every other host goes on to the storefront.
  // A store whose pages are not shown does not show its files (SEC-11): the stores module says what its status is.
  installMediaHost(app, { media, urls: config.urls, storeStatus: async (storeId) => (await stores.storefrontVisibility(storeId))?.status });
  // The two form actions of the theme's `{% form %}` tags: a static route here wins over the storefront's wildcard.
  void app.register(storefrontFormRoutes({ intake: forms, urls: config.urls }));
  // The cart's three actions and its JSON (spec 10.1): the forms of the theme's `{% form 'cart_add' %}` and `'cart_update'`.
  void app.register(storefrontCartRoutes({ checkout: cart, urls: config.urls }));
  // The checkout host's pages and the store host's `POST /checkout` that starts them (spec 10.2, 10.4): a host constraint keeps them off every other host.
  void app.register(checkoutPagesRoutes({ pages, urls: config.urls, messages: createMessageCatalog(mergeMessages(KERNEL_MESSAGES, CATALOG_MESSAGES, CHECKOUT_MESSAGES, ORDERS_MESSAGES, PAGES_MESSAGES)) }));
  void app.register(storefrontRoutes({ storefront, urls: config.urls, ...(config.sampleMedia ? { sampleMedia: createSampleMedia(SAMPLE_MEDIA_ROOT) } : {}) }));
  return app;
}

function microOf(usd: number): bigint {
  const value = usdToMicroUsd(usd);
  if (value === undefined) throw new Error('a cost cap is not a valid dollar amount');
  return value;
}

function capsOf(studio: StudioConfig): CostCaps {
  const micro = microOf;
  return { jobMicroUsd: micro(studio.capsUsd.job), accountMonthlyMicroUsd: micro(studio.capsUsd.accountMonthly), platformDailyMicroUsd: micro(studio.capsUsd.platformDaily) };
}

interface StudioListeners {
  readonly relay: FastifyInstance;
  readonly tools: FastifyInstance;
  close(): Promise<void>;
}

/** The relay and the tool door, built the way the studio tests build them, on the real stores. */
function studioServers(studio: StudioConfig, db: Database, renderer: RenderPool): StudioListeners {
  const jobs = createPostgresJobStore(db);
  const verifier = createJobTokenVerifier({ store: jobs, clock: systemClock });
  const usage = createPostgresUsage(db);
  const lockPool = new pg.Pool({ ...connectionConfig('arabfy_app'), max: 20 });
  lockPool.on('error', (error) => logLine('pool.error', { name: error.name }));
  const lock = createPostgresReservationLock(lockPool);
  const limits = createPostgresUsageLimits(db);
  const caps = capsOf(studio);

  const relayConfig: RelayConfig = { model: studio.openrouterModel, ...RELAY_LIMITS, deniedTools: DEFAULT_DENIED_TOOLS, caps };
  const relay = createRelay({
    verifier,
    provider: createOpenRouterGateway({ baseUrl: studio.openrouterBaseUrl, apiKey: studio.openrouterApiKey, connectTimeoutMs: 30_000 }),
    ledger: usage,
    counter: usage,
    lock,
    spend: usage,
    limits,
    defaults: caps,
    config: relayConfig,
    clock: systemClock,
    log: (line) => logLine('relay', { line }),
    aborts: sharedAbortRegistry,
  });
  const relayApp = quietFastify();
  void relayApp.register(relayRoutes({ relay }));

  // The tool door runs the gate's static and render checks only: the browser checks are the runner's (spec 12.5).
  const gate: GateRunner = (input) => runGate(input, createGateDeps({ renderer, browser: advisoryBrowser }));
  const facts = createPostgresStoreFacts(db);
  const store = createStorefrontStoreReader({
    openStore: (storeId) => openPostgresStorefrontWith({}, storeId, 'ar'),
    openSample: () => openStorefrontData({ kind: 'sample' }, 'ar'),
    hasProfile: (storeId) => facts.hasProfile(storeId),
    contentTypes: (storeId) => facts.contentTypes(storeId),
    sampleContentTypes: Object.keys(CONTENT_SEEDS),
  });
  const door = createToolDoor({
    gate,
    store,
    images: createImageUsage({ lock, ledger: usage, spend: usage, limits, defaults: caps, clock: systemClock }),
    provider: createFalImageProvider({ apiKey: studio.falApiKey }),
    counter: createPostgresImageCounter(db),
    config: TOOLS_LIMITS,
  });
  const toolsApp = quietFastify();
  void toolsApp.register(toolsRoutes({ verifier, door, audit: (entry: ToolAuditEntry) => logLine('tool', { ...entry }) }), { prefix: '/tools' });

  return { relay: relayApp, tools: toolsApp, close: () => lockPool.end() };
}

/** Identity and stores on Postgres, joined the one way they may be: stores asks identity whether an email is confirmed. */
function composePlatform(db: Database): PlatformServices {
  // The settings admit one transport, 'log', until the provider lands (m7): a new one makes this a switch.
  const mail = createLogMailSender(logLine);
  const identity = createPostgresIdentity({ db, mail });
  const stores = createStoresService({
    repository: createPostgresStores(db, systemClock),
    accountEmail: { emailConfirmed: (accountId) => identity.isEmailConfirmed(accountId) },
    clock: systemClock,
  });
  return { identity, stores, db, clock: systemClock };
}

/** What the catalog asks of the picture library: the store's own picture by id, with the address the storefront prints. */
function catalogMedia(repository: MediaRepository, urls: UrlConfig): MediaImages {
  return {
    async lookup(storeId, mediaId) {
      const found = await repository.find(storeId, mediaId);
      if (found === undefined) return { kind: 'none' };
      if (found.kind !== 'image' || found.width === undefined || found.height === undefined) return { kind: 'other' };
      return { kind: 'image', id: found.id, src: mediaUrl(urls, storeId, found), width: found.width, height: found.height };
    },
  };
}

export async function startApplication(config: AppConfig, options: ApplicationOptions = {}): Promise<Application> {
  const db = createDatabase();
  const renderer = createRenderPool();
  await renderer.ready();
  const services = composePlatform(db);
  // Form notices go to the log until the mail provider lands (m7), the same transport as the identity module's.
  const content = createContentService({ repository: createPostgresContent(db), mailer: createLogFormMailer(logLine), stores: { resolve: (subdomain) => db.resolveStore(subdomain) }, clock: systemClock });
  const mediaRepository = createPostgresMedia(db);
  const catalog = createCatalogService({ repository: createPostgresCatalog(db, systemClock), media: catalogMedia(mediaRepository, config.urls), clock: systemClock });
  // Checkout: the cart, coupons, zones and the pricing orders call on their own transaction (spec 10.1, 10.2).
  const checkout = createCheckoutService({ repository: createPostgresCheckout(db), stores: { resolve: (subdomain) => db.resolveStore(subdomain) }, clock: systemClock });
  // Orders take THIS hold into their order transaction (`priceAndHold` / `releaseHold`): it is returned in `Application`.
  const checkoutHold = createCheckoutHold({ data: postgresHoldData, clock: systemClock });
  // Orders (spec 10): the order transaction calls checkout's hold above on its own connection's transaction.
  // The shopper's checkout pages call `orders.placeOrder` and `orders.trackOrder`; the worker that calls `orders.expireDue` is a later wave.
  const orders = createOrdersService({ repository: createPostgresOrders(db, systemClock), checkout: checkoutHold, clock: systemClock });
  const pages = createCheckoutPages({ sessions: createPostgresSessions(db), stores: { resolve: (subdomain) => db.resolveStore(subdomain) }, orders, clock: systemClock });
  const media = createMediaService({
    repository: mediaRepository,
    blobs: createDiskBlobStore(config.mediaDir),
    images: createSharpImages(),
    derivatives: createDiskDerivatives(join(config.mediaDir, 'derived')),
    clock: systemClock,
  });

  const server: HttpServer = createHttpServer({
    // On the merchant surface every session is an ordinary account, whatever flag it carries.
    authenticator: services.identity.authenticator,
    storeActors: services.stores,
    audit: createPostgresAudit({ db, clock: systemClock }),
    ...(config.trustProxy === undefined ? {} : { trustProxy: config.trustProxy }),
    messages: createMessageCatalog(mergeMessages(KERNEL_MESSAGES, IDENTITY_MESSAGES, STORES_MESSAGES, CATALOG_MESSAGES, MEDIA_MESSAGES, CONTENT_MESSAGES, CHECKOUT_MESSAGES, ORDERS_MESSAGES, ...(options.extraMessages === undefined ? [] : [options.extraMessages]))),
    // Requests are logged by path only: a query string may carry a phone number or an address (spec 17).
    logger: { level: 'info', serializers: { req: (request) => ({ method: request.method, path: request.url.split('?')[0], id: request.id }) } },
  });
  const plugins = [kernelRoutes, identityRoutes({ identity: services.identity }), storeRoutes({ stores: services.stores }), catalogRoutes({ catalog }), mediaRoutes({ media, urls: config.urls }), contentRoutes({ content }), checkoutRoutes({ checkout }), ordersRoutes({ orders }),
    // The merchant page and the /api routes it calls (spec 13).
    compatRoutes({ identity: services.identity, stores: services.stores, clock: services.clock, urls: config.urls }),
    merchantPage({ webRoot: WEB_ROOT }),
    // The store panel (spec 13.4), built by `pnpm build:panel` before the server starts.
    panelPage({ distRoot: PANEL_ROOT, mediaOrigin: mediaOrigin(config.urls) }),
    ...(options.extraPlugins?.(services) ?? []),
  ];
  // Uploads arrive as raw bytes: the parser is in place before any route is.
  installMediaBody(server.app);
  for (const plugin of plugins) await server.register(plugin);
  await server.ready();

  const studio = config.studio === undefined ? undefined : studioServers(config.studio, db, renderer);
  const apps: Readonly<Record<string, FastifyInstance | undefined>> = {
    app: server.app,
    storefront: storefrontServer(config, db, renderer, media, content, services.stores, checkout, pages),
    relay: studio?.relay,
    tools: studio?.tools,
  };
  const listeners = await listenAll(
    listenerPlans(config).flatMap((plan) => {
      const app = apps[plan.name];
      return app === undefined ? [] : [{ plan, app }];
    }),
    config,
  ).catch(async (error: unknown) => {
    await Promise.allSettled([renderer.close(), studio?.close(), db.close()]);
    throw error;
  });
  for (const bound of listeners.addresses()) logLine('listening', { ...bound });

  return {
    listeners,
    checkoutHold,
    orders,
    async stop() {
      await listeners.close();
      await Promise.allSettled([renderer.close(), studio?.close(), db.close()]);
    },
  };
}

async function main(): Promise<void> {
  // The handlers are in place before anything starts: a signal during start-up must stop the
  // program the orderly way, not by the default kill.
  const starting = startApplication(loadConfig(process.env));
  let stopping = false;
  const shutdown = (signal: string): void => {
    if (stopping) return;
    stopping = true;
    logLine('stopping', { signal });
    starting
      .then((app) => app.stop())
      .then(
        () => process.exit(0),
        (error: unknown) => {
          logLine('stop.failed', { error: error instanceof Error ? error.name : 'unknown' });
          process.exit(1);
        },
      );
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  await starting;
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    logLine('start.failed', { error: error instanceof Error ? error.message : 'unknown' });
    process.exit(1);
  });
}
