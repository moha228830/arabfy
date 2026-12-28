// The composition root (spec 5): the only file that knows every module's
// infrastructure. It reads the settings, opens the database, builds the servers,
// hands each module's routes to the one application server, opens the listeners
// under the binding rule (spec 12.3) and closes everything on SIGTERM. The builders
// it calls are in src/compose/.
//
// Four listeners, two roles:
//   core      app (/v1, /api)   the application server: every declared route lives here
//             storefront        the stores' host: store pages and theme files
//   workshop  relay             the model relay, behind a job token
//             tools             the tool door, behind a job token
// Only the relay and the tool door bind the workshop address; no listener binds a wildcard.
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { loadConfig, refuseOwnerCredentials, type AppConfig } from './config.ts';
import { healthRoutes } from './kernel/http/health.ts';
import { createDrain, createShutdown } from './compose/shutdown.ts';
import { createMediaStorage } from './compose/media-storage.ts';
import { composeBackground, type BackgroundIntervals } from './compose/background.ts';
import { composeOperations } from './compose/operations.ts';
import { checkFeatures, messagesOf, routesOf, storefrontOf, type Feature } from './compose/feature.ts';
import { composeMail } from './compose/mail.ts';
import { createPostgresIdempotency } from './kernel/http/postgres-idempotency.ts';
import { composeObservability } from './compose/observability.ts';
import { composeApps } from './compose/apps.ts';
import { SHIPPING_APPS } from './apps/catalogue.ts';
import { composePayments } from './compose/payments.ts';
import { installInboundBody } from './modules/apps/http/routes.ts';
import { installNotificationBody } from './modules/payments/http/notify-routes.ts';
import type { PaymentProvider } from './modules/payments/index.ts';
import { composePanelHome } from './compose/panel-home.ts';
import { composeThemeEditor } from './compose/theme-editor.ts';
import { THEME_EDITOR_MESSAGES } from './modules/themes/http/theme-editor-messages.ts';
import { catalogMedia, composePlatform, type PlatformServices } from './compose/platform.ts';
import { logLine } from './compose/log.ts';
import { APP_IP_RULES, fairUseOf } from './compose/fair-use.ts';
import { storefrontServer } from './compose/storefront.ts';
import { installIndexing } from './kernel/http/indexing.ts';
import { installRouteLimits } from './kernel/http/route-limits.ts';
import { systemClock } from './kernel/clock.ts';
import type { GuardedFetch } from './kernel/http/fetch-guard.ts';
import { createDatabase, type Tx } from './kernel/db/index.ts';
import { createPostgresAudit } from './kernel/http/postgres-audit.ts';
import { listenAll, type RunningListeners } from './kernel/http/listen.ts';
import { mergeMessages } from './kernel/http/merge-messages.ts';
import { KERNEL_MESSAGES, createMessageCatalog, type Dictionary, type Language } from './kernel/http/messages.ts';
import type { DeclaredRoute, RoutePlugin } from './kernel/http/routes.ts';
import { createHttpServer, type HttpServer } from './kernel/http/server.ts';
import { listenerPlans, runsJobs } from './config.ts';
import { CATALOG_MESSAGES } from './modules/catalog/http/messages.ts';
import { catalogRoutes } from './modules/catalog/http/catalog-routes.ts';
import { createPostgresCatalog } from './modules/catalog/infra/postgres-catalog.ts';
import { createCatalogService } from './modules/catalog/index.ts';
import { identityRoutes } from './modules/identity/http/account-routes.ts';
import { IDENTITY_MESSAGES } from './modules/identity/http/messages.ts';
import { installMediaBody } from './modules/media/http/body.ts';
import { MEDIA_MESSAGES } from './modules/media/http/messages.ts';
import { mediaRoutes } from './modules/media/http/media-routes.ts';
import { createSharpImages } from './modules/media/infra/sharp-images.ts';
import { createPostgresMedia } from './modules/media/infra/postgres-media.ts';
import { createMediaService } from './modules/media/index.ts';
import { contentRoutes } from './modules/content/http/content-routes.ts';
import { CONTENT_MESSAGES } from './modules/content/http/messages.ts';
import { ORDERS_MESSAGES } from './modules/orders/http/messages.ts';
import { ordersRoutes } from './modules/orders/http/orders-routes.ts';
import { createPostgresOrders } from './modules/orders/infra/postgres-orders.ts';
import { createOrdersService, type OrdersService } from './modules/orders/index.ts';
import { CHECKOUT_MESSAGES } from './modules/checkout/http/messages.ts';
import { merchantRoutes as checkoutRoutes } from './modules/checkout/http/merchant-routes.ts';
import { shippingRoutes } from './modules/checkout/http/shipping-routes.ts';
import { shipmentRoutes } from './modules/orders/http/shipment-routes.ts';
import { createPostgresCheckout, postgresHoldData } from './modules/checkout/infra/postgres-checkout.ts';
import { recordMarketingConsent } from './modules/customers/infra/consent-sql.ts';
import { createPostgresSessions } from './modules/checkout/infra/postgres-sessions.ts';
import { composeEngagement } from './compose/engagement.ts';
import { composeCustomers } from './compose/customers.ts';
import { composeTax } from './compose/tax.ts';
import { composeReports } from './compose/reports.ts';
import { composeDevelopers } from './compose/developers.ts';
import { checkoutTenders, codeAttempts, composeRewards } from './compose/rewards.ts';
import { composeMessaging, messageFactsOf } from './compose/messaging.ts';
import { composeTraffic } from './compose/traffic.ts';
import { createCheckoutHold, createCheckoutPages, createCheckoutService, type CheckoutHold } from './modules/checkout/index.ts';
import { createPostgresContent } from './modules/content/infra/postgres-content.ts';
import { createContentService } from './modules/content/index.ts';
import { storeRoutes } from './modules/stores/http/store-routes.ts';
import { STORES_MESSAGES } from './modules/stores/http/messages.ts';
import { compatRoutes, installAttachmentBody, merchantPage, platformNotFound, previewFrameSource, starterPreviews, STREAM_TIMINGS } from './modules/compat/http/routes.ts';
import { installServiceUploadBody } from './modules/compat/http/start-routes.ts';
import { panelPage } from './modules/compat/http/panel-page.ts';
import { mediaOrigin } from './kernel/http/urls.ts';
import { composeStudio, type StudioOptions } from './compose/studio-app.ts';
import { createGateRenderPool, createRenderPool } from './modules/themes/infra/render/index.ts';
import { createPostgresLiveSnapshots } from './modules/themes/infra/postgres-live-snapshots.ts';
import { loadPresets } from './modules/themes/infra/presets/folder-presets.ts';
import { THEMES_DIR } from './modules/themes/infra/starters/folder-catalog.ts';
import { createPlatformFonts, PLATFORM_FONTS_DIR } from './modules/themes/infra/fonts/platform-fonts.ts';

export type { PlatformServices } from './compose/platform.ts';

/** The listeners shoppers and merchants reach; the others are the workshops' doors. */
const PUBLIC_LISTENERS = ['app', 'storefront'] as const;

// The merchant page, copied from nobel unchanged (spec 13.1).
const WEB_ROOT = fileURLToPath(new URL('../apps/web/', import.meta.url));
/** The pictures of the ready themes' cards, made by tools/themes/make-previews.ts. */
const PREVIEWS_ROOT = fileURLToPath(new URL('../themes/_previews/', import.meta.url));
const PANEL_ROOT = fileURLToPath(new URL('../apps/panel/dist/', import.meta.url));
/** The route plugins of the kernel itself. Each module's plugins are added where the module is composed. */
const kernelRoutes: RoutePlugin = (routes) => {
  routes.get('/v1/health', { kind: 'public' }, () => ({ status: 'ok' }));
};

/**
 * What a module that is composed elsewhere (the compat module) adds to the one
 * application server. Both are optional; the program runs without them.
 */
export interface ApplicationOptions {
  /** Called once, after identity and stores exist, to get more route plugins for the application server. */
  readonly extraPlugins?: (services: PlatformServices) => readonly RoutePlugin[];
  /** Message dictionaries for the codes those plugins raise. A code that two parts word differently is an error. */
  readonly extraMessages?: Readonly<Record<Language, Dictionary>>;
  /** Stand-ins for the studio's engine, workshop, browser and extraction, for a test; the program refuses them in production. */
  readonly studio?: StudioOptions;
  /** How often the outbox dispatcher, the notifications worker and the retention pass run; a test gives short waits. */
  readonly background?: Partial<BackgroundIntervals>;
  /** Card gateways, beyond the built-in providers. The program passes none until a gateway is installed (m20); a test gives a fake. */
  readonly paymentGateways?: readonly PaymentProvider[];
  /** How long a shopper has to pay before the hold on the stock ends (spec 18.3); the default is thirty minutes. */
  readonly paymentHoldMinutes?: number;
  /** The fetch the apps reach a provider's server with (spec 18.4). The program uses the guarded one; a test gives the stand-in of the provider. */
  readonly appsFetch?: GuardedFetch;
  /** What sends the webhook deliveries (spec 18.12); a test gives one that reaches its own receiver. */
  readonly webhooksFetch?: GuardedFetch;
}

export interface Application {
  readonly listeners: RunningListeners;
  /** What orders call inside their order transaction to price the lines and hold the coupon (spec 10.2). */
  readonly checkoutHold: CheckoutHold<Tx>;
  /** The orders use cases: checkout's page places the order, the worker expires them (the next wave wires both). */
  readonly orders: OrdersService;
  /** Every route the application server declares, in registration order: what a route-coverage test compares. */
  routes(): readonly DeclaredRoute[];
  /** From now on `/readyz` answers 503, so the balancer stops sending requests; nothing is closed yet. */
  beginDrain(): void;
  /** Lets the requests in flight finish, closes the public listeners, halts the jobs, then closes the doors and the pools. */
  stop(): Promise<void>;
}

export async function startApplication(config: AppConfig, options: ApplicationOptions = {}): Promise<Application> {
  const observe = composeObservability(config);
  const db = createDatabase({ instance: config.instance }, observe.metrics.pools);
  observe.readDatabase(db, systemClock);
  const drain = createDrain();
  const renderer = createRenderPool();
  // The theme gate renders with a pool of its own and a gate's time limits: a busy server must not fail a valid save, nor a long gate render hold a shopper's page up.
  const gateRenderer = createGateRenderPool();
  await Promise.all([renderer.ready(), gateRenderer.ready()]);
  const mail = composeMail(config.mail, logLine, observe.providers);
  const services = composePlatform(db, mail.confirmations, config.secrets);
  // Form notices leave by the same transport as the identity module's and the notifications' (MAIL_TRANSPORT, compose/mail.ts).
  const content = createContentService({ repository: createPostgresContent(db), mailer: mail.forms, stores: { resolve: (subdomain) => db.resolveStore(subdomain) }, clock: systemClock });
  const mediaRepository = createPostgresMedia(db);
  const catalog = createCatalogService({ repository: createPostgresCatalog(db, systemClock), media: catalogMedia(mediaRepository, config.urls), clock: systemClock });
  // Checkout: the cart, coupons, zones and the pricing orders call on their own transaction (spec 10.1, 10.2).
  const checkout = createCheckoutService({ repository: createPostgresCheckout(db), stores: { resolve: (subdomain) => db.resolveStore(subdomain) }, clock: systemClock });
  // Orders take THIS hold into their order transaction (`priceAndHold` / `releaseHold`): it is returned in `Application`.
  const checkoutHold = createCheckoutHold({ data: postgresHoldData, clock: systemClock, tenders: checkoutTenders });
  // Orders (spec 10): the order transaction calls checkout's hold above on its own connection's transaction.
  // The shopper's checkout pages call `orders.placeOrder` and `orders.trackOrder`; the worker that calls `orders.expireDue` is in compose/background.ts.
  // The carrier apps are composed first: the orders service asks them for a store's carrier, and is bound to them after it exists (spec 18.7.1).
  const appsFramework = composeApps({ db, clock: systemClock, urls: config.urls, providers: observe.providers, keyring: config.secrets, fetch: options.appsFetch });
  const orders = createOrdersService({ repository: createPostgresOrders(db, checkoutHold, systemClock), clock: systemClock, carriers: appsFramework.carriers });
  appsFramework.bindOrders(orders);
  const customers = composeCustomers({ db, clock: systemClock });
  const tax = composeTax({ db, clock: systemClock, apps: appsFramework });
  const traffic = composeTraffic({ db, clock: systemClock });
  const payments = composePayments({ db, checkoutHold, clock: systemClock, gateways: options.paymentGateways, holdMinutes: options.paymentHoldMinutes, storeProviders: appsFramework.storeProviders, inbound: appsFramework.inbound });
  appsFramework.bindPayments(payments.payments);
  const pages = createCheckoutPages({ sessions: createPostgresSessions(db, recordMarketingConsent, checkoutTenders), stores: { resolve: (subdomain) => db.resolveStore(subdomain) }, orders, clock: systemClock, codeAttempts: codeAttempts(fairUseOf(db).counter) });
  const rewards = composeRewards({ db, clock: systemClock, urls: config.urls, keyring: config.secrets, mail: mail.gifts });
  // What a running build has pulled from its workshop: the runner writes it, the storefront shows it on the preview address only (spec 11.8).
  // It lives in a table, so any instance may build and any may show it (SCL-7).
  const live = createPostgresLiveSnapshots({ db });
  // What runs on timers once the doors are open: the outbox dispatcher and its consumers, the mail worker, the expiry of
  // orders nobody answered, the sweep of idle carts, retention. The features' jobs are in their own files (compose/feature.ts).
  // The answers of requests that carried an Idempotency-Key (SCL-16); the background sweeps what has expired.
  const idempotency = createPostgresIdempotency({ db, clock: systemClock });
  const mediaStorage = createMediaStorage(config.media);
  const reports = composeReports({ db, clock: systemClock, files: mediaStorage.blobs, mismatch: () => observe.metrics.reportsMismatch() });
  const developers = composeDevelopers({ db, clock: systemClock, keyring: config.secrets, orders, catalog, fetch: options.webhooksFetch });
  const engagement = composeEngagement({ db, clock: systemClock, urls: config.urls, media: () => media, mail: mail.marketing, payments: payments.payments, emailOf: async (actor) => (await services.identity.emailsOf([actor.id])).get(actor.id) });
  const messaging = composeMessaging({ db, clock: systemClock, urls: config.urls, apps: appsFramework.apps, orders, customers: customers.customers, reviewLink: (storeId, subdomain, orderId) => engagement.reviews.linkFor(storeId, subdomain, orderId) });
  appsFramework.bindMessageFacts(messageFactsOf(messaging));
  // Every feature of the platform (compose/feature.ts): their routes, words, consumers, jobs and storefront parts. The
  // order is the order of an order page's sections (a gift card, the review link, the offer).
  const features: Feature[] = [
    customers.feature,
    ...tax.features,
    reports.feature,
    traffic,
    developers.feature,
    ...rewards.features,
    ...engagement.features,
    ...messaging.features,
    { id: 'apps', routes: appsFramework.plugins, messages: appsFramework.messages },
    { id: 'payments', routes: payments.plugins, messages: payments.messages },
  ];
  const background = composeBackground({ config, db, clock: systemClock, features, idempotency, stores: services.stores, orders, tracking: { apps: SHIPPING_APPS.filter((a) => a.manifest.push === false).map((a) => a.manifest.id), sweep: (sweepOptions) => orders.sweepTracking(sweepOptions) }, payments: payments.payments, apps: appsFramework.apps, checkout, live, intervals: options.background, jobRun: observe.metrics.jobRun, providers: observe.providers });
  const operations = composeOperations({ config, db, services, background });
  // Operations need the background (the notifications' service): they join the list after it, with routes and words only.
  features.push(...operations.features);
  checkFeatures(features);
  const media = createMediaService({
    repository: mediaRepository,
    ...mediaStorage,
    images: createSharpImages(),
    clock: systemClock,
  });

  // The presets are read and checked once, here: a broken one stops the start, never a render.
  const presets = await loadPresets({ themesDir: THEMES_DIR });
  // The studio exists only when its keys are given: the worker, the ready themes' start, the attached files, the relay and the tool door.
  const studio =
    config.studio === undefined
      ? undefined
      : composeStudio({ config, studio: config.studio, db, renderer: gateRenderer, catalog, content, media, authenticator: services.identity.authenticator, options: options.studio, funnel: background.funnel, live, presets, telemetry: observe.telemetry, providers: observe.providers });

  const server: HttpServer = createHttpServer({
    // On the merchant surface every session is an ordinary account, whatever flag it carries; the admin module adds only
    // the entry token of a platform admin inside a store (30 minutes, audited) and the admin host's cookie guard.
    ...operations.server,
    audit: createPostgresAudit({ db, clock: systemClock }),
    idempotency,
    ...(config.trustProxy === undefined ? {} : { trustProxy: config.trustProxy }),
    // An unknown path on the platform host is a page, as /support is; the API and the other hosts keep the problem.
    notFoundPage: platformNotFound(config.urls),
    telemetry: observe.telemetry,
    apiKeys: { keys: developers.keys, counter: fairUseOf(db).counter },
    messages: createMessageCatalog(mergeMessages(KERNEL_MESSAGES, IDENTITY_MESSAGES, STORES_MESSAGES, CATALOG_MESSAGES, MEDIA_MESSAGES, CONTENT_MESSAGES, CHECKOUT_MESSAGES, ORDERS_MESSAGES, THEME_EDITOR_MESSAGES, ...messagesOf(features), ...(options.extraMessages === undefined ? [] : [options.extraMessages]))),
    // Requests are logged by path only: a query string may carry a phone number or an address (spec 17).
    logger: { level: 'info', serializers: { req: (request) => ({ method: request.method, path: request.url.split('?')[0], id: request.id }) } },
  });
  // At most so many sign-ins, registrations and recoveries a minute from one address (spec 16), before any body is read.
  installIndexing(server.app, { indexing: config.indexing, urls: config.urls });
  installRouteLimits(server.app, { counter: fairUseOf(db).counter, rules: APP_IP_RULES });
  const plugins = [kernelRoutes, healthRoutes({ db, clock: systemClock, drain }), identityRoutes({ identity: services.identity }), storeRoutes({ stores: services.stores }), catalogRoutes({ catalog }), mediaRoutes({ media, urls: config.urls }), contentRoutes({ content }), checkoutRoutes({ checkout }), shippingRoutes({ checkout }), ordersRoutes({ orders }), shipmentRoutes({ orders }), ...routesOf(features), ...composePanelHome({ db, stores: services.stores, urls: config.urls, clock: services.clock }), ...composeThemeEditor({ db, urls: config.urls, clock: services.clock, catalog, content, emailsOf: (ids) => services.identity.emailsOf(ids), presets, ...(studio === undefined ? {} : { draft: studio.editorDraft, heads: studio.editorDraft }) }),
    // The merchant page and the /api routes it calls (spec 13).
    compatRoutes({ identity: services.identity, stores: services.stores, clock: services.clock, urls: config.urls, ...(studio === undefined ? {} : { studio: studio.studio }) }, STREAM_TIMINGS, studio?.start),
    // `'self'`: the frame a ready theme's «معاينة» opens is a page of this host (its card picture).
    merchantPage({ webRoot: WEB_ROOT, urls: config.urls, frameSources: [previewFrameSource(config.urls), "'self'"], platformFonts: createPlatformFonts({ dir: PLATFORM_FONTS_DIR }) }),
    starterPreviews({ dir: PREVIEWS_ROOT, ids: presets.list().map((preset) => preset.id) }),
    // The store panel (spec 13.4), built by `pnpm build:panel` before the server starts.
    panelPage({ distRoot: PANEL_ROOT, mediaOrigin: mediaOrigin(config.urls), previewFrameSource: previewFrameSource(config.urls) }),
    ...(options.extraPlugins?.(services) ?? []),
  ];
  // Uploads arrive as raw bytes: the parser is in place before any route is.
  installMediaBody(server.app);
  installNotificationBody(server.app);
  installInboundBody(server.app);
  installAttachmentBody(server.app);
  installServiceUploadBody(server.app);
  for (const plugin of plugins) await server.register(plugin);
  await server.ready();

  const apps: Readonly<Record<string, FastifyInstance | undefined>> = {
    app: server.app,
    storefront: storefrontServer({ config, db, renderer, media, forms: content, stores: services.stores, cart: checkout, pages, policies: operations.policyPages, live, watch: { telemetry: observe.telemetry, pageCache: observe.metrics.pageCache, idempotency }, parts: storefrontOf(features) }),
    metrics: config.ports.metrics === undefined ? undefined : observe.metricsServer(),
    relay: studio?.relay,
    tools: studio?.tools,
    'workshop-gateway': studio?.gateway,
  };
  const listeners = await listenAll(
    listenerPlans(config).flatMap((plan) => {
      const app = apps[plan.name];
      return app === undefined ? [] : [{ plan, app }];
    }),
    config,
  ).catch(async (error: unknown) => {
    await Promise.allSettled([studio?.close(), renderer.close(), gateRenderer.close(), db.close()]);
    throw error;
  });
  for (const bound of listeners.addresses()) logLine('listening', { ...bound });
  // The worker takes jobs only now that the doors it builds through are open.
  // A `web` process serves and runs no job: the studio's worker and every timer wait for a `worker` (or `all`).
  if (runsJobs(config.role)) await studio?.begin();
  background.begin();

  return {
    listeners,
    checkoutHold,
    orders,
    routes: () => server.routes(),
    beginDrain: () => drain.begin(),
    async stop() {
      drain.begin();
      // The requests in flight finish first; the workshop doors stay open while the jobs running finish or end.
      await listeners.close(PUBLIC_LISTENERS);
      await studio?.halt();
      await background.halt();
      await listeners.close();
      await fairUseOf(db).stop();
      await Promise.allSettled([studio?.close(), renderer.close(), gateRenderer.close(), db.close()]);
    },
  };
}

async function main(): Promise<void> {
  refuseOwnerCredentials(process.env);
  const config = loadConfig(process.env);
  // The handlers are in place before anything starts: a signal during start-up must stop the
  // program the orderly way, not by the default kill.
  const starting = startApplication(config);
  const shutdown = createShutdown({ app: starting, drainMs: config.drainMs, forceExitMs: config.forceExitMs, exit: (code) => process.exit(code), log: logLine });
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
