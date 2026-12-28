// Shared set-up for the checkout page tests (spec 10.2, 10.4): the real checkout and orders
// modules on Postgres, the real route plugins on ONE Fastify instance (the store host's
// listener, as main.ts builds it), asked the way a browser asks: a Host header, a cookie,
// a urlencoded form. Nothing here knows what the pages look like beyond their wording.
import { recordMarketingConsent } from '../../src/modules/customers/infra/consent-sql.ts';
import { createHash, randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance, type LightMyRequestResponse } from 'fastify';
import { KERNEL_MESSAGES, createMessageCatalog } from '../../src/kernel/http/messages.ts';
import { mergeMessages } from '../../src/kernel/http/merge-messages.ts';
import type { UrlConfig } from '../../src/kernel/http/urls.ts';
import { CATALOG_MESSAGES } from '../../src/modules/catalog/http/messages.ts';
import { previewBarHtml } from '../../src/modules/themes/application/storefront/preview-bar.ts';
import { checkoutPagesRoutes, type PageFonts } from '../../src/modules/checkout/http/checkout-pages-routes.ts';
import { CHECKOUT_MESSAGES } from '../../src/modules/checkout/http/messages.ts';
import { PAGES_MESSAGES } from '../../src/modules/checkout/http/pages-messages.ts';
import type { OrderExtras } from '../../src/modules/checkout/http/tracking-routes.ts';
import { storefrontCartRoutes } from '../../src/modules/checkout/http/storefront-cart-routes.ts';
import { createPostgresSessions } from '../../src/modules/checkout/infra/postgres-sessions.ts';
import { createCheckoutPages, type CheckoutPages } from '../../src/modules/checkout/index.ts';
import { ORDERS_MESSAGES } from '../../src/modules/orders/http/messages.ts';
import { createOrdersService, type OrdersService } from '../../src/modules/orders/index.ts';
import { createPostgresOrders } from '../../src/modules/orders/infra/postgres-orders.ts';
import { createCheckoutRig, makeVariant, seedZone, type CheckoutRig, type CheckoutShop, type MadeVariant } from '../checkout/kit.ts';
import { freshIp, freshPhone } from '../orders/kit.ts';

export const URLS: UrlConfig = { scheme: 'http', platformDomain: 'arabfy.localhost', storesDomain: 'stores.localhost' };
export const CHECKOUT_HOST = `checkout.${URLS.storesDomain}`;
export const CHECKOUT_ORIGIN = `http://${CHECKOUT_HOST}`;
export const HOUR_MS = 60 * 60 * 1000;

export interface Shop extends CheckoutShop {
  readonly zoneId: string;
  readonly variant: MadeVariant;
}

export interface Pages {
  readonly rig: CheckoutRig;
  readonly orders: OrdersService;
  readonly pages: CheckoutPages;
  readonly app: FastifyInstance;
  /** A store with one delivery zone (fee 1000) and one product at 4500. */
  shop(options?: { readonly stock?: number; readonly zones?: boolean; readonly manual?: string; readonly manualEn?: string; readonly freeThreshold?: bigint }): Promise<Shop>;
  /** The cart cookie's value after adding the variant. */
  cart(shop: Shop, quantity?: number): Promise<string>;
  get(host: string, path: string, headers?: Readonly<Record<string, string>>): Promise<LightMyRequestResponse>;
  post(host: string, path: string, fields: Readonly<Record<string, string>>, options?: PostOptions): Promise<LightMyRequestResponse>;
  /** POST /checkout on the store host with the cart; the path of the checkout page it sends the shopper to. */
  checkout(shop: Shop, cartToken: string): Promise<string>;
  orderCount(shop: Shop): Promise<number>;
  close(): Promise<void>;
}

export interface PostOptions {
  readonly headers?: Readonly<Record<string, string>>;
  readonly ip?: string;
}

const hashOf = (token: string): string => createHash('sha256').update(token).digest('hex');
export const sessionHash = hashOf;

export async function startPages(setup: { readonly trustProxy?: readonly string[]; readonly platformFonts?: PageFonts; readonly previewBar?: boolean; readonly orderExtras?: OrderExtras } = {}): Promise<Pages> {
  const rig = await createCheckoutRig();
  const td = rig.catalog.stores.td;
  const clock = rig.clock;
  const orders = createOrdersService({ repository: createPostgresOrders(td.db, rig.hold, clock), clock });
  const pages = createCheckoutPages({ sessions: createPostgresSessions(td.db, recordMarketingConsent), stores: { resolve: (subdomain) => td.db.resolveStore(subdomain) }, orders, clock });
  const messages = createMessageCatalog(mergeMessages(KERNEL_MESSAGES, CATALOG_MESSAGES, CHECKOUT_MESSAGES, ORDERS_MESSAGES, PAGES_MESSAGES));
  const app = Fastify({ logger: false, ...(setup.trustProxy === undefined ? {} : { trustProxy: [...setup.trustProxy] }) });
  await app.register(storefrontCartRoutes({ checkout: rig.service, urls: URLS }));
  await app.register(checkoutPagesRoutes({ pages, urls: URLS, messages, ...(setup.orderExtras === undefined ? {} : { orderExtras: setup.orderExtras }), ...(setup.platformFonts === undefined ? {} : { platformFonts: setup.platformFonts }), ...(setup.previewBar === true ? { previewBar: async ({ subdomain, language }: { readonly subdomain: string; readonly language: 'ar' | 'en' }) => { const store = await td.db.resolveStore(subdomain); return store === undefined ? undefined : previewBarHtml({ urls: URLS, storeId: store.id, locale: language }); } } : {}) }));
  await app.ready();

  const send = (method: 'GET' | 'POST', host: string, path: string, headers: Record<string, string>, payload?: string, ip?: string): Promise<LightMyRequestResponse> =>
    app.inject({ method, url: path, headers: { host, ...headers }, ...(payload === undefined ? {} : { payload }), remoteAddress: ip ?? freshIp() });

  const kit: Pages = {
    rig,
    orders,
    pages,
    app,
    async shop(options = {}) {
      const shop = await rig.newShop('SAR');
      const zoneId = options.zones === false ? randomUUID() : await seedZone(rig, shop, { feeMinor: 1000n, nameEn: 'Riyadh', ...(options.freeThreshold === undefined ? {} : { freeThresholdMinor: options.freeThreshold }) });
      const variant = await makeVariant(rig, shop, { priceMinor: 4500n, ...(options.stock === undefined ? {} : { stock: options.stock }) });
      if (options.manual !== undefined || options.manualEn !== undefined) await td.admin.query('INSERT INTO order_settings (store_id, manual_payment_instructions, manual_payment_instructions_en) VALUES ($1, $2, $3)', [shop.storeId, options.manual ?? '', options.manualEn ?? '']);
      return { ...shop, zoneId, variant };
    },
    async cart(shop, quantity = 1) {
      const added = await rig.service.addToCart({ subdomain: shop.subdomain, token: undefined, variantId: shop.variant.variantId, quantity });
      if (added.token === undefined) throw new Error('no cart token');
      return added.token;
    },
    get: (host, path, headers = {}) => send('GET', host, path, { ...headers }),
    post: (host, path, fields, options = {}) =>
      send('POST', host, path, { 'content-type': 'application/x-www-form-urlencoded', ...options.headers }, new URLSearchParams(fields).toString(), options.ip),
    async checkout(shop, cartToken) {
      const reply = await send('POST', shop.host, '/checkout', { 'content-type': 'application/x-www-form-urlencoded', cookie: `__Host-cart=${cartToken}` }, '');
      const location = reply.headers['location'] ?? '';
      if (reply.statusCode !== 303 || !location.startsWith(`${CHECKOUT_ORIGIN}/c/`)) throw new Error(`checkout did not redirect: ${reply.statusCode} ${location}`);
      return location.slice(CHECKOUT_ORIGIN.length);
    },
    async orderCount(shop) {
      const r = await td.admin.query<{ n: string }>('SELECT count(*) AS n FROM orders WHERE store_id = $1', [shop.storeId]);
      return Number(r.rows[0]?.n ?? 0);
    },
    async close() {
      await app.close();
      await rig.close();
    },
  };
  return kit;
}

/** What the browser posts from the checkout page: the shopper's own fields and nothing else. */
export function formFor(shop: Shop, key: string, overrides: Readonly<Record<string, string>> = {}): Record<string, string> {
  return { idempotency_key: key, name: 'سعد', phone: freshPhone(), city: 'الرياض', line1: 'Secret Street 12, Block 4', zone_id: shop.zoneId, payment_method: 'cod', ...overrides };
}

/** The idempotency key the page put in its hidden field. */
export function keyOf(html: string): string {
  const match = /name="idempotency_key" value="([^"]+)"/u.exec(html);
  if (match?.[1] === undefined) throw new Error('the page has no idempotency key field');
  return match[1];
}

/** The total (in minor units) the page puts in its hidden field: what it showed the shopper. */
export function seenTotalOf(html: string): string {
  const match = /name="seen_total" value="(\d+)"/u.exec(html);
  if (match?.[1] === undefined) throw new Error('the page shows no total');
  return match[1];
}
