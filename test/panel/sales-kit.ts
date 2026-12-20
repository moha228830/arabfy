// The merchant API as main.ts builds it for the sales screens: the real identity, stores, catalog, checkout and
// orders modules on Postgres, the real route plugins, asked over HTTP. `fetch` is the panel's own client door
// pointed at that server, so the panel's request builders and Zod schemas meet the real answers (the contract test).
import { randomUUID } from 'node:crypto';
import { createPostgresAudit } from '../../src/kernel/http/postgres-audit.ts';
import { createHttpServer, type HttpServer } from '../../src/kernel/http/server.ts';
import { KERNEL_MESSAGES, createMessageCatalog } from '../../src/kernel/http/messages.ts';
import { mergeMessages } from '../../src/kernel/http/merge-messages.ts';
import { createCatalogService } from '../../src/modules/catalog/index.ts';
import { createPostgresCatalog } from '../../src/modules/catalog/infra/postgres-catalog.ts';
import { merchantRoutes } from '../../src/modules/checkout/http/merchant-routes.ts';
import { CHECKOUT_MESSAGES } from '../../src/modules/checkout/http/messages.ts';
import { createPostgresCheckout, postgresHoldData } from '../../src/modules/checkout/infra/postgres-checkout.ts';
import { createCheckoutHold, createCheckoutService } from '../../src/modules/checkout/index.ts';
import { identityRoutes } from '../../src/modules/identity/http/account-routes.ts';
import { IDENTITY_MESSAGES } from '../../src/modules/identity/http/messages.ts';
import { ORDERS_MESSAGES } from '../../src/modules/orders/http/messages.ts';
import { ordersRoutes } from '../../src/modules/orders/http/orders-routes.ts';
import { createPostgresOrders } from '../../src/modules/orders/infra/postgres-orders.ts';
import { createOrdersService, type OrdersService, type PlaceOrderInput, type PlacedOrder } from '../../src/modules/orders/index.ts';
import { storeRoutes } from '../../src/modules/stores/http/store-routes.ts';
import { STORES_MESSAGES } from '../../src/modules/stores/http/messages.ts';
import { createStoresService } from '../../src/modules/stores/index.ts';
import { createPostgresStores } from '../../src/modules/stores/infra/postgres-stores.ts';
import { createHarness, freshIp, openSignups, registerAccount } from '../identity/kit.ts';
import { makeVariantVia } from '../checkout/kit.ts';

export interface SalesKit {
  readonly storeId: string;
  readonly token: string;
  readonly orders: OrdersService;
  /** The panel's `fetch` door: the same calls the browser makes, answered by the real server. */
  readonly fetch: typeof fetch;
  /** The raw answers the server gave, in order, for a failing contract to name the field that differs. */
  readonly log: { readonly method: string; readonly url: string; readonly status: number; readonly body: string }[];
  variant(spec: { readonly priceMinor: bigint; readonly stock?: number }): Promise<string>;
  place(options: { readonly variantId: string; readonly zoneId: string; readonly quantity?: number; readonly method?: 'cod' | 'manual'; readonly couponCode?: string; readonly phone?: string }): Promise<PlacedOrder>;
  close(): Promise<void>;
}

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
let counter = 0;

export async function createSalesKit(): Promise<SalesKit> {
  const h = await createHarness();
  await openSignups(h);
  const stores = createStoresService({
    repository: createPostgresStores(h.td.db, h.clock),
    clock: h.clock,
    accountEmail: { emailConfirmed: (id) => h.identity.isEmailConfirmed(id) },
  });
  const catalog = createCatalogService({ repository: createPostgresCatalog(h.td.db, h.clock), media: { lookup: () => Promise.resolve({ kind: 'none' }) }, clock: h.clock });
  const checkout = createCheckoutService({ repository: createPostgresCheckout(h.td.db), stores: { resolve: (subdomain) => h.td.db.resolveStore(subdomain) }, clock: h.clock });
  const hold = createCheckoutHold({ data: postgresHoldData, clock: h.clock });
  const orders = createOrdersService({ repository: createPostgresOrders(h.td.db, h.clock), checkout: hold, clock: h.clock });
  const server: HttpServer = createHttpServer({
    authenticator: h.identity.authenticator,
    storeActors: stores,
    audit: createPostgresAudit({ db: h.td.db, clock: h.clock }),
    messages: createMessageCatalog(mergeMessages(KERNEL_MESSAGES, IDENTITY_MESSAGES, STORES_MESSAGES, CHECKOUT_MESSAGES, ORDERS_MESSAGES)),
  });
  await server.register(identityRoutes({ identity: h.identity }));
  await server.register(storeRoutes({ stores }));
  await server.register(merchantRoutes({ checkout }));
  await server.register(ordersRoutes({ orders }));
  await server.ready();

  counter += 1;
  const owner = await registerAccount(h, { ip: freshIp() });
  const created = await stores.createStore(owner.principal, { name: `Contract ${counter}`, subdomain: `contract-${counter}-${randomUUID().slice(0, 6)}`, currency: 'SAR' });
  const actor = await stores.actorIn(owner.principal, created.id);
  if (actor === undefined) throw new Error('the owner is an actor in their own store');

  const log: SalesKit['log'][number][] = [];
  const door: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = METHODS.find((m) => m === (init?.method ?? 'GET'));
    if (method === undefined) throw new Error(`the panel sent a method the API has no route for: ${init?.method ?? ''}`);
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, key) => {
      headers[key] = value;
    });
    const payload = typeof init?.body === 'string' ? init.body : undefined;
    const response = await server.app.inject({ method, url, headers, ...(payload === undefined ? {} : { payload }) });
    log.push({ method, url, status: response.statusCode, body: response.body });
    return new Response(response.statusCode === 204 ? null : response.body, { status: response.statusCode, headers: { 'content-type': 'application/json' } });
  };

  let phones = 0;
  return {
    storeId: created.id,
    token: owner.sessionToken,
    orders,
    fetch: door,
    log,
    variant: ({ priceMinor, stock }) => makeVariantVia(catalog, actor, { priceMinor, ...(stock === undefined ? {} : { stock }) }).then((made) => made.variantId),
    place(options) {
      phones += 1;
      const input: PlaceOrderInput = {
        storeId: created.id,
        checkoutSession: randomUUID(),
        idempotencyKey: randomUUID(),
        ip: freshIp(),
        channel: 'online_store',
        language: 'ar',
        customer: { name: 'سارة العلي', phone: options.phone ?? `05${String(20_000_000 + counter * 1000 + phones).padStart(8, '0')}` },
        address: { city: 'جدة', line1: 'شارع الأمير سلطان', line2: 'مبنى 4', notes: 'الدور الثاني' },
        request: { lines: [{ variantId: options.variantId, quantity: options.quantity ?? 1 }], zoneId: options.zoneId, paymentMethod: options.method ?? 'cod', ...(options.couponCode === undefined ? {} : { couponCode: options.couponCode }) },
      };
      return orders.placeOrder(input);
    },
    async close() {
      await server.close();
      await h.td.drop();
    },
  };
}
