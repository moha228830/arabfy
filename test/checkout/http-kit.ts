// A server built the way main.ts builds it for the panel and the store host: the
// real identity, stores, catalog and checkout modules on Postgres, the real route
// plugins, asked over HTTP. `panel` is the merchant's /v1; `post` and `get` are
// what a shopper's browser sends to the store's host.
import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance, type InjectOptions } from 'fastify';
import type { Actor } from '../../src/kernel/actor.ts';
import type { UrlConfig } from '../../src/kernel/http/urls.ts';
import { installIdempotency, type IdempotencyStore } from '../../src/kernel/http/idempotency.ts';
import { storefrontKeepsCookieAnswers, storefrontKeepsOwnKey, storefrontRefusal, storefrontScope } from '../../src/kernel/http/storefront-idempotency.ts';
import { createPostgresAudit } from '../../src/kernel/http/postgres-audit.ts';
import { createHttpServer, type HttpServer } from '../../src/kernel/http/server.ts';
import { KERNEL_MESSAGES, createMessageCatalog } from '../../src/kernel/http/messages.ts';
import { mergeMessages } from '../../src/kernel/http/merge-messages.ts';
import { createCatalogService, type CatalogService } from '../../src/modules/catalog/index.ts';
import { createPostgresCatalog } from '../../src/modules/catalog/infra/postgres-catalog.ts';
import { merchantRoutes } from '../../src/modules/checkout/http/merchant-routes.ts';
import { CHECKOUT_MESSAGES } from '../../src/modules/checkout/http/messages.ts';
import { storefrontCartRoutes } from '../../src/modules/checkout/http/storefront-cart-routes.ts';
import { createPostgresCheckout } from '../../src/modules/checkout/infra/postgres-checkout.ts';
import { createCheckoutService, type CheckoutService } from '../../src/modules/checkout/index.ts';
import { identityRoutes } from '../../src/modules/identity/http/account-routes.ts';
import { IDENTITY_MESSAGES } from '../../src/modules/identity/http/messages.ts';
import { storeRoutes } from '../../src/modules/stores/http/store-routes.ts';
import { STORES_MESSAGES } from '../../src/modules/stores/http/messages.ts';
import { createStoresService, type StoresService } from '../../src/modules/stores/index.ts';
import { createPostgresStores } from '../../src/modules/stores/infra/postgres-stores.ts';
import { createHarness, freshIp, openSignups, registerAccount, type Harness, type Registered } from '../identity/kit.ts';
import { makeVariantVia, type MadeVariant, type VariantSpec } from './kit.ts';

export const URLS: UrlConfig = { scheme: 'http', platformDomain: 'arabfy.localhost', storesDomain: 'stores.localhost' };

export interface Reply {
  readonly status: number;
  readonly body: unknown;
  readonly headers: Readonly<Record<string, unknown>>;
}

export interface Merchant {
  readonly owner: Registered;
  readonly storeId: string;
  readonly subdomain: string;
  readonly host: string;
  readonly actor: Actor;
}

export interface PostOptions {
  readonly headers?: Readonly<Record<string, string>>;
  /** Sent as a JSON body instead of a form. */
  readonly json?: boolean;
}

export interface HttpKit {
  readonly h: Harness;
  readonly stores: StoresService;
  readonly catalog: CatalogService;
  readonly checkout: CheckoutService;
  readonly server: HttpServer;
  readonly storefront: FastifyInstance;
  newMerchant(): Promise<Merchant>;
  /** A request to the panel as one signed-in account (or none). */
  panel(token: string | undefined, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: object): Promise<Reply>;
  /** A form (or JSON) posted to a store host, as a browser sends it. Field values may be lists, for `updates[]`. */
  post(host: string, path: string, fields: Readonly<Record<string, string | number | readonly string[]>>, options?: PostOptions): Promise<Reply>;
  get(host: string, path: string, headers?: Readonly<Record<string, string>>): Promise<Reply>;
  variant(merchant: Merchant, spec: VariantSpec): Promise<MadeVariant>;
  zone(merchant: Merchant, feeMinor?: bigint): Promise<string>;
  close(): Promise<void>;
}

let counter = 0;

function formOf(fields: Readonly<Record<string, string | number | readonly string[]>>): string {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(fields)) for (const one of typeof value === 'object' ? value : [String(value)]) params.append(name, one);
  return params.toString();
}

function replyOf(response: { readonly statusCode: number; readonly body: string; readonly headers: Readonly<Record<string, unknown>> }): Reply {
  const text = response.body;
  return { status: response.statusCode, body: text.startsWith('{') || text.startsWith('[') ? (JSON.parse(text) as unknown) : text === '' ? undefined : text, headers: response.headers };
}

export interface HttpKitOptions {
  /** Where the store host keeps the answers of requests that carry an Idempotency-Key. Absent: the header is ignored. */
  readonly idempotency?: IdempotencyStore;
}

export async function createHttpKit(kitOptions: HttpKitOptions = {}): Promise<HttpKit> {
  const h = await createHarness();
  await openSignups(h);
  const stores = createStoresService({
    repository: createPostgresStores(h.td.db, h.clock),
    clock: h.clock,
    accountEmail: { emailConfirmed: (id) => h.identity.isEmailConfirmed(id) },
  });
  const catalog = createCatalogService({
    repository: createPostgresCatalog(h.td.db, h.clock),
    media: { lookup: () => Promise.resolve({ kind: 'none' }) },
    clock: h.clock,
  });
  const checkout = createCheckoutService({
    repository: createPostgresCheckout(h.td.db),
    stores: { resolve: (subdomain) => h.td.db.resolveStore(subdomain) },
    clock: h.clock,
  });
  const server = createHttpServer({
    authenticator: h.identity.authenticator,
    storeActors: stores,
    audit: createPostgresAudit({ db: h.td.db, clock: h.clock }),
    messages: createMessageCatalog(mergeMessages(KERNEL_MESSAGES, IDENTITY_MESSAGES, STORES_MESSAGES, CHECKOUT_MESSAGES)),
  });
  await server.register(identityRoutes({ identity: h.identity }));
  await server.register(storeRoutes({ stores }));
  await server.register(merchantRoutes({ checkout }));
  await server.ready();

  const storefront = Fastify({ logger: false });
  if (kitOptions.idempotency !== undefined) installIdempotency(storefront, { store: kitOptions.idempotency, scope: storefrontScope, skip: storefrontKeepsOwnKey, keepsCookieAnswers: storefrontKeepsCookieAnswers, refuse: storefrontRefusal, warn: () => undefined });
  await storefront.register(storefrontCartRoutes({ checkout, urls: URLS }));
  await storefront.ready();

  const kit: HttpKit = {
    h,
    stores,
    catalog,
    checkout,
    server,
    storefront,
    async newMerchant() {
      const owner = await registerAccount(h, { ip: freshIp() });
      counter += 1;
      const subdomain = `cart-${counter}-${randomUUID().slice(0, 6)}`;
      const created = await stores.createStore(owner.principal, { name: `Shop ${counter}`, subdomain, currency: 'SAR' });
      const actor = await stores.actorIn(owner.principal, created.id);
      if (actor === undefined) throw new Error('the owner is an actor in their own store');
      return { owner, storeId: created.id, subdomain, host: `${subdomain}.${URLS.storesDomain}`, actor };
    },
    async panel(token, method, url, body) {
      const request: InjectOptions = {
        method,
        url,
        headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
        ...(body === undefined ? {} : { payload: body }),
      };
      const response = await server.app.inject(request);
      await new Promise((resolve) => setImmediate(resolve));
      return replyOf(response);
    },
    async post(host, path, fields, options = {}) {
      const response = await storefront.inject({
        method: 'POST',
        url: path,
        headers: { host, 'content-type': options.json === true ? 'application/json' : 'application/x-www-form-urlencoded', ...options.headers },
        payload: options.json === true ? JSON.stringify(fields) : formOf(fields),
      });
      return replyOf(response);
    },
    async get(host, path, headers = {}) {
      return replyOf(await storefront.inject({ method: 'GET', url: path, headers: { host, ...headers } }));
    },
    variant: (merchant, spec) => makeVariantVia(catalog, merchant.actor, spec),
    async zone(merchant, feeMinor = 0n) {
      const created = await checkout.createZone(merchant.actor, { nameEn: 'Riyadh', feeMinor: feeMinor.toString() });
      return created.id;
    },
    async close() {
      await storefront.close();
      await server.close();
      await h.td.drop();
    },
  };
  return kit;
}
