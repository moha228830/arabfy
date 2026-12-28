// The storefront's listener: the stores' host (spec 11): store pages, theme files, the media host,
// the shopper's forms, cart and checkout pages, and the platform's own fonts.
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import type { AppConfig } from '../config.ts';
import { systemClock } from '../kernel/clock.ts';
import type { Database } from '../kernel/db/index.ts';
import { buildServer } from '../kernel/http/build-server.ts';
import type { RequestTelemetry } from '../kernel/http/request-telemetry.ts';
import { mergeMessages } from '../kernel/http/merge-messages.ts';
import { installRouteLimits } from '../kernel/http/route-limits.ts';
import { installIdempotency, type IdempotencyStore } from '../kernel/http/idempotency.ts';
import { storefrontKeepsCookieAnswers, storefrontKeepsOwnKey, storefrontRefusal, storefrontScope } from '../kernel/http/storefront-idempotency.ts';
import { installIndexing } from '../kernel/http/indexing.ts';
import { installSharedCacheGuard } from '../kernel/http/shared-cache.ts';
import { KERNEL_MESSAGES, createMessageCatalog } from '../kernel/http/messages.ts';
import { CATALOG_MESSAGES } from '../modules/catalog/http/messages.ts';
import { CHECKOUT_MESSAGES } from '../modules/checkout/http/messages.ts';
import { checkoutPagesRoutes } from '../modules/checkout/http/checkout-pages-routes.ts';
import { PAGES_MESSAGES } from '../modules/checkout/http/pages-messages.ts';
import { storefrontCartRoutes } from '../modules/checkout/http/storefront-cart-routes.ts';
import type { PageEndSlot } from '../modules/checkout/http/page-end.ts';
import type { OrderExtras } from '../modules/checkout/http/tracking-routes.ts';
import type { CheckoutPages, StorefrontCheckout } from '../modules/checkout/index.ts';
import { storefrontFormRoutes } from '../modules/content/http/storefront-form-routes.ts';
import type { FormIntake } from '../modules/content/index.ts';
import { installMediaHost } from '../modules/media/http/media-host.ts';
import type { MediaService } from '../modules/media/index.ts';
import { ORDERS_MESSAGES } from '../modules/orders/http/messages.ts';
import type { StoresService } from '../modules/stores/index.ts';
import { createPreviewTokens } from '../modules/themes/application/preview-token.ts';
import { previewBarHtml } from '../modules/themes/application/storefront/preview-bar.ts';
import { createPageCache, createStorefront, type LiveSnapshotReader, type PolicyPageSource } from '../modules/themes/application/storefront/index.ts';
import { storefrontRoutes } from '../modules/themes/http/storefront-routes.ts';
import { createPlatformFonts, PLATFORM_FONTS_DIR } from '../modules/themes/infra/fonts/platform-fonts.ts';
import { createPostgresPreviewTokenStore } from '../modules/themes/infra/postgres-preview-tokens.ts';
import type { RenderPool } from '../modules/themes/infra/render/index.ts';
import { createPostgresStorefrontPorts, createSampleMedia } from '../modules/themes/infra/storefront/index.ts';
import { createCartReader } from '../storefront-cart.ts';
import { fairUseOf, storeAdmission, storefrontRefusalPage, STOREFRONT_IP_RULES } from './fair-use.ts';
import { logLine } from './log.ts';
import type { StorefrontParts } from './feature.ts';
import { createHotPath } from '../modules/themes/application/storefront/hot-path.ts';

const SAMPLE_MEDIA_ROOT = fileURLToPath(new URL('../../themes/sample-media/', import.meta.url));
/** The storefront's page cache holds this many bytes of rendered pages in memory (spec 11.6). */
const PAGE_CACHE_BYTES = 64 * 1024 * 1024;

/** What the storefront reports (spec 18.1): its requests, and whether the page cache had the page asked for; and where it keeps the answers of requests that carry an Idempotency-Key (SCL-16). */
export interface StorefrontWatch {
  readonly idempotency: IdempotencyStore;
  readonly telemetry: RequestTelemetry;
  readonly pageCache: (result: 'hit' | 'miss') => void;
}

/** What the stores' listener is built from: the platform's own services, and every feature's storefront parts (compose/feature.ts). */
export interface StorefrontInput {
  readonly config: AppConfig;
  readonly db: Database;
  readonly renderer: RenderPool;
  readonly media: MediaService;
  readonly forms: FormIntake;
  readonly stores: StoresService;
  readonly cart: StorefrontCheckout;
  readonly pages: CheckoutPages;
  readonly policies?: PolicyPageSource | undefined;
  readonly live?: LiveSnapshotReader | undefined;
  readonly watch?: StorefrontWatch | undefined;
  readonly parts?: readonly StorefrontParts[] | undefined;
}

/** The one part of a kind that only one feature may give; two are a wiring mistake, refused at start. */
function onlyOne<K extends 'beacon' | 'themePixels' | 'cartPoints'>(parts: readonly StorefrontParts[], key: K): StorefrontParts[K] | undefined {
  const given = parts.filter((part) => part[key] !== undefined);
  if (given.length > 1) throw new Error(`two features give the storefront's ${key}`);
  return given[0]?.[key];
}

/** Every feature's section of an order's page, joined in the list's order. */
function orderSections(parts: readonly StorefrontParts[]): OrderExtras | undefined {
  const sources = parts.flatMap((part) => (part.orderSection === undefined ? [] : [part.orderSection]));
  return sources.length === 0 ? undefined : async (visit) => (await Promise.all(sources.map((source) => source(visit)))).join('');
}

/** Every feature's end of a checkout-host page: the HTML joined, the frame sources together. */
function pageEnds(parts: readonly StorefrontParts[]): PageEndSlot | undefined {
  const slots = parts.flatMap((part) => (part.pageEnd === undefined ? [] : [part.pageEnd]));
  if (slots.length === 0) return undefined;
  return async (facts) => {
    const ends = (await Promise.all(slots.map((slot) => slot(facts)))).filter((end) => end !== undefined);
    return ends.length === 0 ? undefined : { html: ends.map((end) => end.html).join(''), frameSources: ends.flatMap((end) => end.frameSources) };
  };
}

export function storefrontServer(given: StorefrontInput): FastifyInstance {
  const { config, db, renderer, media, forms, stores, cart, pages, policies, live, watch } = given;
  const parts = given.parts ?? [];
  const beacon = onlyOne(parts, 'beacon');
  const themePixels = onlyOne(parts, 'themePixels');
  const ports = createPostgresStorefrontPorts(db);
  const previews = createPreviewTokens({ store: createPostgresPreviewTokenStore(db), clock: systemClock });
  const fair = fairUseOf(db).counter;
  const storefront = createStorefront({
    urls: config.urls,
    admission: storeAdmission(fair, config.fairUse.storeRendersPerSecond),
    ...ports,
    previews,
    renderer,
    cart: createCartReader(cart, onlyOne(parts, 'cartPoints')),
    ...(policies === undefined ? {} : { policies }),
    ...(live === undefined ? {} : { live }),
    cache: createPageCache({ maxBytes: PAGE_CACHE_BYTES }),
    ...(watch === undefined ? {} : { onPageCache: watch.pageCache }),
    log: { error: (event, fields) => logLine(event, fields) },
    ...(beacon === undefined ? {} : { beacon }),
    ...(themePixels === undefined ? {} : { pixels: themePixels }),
  });
  // Behind the proxy the visitor's address is the one the proxy names: the form limit counts it (spec 9.5).
  const app = buildServer({ listener: 'storefront', ...(config.trustProxy === undefined ? {} : { trustProxy: config.trustProxy }), ...(watch === undefined ? {} : { telemetry: watch.telemetry }) });
  // What a shared cache in front of the stores may keep (SCL-2): a response with a cookie, or none that says, is private. Before any plugin: its hook runs first.
  installSharedCacheGuard(app);
  // A retried cart change or form gets the first answer (SCL-16); the checkout page keeps its own order key.
  if (watch !== undefined) installIdempotency(app, { store: watch.idempotency, scope: storefrontScope, skip: storefrontKeepsOwnKey, keepsCookieAnswers: storefrontKeepsCookieAnswers, refuse: storefrontRefusal, warn: (_request, event, error) => logLine(event, { error: error instanceof Error ? error.name : 'unknown' }) });
  installIndexing(app, { indexing: config.indexing, urls: config.urls });
  // The per-address caps on search, the cart, the checkout, tracking and the forms (spec 16), before any body is read.
  // A browser is answered with a page in its language, as every other refusal of the store is; a script, with data.
  installRouteLimits(app, { counter: fair, rules: STOREFRONT_IP_RULES, page: storefrontRefusalPage(config.urls) });
  // The media host (media.<stores domain>) is answered first; every other host goes on to the storefront.
  // A store whose pages are not shown does not show its files (SEC-11): the stores module says what its status is.
  installMediaHost(app, { media, urls: config.urls, storeStatus: async (storeId) => (await stores.storefrontVisibility(storeId))?.status });
  // The features' hooks and doors (the visit count, the affiliate link, the pixels): before the routes, so their hooks see them.
  // A host's store is remembered for a few seconds, as the storefront remembers it, so a beacon costs one write.
  const hot = createHotPath({ stores: ports.stores, revisions: ports.revisions }).stores;
  for (const part of parts) part.install?.(app, { stores: hot, urls: config.urls });
  // The two form actions of the theme's `{% form %}` tags: a static route here wins over the storefront's wildcard.
  void app.register(storefrontFormRoutes({ intake: forms, urls: config.urls }));
  // The cart's three actions and its JSON (spec 10.1): the forms of the theme's `{% form 'cart_add' %}` and `'cart_update'`.
  void app.register(storefrontCartRoutes({ checkout: cart, urls: config.urls }));
  // The notice that refuses a checkout from a preview carries the engine's preview bar (EDT-11); a store that cannot be read for the moment leaves the bar off, never the notice.
  const previewBar = async (input: { readonly subdomain: string; readonly language: 'ar' | 'en' }): Promise<string | undefined> => {
    const store = await ports.stores.resolve(input.subdomain).catch(() => undefined);
    return store === undefined ? undefined : previewBarHtml({ urls: config.urls, storeId: store.id, locale: input.language });
  };
  // The checkout host's pages and the store host's `POST /checkout` that starts them (spec 10.2, 10.4): a host constraint keeps them off every other host.
  // The features' sections of an order's page (a gift card, the review link, the offer) and the end of every checkout-host page (the pixels' frame).
  const sections = orderSections(parts);
  const ends = pageEnds(parts);
  const pageMessages = parts.flatMap((part) => (part.pageMessages === undefined ? [] : [part.pageMessages]));
  void app.register(checkoutPagesRoutes({ pages, urls: config.urls, platformFonts: createPlatformFonts({ dir: PLATFORM_FONTS_DIR }), messages: createMessageCatalog(mergeMessages(KERNEL_MESSAGES, CATALOG_MESSAGES, CHECKOUT_MESSAGES, ORDERS_MESSAGES, PAGES_MESSAGES, ...pageMessages)), previewBar, ...(sections === undefined ? {} : { orderExtras: sections }), ...(ends === undefined ? {} : { pageEnd: ends }) }));
  // The features' own pages of the checkout host (reviews, unsubscribing, the offer).
  for (const part of parts) for (const plugin of part.checkoutHost ?? []) void app.register(plugin);
  // The platform's fonts at /_fonts/*: no theme loads a font from another site (spec 11.5).
  void app.register(storefrontRoutes({ storefront, urls: config.urls, platformFonts: createPlatformFonts({ dir: PLATFORM_FONTS_DIR }), ...(config.sampleMedia ? { sampleMedia: createSampleMedia(SAMPLE_MEDIA_ROOT) } : {}) }));
  return app;
}
