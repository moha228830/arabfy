// Shared set-up for the m23 tests: the real identity, stores, catalog, checkout and orders modules on Postgres
// (the real `CheckoutHold`, so a coupon is priced and counted as in production), the customers module and its
// routes on a panel server, and helpers that place and move orders the way a shopper and a merchant do.
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import type { InjectOptions } from 'fastify';
import type { z } from 'zod';
import type { Actor } from '../../src/kernel/actor.ts';
import { createPostgresAudit } from '../../src/kernel/http/postgres-audit.ts';
import { createHttpServer, type HttpServer } from '../../src/kernel/http/server.ts';
import { KERNEL_MESSAGES, createMessageCatalog } from '../../src/kernel/http/messages.ts';
import { mergeMessages } from '../../src/kernel/http/merge-messages.ts';
import { createCheckoutHold } from '../../src/modules/checkout/index.ts';
import { postgresHoldData } from '../../src/modules/checkout/infra/postgres-checkout.ts';
import { CHECKOUT_MESSAGES } from '../../src/modules/checkout/http/messages.ts';
import { merchantRoutes } from '../../src/modules/checkout/http/merchant-routes.ts';
import { createCustomersService, type CustomersService } from '../../src/modules/customers/index.ts';
import { customersRoutes } from '../../src/modules/customers/http/customers-routes.ts';
import { CUSTOMERS_MESSAGES } from '../../src/modules/customers/http/messages.ts';
import { createPostgresCustomers } from '../../src/modules/customers/infra/postgres-customers.ts';
import { IDENTITY_MESSAGES } from '../../src/modules/identity/http/messages.ts';
import { identityRoutes } from '../../src/modules/identity/http/account-routes.ts';
import { ORDERS_MESSAGES } from '../../src/modules/orders/http/messages.ts';
import { ordersRoutes } from '../../src/modules/orders/http/orders-routes.ts';
import { createOrdersService, type OrdersService, type PlacedOrder } from '../../src/modules/orders/index.ts';
import { createPostgresOrders } from '../../src/modules/orders/infra/postgres-orders.ts';
import { STORES_MESSAGES } from '../../src/modules/stores/http/messages.ts';
import { storeRoutes } from '../../src/modules/stores/http/store-routes.ts';
import { createHttpKit, type HttpKit, type Merchant, type Reply } from '../checkout/http-kit.ts';
import { freshIp, freshPhone } from '../orders/kit.ts';

export interface Shop {
  readonly merchant: Merchant;
  readonly zoneId: string;
  /** A product that costs 10.00 (1000 minor units) with plenty of stock. */
  readonly variantId: string;
}

export interface OrderOptions {
  readonly phone?: string;
  readonly name?: string;
  readonly email?: string;
  readonly city?: string;
  readonly line1?: string;
  readonly line2?: string;
  readonly variantId?: string;
  readonly quantity?: number;
  readonly method?: 'cod' | 'manual';
  readonly coupon?: string;
  readonly zoneId?: string;
}

export interface CustomersKit {
  readonly http: HttpKit;
  readonly orders: OrdersService;
  readonly customers: CustomersService;
  readonly server: HttpServer;
  readonly admin: pg.Pool;
  newShop(): Promise<Shop>;
  place(shop: Shop, options?: OrderOptions): Promise<PlacedOrder>;
  /** Moves an order with the merchant's buttons, in order. */
  drive(shop: Shop, orderId: string, steps: readonly Parameters<OrdersService['perform']>[2][]): Promise<void>;
  panel(token: string | undefined, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: object): Promise<Reply>;
  close(): Promise<void>;
}

export const sales = (shop: Shop): string => `/v1/stores/${shop.merchant.storeId}/sales`;

export async function createCustomersKit(): Promise<CustomersKit> {
  const http = await createHttpKit();
  const td = http.h.td;
  const clock = http.h.clock;
  const hold = createCheckoutHold({ data: postgresHoldData, clock });
  const orders = createOrdersService({ repository: createPostgresOrders(td.db, hold, clock), clock });
  const customers = createCustomersService({ repository: createPostgresCustomers(td.db), clock });
  const server = createHttpServer({
    authenticator: http.h.identity.authenticator,
    storeActors: http.stores,
    audit: createPostgresAudit({ db: td.db, clock }),
    messages: createMessageCatalog(mergeMessages(KERNEL_MESSAGES, IDENTITY_MESSAGES, STORES_MESSAGES, CHECKOUT_MESSAGES, ORDERS_MESSAGES, CUSTOMERS_MESSAGES)),
  });
  await server.register(identityRoutes({ identity: http.h.identity }));
  await server.register(storeRoutes({ stores: http.stores }));
  await server.register(merchantRoutes({ checkout: http.checkout }));
  await server.register(ordersRoutes({ orders }));
  await server.register(customersRoutes({ customers }));
  await server.ready();

  return {
    http,
    orders,
    customers,
    server,
    admin: td.admin,
    async newShop() {
      const merchant = await http.newMerchant();
      const zoneId = await http.zone(merchant, 500n);
      const made = await http.variant(merchant, { priceMinor: 1000n, stock: 1000 });
      return { merchant, zoneId, variantId: made.variantId };
    },
    place(shop, o = {}) {
      return orders.placeOrder({
        storeId: shop.merchant.storeId,
        checkoutSession: randomUUID(),
        idempotencyKey: randomUUID(),
        ip: freshIp(),
        channel: 'online_store',
        language: 'ar',
        customer: { name: o.name ?? 'سعد', phone: o.phone ?? freshPhone(), ...(o.email === undefined ? {} : { email: o.email }) },
        address: { city: o.city ?? 'الرياض', line1: o.line1 ?? 'شارع الملك فهد، مبنى 4', ...(o.line2 === undefined ? {} : { line2: o.line2 }) },
        request: {
          lines: [{ variantId: o.variantId ?? shop.variantId, quantity: o.quantity ?? 1 }],
          zoneId: o.zoneId ?? shop.zoneId,
          paymentMethod: o.method ?? 'cod',
          ...(o.coupon === undefined ? {} : { couponCode: o.coupon }),
        },
      });
    },
    async drive(shop, orderId, steps) {
      for (const step of steps) await orders.perform(shop.merchant.actor, orderId, step);
    },
    async panel(token, method, url, body) {
      const request: InjectOptions = { method, url, headers: token === undefined ? {} : { authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { payload: body }) };
      const response = await server.app.inject(request);
      await new Promise((resolve) => setImmediate(resolve));
      const text = response.body;
      return { status: response.statusCode, body: text.startsWith('{') || text.startsWith('[') ? (JSON.parse(text) as unknown) : text === '' ? undefined : text, headers: response.headers };
    },
    async close() {
      await server.close();
      await http.close();
    },
  };
}

/** Reads a reply body through a schema, so a test says what it expects of the shape. */
export const bodyAs = <S extends z.ZodType>(schema: S, body: unknown): z.infer<S> => schema.parse(body);

export const token = (shop: Shop): string => shop.merchant.owner.sessionToken;

export async function count(kit: CustomersKit, table: string, where = 'true', params: readonly unknown[] = []): Promise<number> {
  const r = await kit.admin.query<{ n: string }>(`SELECT count(*) AS n FROM ${table} WHERE ${where}`, [...params]);
  return Number(r.rows[0]?.n ?? 0);
}

export type { Actor, Merchant };
