// Shared set-up for the m24 tests: the real identity, stores, catalog, checkout, orders and tax modules on Postgres (the real
// `CheckoutHold`, so a quote is priced exactly as in production), the merchant's routes over HTTP, and helpers that open a store
// of a currency with or without tax, place orders, move them, and read what the database kept.
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { z } from 'zod';
import type { InjectOptions } from 'fastify';
import type { Actor } from '../../src/kernel/actor.ts';
import { createPostgresAudit } from '../../src/kernel/http/postgres-audit.ts';
import { createHttpServer, type HttpServer } from '../../src/kernel/http/server.ts';
import { KERNEL_MESSAGES, createMessageCatalog } from '../../src/kernel/http/messages.ts';
import { mergeMessages } from '../../src/kernel/http/merge-messages.ts';
import { createCheckoutHold } from '../../src/modules/checkout/index.ts';
import { postgresHoldData } from '../../src/modules/checkout/infra/postgres-checkout.ts';
import { CHECKOUT_MESSAGES } from '../../src/modules/checkout/http/messages.ts';
import { merchantRoutes } from '../../src/modules/checkout/http/merchant-routes.ts';
import { IDENTITY_MESSAGES } from '../../src/modules/identity/http/messages.ts';
import { identityRoutes } from '../../src/modules/identity/http/account-routes.ts';
import { ORDERS_MESSAGES } from '../../src/modules/orders/http/messages.ts';
import { ordersRoutes } from '../../src/modules/orders/http/orders-routes.ts';
import { createOrdersService, type OrdersService, type PlacedOrder } from '../../src/modules/orders/index.ts';
import { createPostgresOrders } from '../../src/modules/orders/infra/postgres-orders.ts';
import { STORES_MESSAGES } from '../../src/modules/stores/http/messages.ts';
import { storeRoutes } from '../../src/modules/stores/http/store-routes.ts';
import { createTaxService, type TaxService } from '../../src/modules/tax/index.ts';
import { TAX_MESSAGES } from '../../src/modules/tax/http/messages.ts';
import { taxRoutes } from '../../src/modules/tax/http/tax-routes.ts';
import { createPostgresTax } from '../../src/modules/tax/infra/postgres-tax.ts';
import { freshIp as freshRegisterIp, registerAccount } from '../identity/kit.ts';
import { createHttpKit, type HttpKit, type Merchant, type Reply } from '../checkout/http-kit.ts';
import { freshIp, freshPhone } from '../orders/kit.ts';

export interface TaxShop {
  readonly merchant: Merchant;
  readonly currency: 'SAR' | 'EGP';
  readonly zoneId: string;
  /** A product that costs 100.00 (10000 minor units) with plenty of stock. */
  readonly variantId: string;
  readonly productId: string;
}

export interface ShopOptions {
  readonly currency?: 'SAR' | 'EGP';
  readonly registered?: boolean;
  readonly inclusive?: boolean;
  readonly rate?: string;
  readonly taxShipping?: boolean;
  readonly taxCodFee?: boolean;
  readonly priceMinor?: bigint;
  readonly deliveryMinor?: bigint;
  /** The cash-on-delivery fee, minor units. */
  readonly codFeeMinor?: bigint;
}

export interface OrderOptions {
  readonly phone?: string;
  readonly variantId?: string;
  readonly quantity?: number;
  readonly lines?: readonly { readonly variantId: string; readonly quantity: number }[];
  readonly coupon?: string;
}

export interface TaxKit {
  readonly http: HttpKit;
  readonly orders: OrdersService;
  readonly tax: TaxService;
  readonly server: HttpServer;
  readonly admin: pg.Pool;
  newShop(options?: ShopOptions): Promise<TaxShop>;
  /** Another variant of a new product in the shop, at this price. */
  addVariant(shop: TaxShop, priceMinor: bigint): Promise<{ readonly variantId: string; readonly productId: string }>;
  place(shop: TaxShop, options?: OrderOptions): Promise<PlacedOrder>;
  /** Confirms an order, has it delivered and its cash collected. */
  pay(shop: TaxShop, orderId: string): Promise<void>;
  panel(shop: TaxShop, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: object, token?: string | null): Promise<Reply>;
  /** One row of a table as the owner of the database reads it (no row level security). */
  row<T = Record<string, unknown>>(sqlText: string, params?: readonly unknown[]): Promise<T | undefined>;
  rows<T = Record<string, unknown>>(sqlText: string, params?: readonly unknown[]): Promise<T[]>;
  close(): Promise<void>;
}

let egyptSerial = 0;
const egyptPhone = (): string => {
  egyptSerial += 1;
  return `+20109${String(10000000 + egyptSerial * 7919).slice(-7)}`;
};

const ITEMS = z.object({ items: z.array(z.object({ id: z.string(), number: z.string().optional() })) });
/** The ids and numbers in a page of documents a route answered with. */
export const itemsOf = (reply: Reply): readonly { readonly id: string; readonly number?: string | undefined }[] => ITEMS.parse(reply.body).items;

export const TAX_NUMBER = { SAR: '300000000000003', EGP: '123456789' } as const;
export const base = (shop: TaxShop): string => `/v1/stores/${shop.merchant.storeId}`;

export async function createTaxKit(): Promise<TaxKit> {
  const http = await createHttpKit();
  const td = http.h.td;
  const clock = http.h.clock;
  const hold = createCheckoutHold({ data: postgresHoldData, clock });
  const orders = createOrdersService({ repository: createPostgresOrders(td.db, hold, clock), clock });
  const tax = createTaxService({ repository: createPostgresTax(td.db), clock });
  const server = createHttpServer({
    authenticator: http.h.identity.authenticator,
    storeActors: http.stores,
    audit: createPostgresAudit({ db: td.db, clock }),
    messages: createMessageCatalog(mergeMessages(KERNEL_MESSAGES, IDENTITY_MESSAGES, STORES_MESSAGES, CHECKOUT_MESSAGES, ORDERS_MESSAGES, TAX_MESSAGES)),
  });
  await server.register(identityRoutes({ identity: http.h.identity }));
  await server.register(storeRoutes({ stores: http.stores }));
  await server.register(merchantRoutes({ checkout: http.checkout }));
  await server.register(ordersRoutes({ orders }));
  await server.register(taxRoutes({ tax }));
  await server.ready();
  let shops = 0;

  const kit: TaxKit = {
    http,
    orders,
    tax,
    server,
    admin: td.admin,
    async newShop(o = {}) {
      const currency = o.currency ?? 'SAR';
      // A merchant of the currency asked for: the kit's own merchant is a riyal store.
      const owner = await registerAccount(http.h, { ip: freshRegisterIp() });
      shops += 1;
      const subdomain = `tax-${shops}-${randomUUID().slice(0, 6)}`;
      const created = await http.stores.createStore(owner.principal, { name: `Tax ${shops}`, subdomain, currency });
      const actor: Actor | undefined = await http.stores.actorIn(owner.principal, created.id);
      if (actor === undefined) throw new Error('the owner is an actor in their own store');
      const merchant: Merchant = { owner, storeId: created.id, subdomain, host: `${subdomain}.stores.localhost`, actor };
      const zoneId = await http.zone(merchant, o.deliveryMinor ?? 0n);
      const made = await http.variant(merchant, { priceMinor: o.priceMinor ?? 10000n, stock: 100000 });
      if (o.codFeeMinor !== undefined) await http.checkout.saveCheckoutSettings(actor, { codFeeEnabled: true, codFeeMinor: o.codFeeMinor.toString() });
      const shop: TaxShop = { merchant, currency, zoneId, variantId: made.variantId, productId: made.productId };
      if (o.registered === true) {
        await tax.saveSettings(actor, {
          registered: true,
          country: currency === 'SAR' ? 'SA' : 'EG',
          taxNumber: TAX_NUMBER[currency],
          rate: o.rate ?? (currency === 'SAR' ? '15' : '14'),
          pricesIncludeTax: o.inclusive ?? true,
          taxShipping: o.taxShipping ?? true,
          taxCodFee: o.taxCodFee ?? true,
          sellerNameAr: 'مؤسسة النور للتجارة',
          sellerNameEn: 'Al Noor Trading',
          sellerAddressAr: 'الرياض، حي الملز، شارع العليا 12',
          sellerAddressEn: 'Riyadh, Al Malaz, Olaya St 12',
        });
      }
      return shop;
    },
    async addVariant(shop, priceMinor) {
      const made = await http.variant(shop.merchant, { priceMinor, stock: 100000 });
      return { variantId: made.variantId, productId: made.productId };
    },
    place(shop, o = {}) {
      return orders.placeOrder({
        storeId: shop.merchant.storeId,
        checkoutSession: randomUUID(),
        idempotencyKey: randomUUID(),
        ip: freshIp(),
        channel: 'online_store',
        language: 'ar',
        customer: { name: 'سعد العتيبي', phone: o.phone ?? (shop.currency === 'EGP' ? egyptPhone() : freshPhone()) },
        address: { city: 'الرياض', line1: 'شارع الملك فهد، مبنى 4' },
        request: {
          lines: o.lines ?? [{ variantId: o.variantId ?? shop.variantId, quantity: o.quantity ?? 1 }],
          zoneId: shop.zoneId,
          paymentMethod: 'cod',
          ...(o.coupon === undefined ? {} : { couponCode: o.coupon }),
        },
      });
    },
    async pay(shop, orderId) {
      for (const action of ['confirm', 'ship', 'deliver', 'collect'] as const) await orders.perform(shop.merchant.actor, orderId, { action });
    },
    async panel(shop, method, url, body, token) {
      const bearer = token === undefined ? shop.merchant.owner.sessionToken : token;
      const request: InjectOptions = { method, url, headers: bearer === null ? {} : { authorization: `Bearer ${bearer}` }, ...(body === undefined ? {} : { payload: body }) };
      const response = await server.app.inject(request);
      await new Promise((resolve) => setImmediate(resolve));
      const text = response.body;
      return { status: response.statusCode, body: text.startsWith('{') || text.startsWith('[') ? (JSON.parse(text) as unknown) : text === '' ? undefined : text, headers: response.headers };
    },
    async row(sqlText, params = []) {
      return (await td.admin.query(sqlText, [...params])).rows[0];
    },
    async rows(sqlText, params = []) {
      return (await td.admin.query(sqlText, [...params])).rows;
    },
    async close() {
      await server.close();
      await http.close();
    },
  };
  return kit;
}
