// Shared set-up for the m26 part A tests: the real identity, stores, catalog, checkout and orders modules on Postgres
// (test/checkout/http-kit.ts), the developers module composed as main.ts composes it, one or two servers that accept API
// keys, a real outbox dispatcher, and a webhook receiver on a local socket reached through the real fetch guard.
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, request as httpRequest, type IncomingHttpHeaders, type Server } from 'node:http';
import { Readable } from 'node:stream';
import type { InjectOptions } from 'fastify';
import { z } from 'zod';
import { composeObservability } from '../../src/compose/observability.ts';
import { composeDevelopers, type DevelopersComposition } from '../../src/compose/developers.ts';
import { createDispatcher, type Dispatcher } from '../../src/kernel/events/index.ts';
import { createSharedCounter, type SharedCounter } from '../../src/kernel/fair-use.ts';
import { createPostgresCounterStore } from '../../src/kernel/fair-use-store.ts';
import { createGuardedFetch, type FetchGuardConfig, type GuardedFetch, type Transport } from '../../src/kernel/http/fetch-guard.ts';
import { createPostgresIdempotency } from '../../src/kernel/http/postgres-idempotency.ts';
import { createPostgresAudit } from '../../src/kernel/http/postgres-audit.ts';
import { createHttpServer, type HttpServer } from '../../src/kernel/http/server.ts';
import { KERNEL_MESSAGES, createMessageCatalog } from '../../src/kernel/http/messages.ts';
import { mergeMessages } from '../../src/kernel/http/merge-messages.ts';
import { parseKeyring } from '../../src/kernel/secrets/index.ts';
import { createCheckoutHold } from '../../src/modules/checkout/index.ts';
import { postgresHoldData } from '../../src/modules/checkout/infra/postgres-checkout.ts';
import { catalogRoutes } from '../../src/modules/catalog/http/catalog-routes.ts';
import { CATALOG_MESSAGES } from '../../src/modules/catalog/http/messages.ts';
import { IDENTITY_MESSAGES } from '../../src/modules/identity/http/messages.ts';
import { ORDERS_MESSAGES } from '../../src/modules/orders/http/messages.ts';
import { ordersRoutes } from '../../src/modules/orders/http/orders-routes.ts';
import { createOrdersService, type OrdersService, type PlacedOrder } from '../../src/modules/orders/index.ts';
import { createPostgresOrders } from '../../src/modules/orders/infra/postgres-orders.ts';
import { STORES_MESSAGES } from '../../src/modules/stores/http/messages.ts';
import { storeRoutes } from '../../src/modules/stores/http/store-routes.ts';
import { createHttpKit, type HttpKit, type Merchant } from '../checkout/http-kit.ts';
import { freshIp, freshPhone } from '../orders/kit.ts';
import { consumersOf, messagesOf, routesOf } from '../../src/compose/feature.ts';

export type { Merchant } from '../checkout/http-kit.ts';

/** A public address the fake name service answers with; the fake transport connects to the local receiver instead. */
export const PUBLIC_ADDRESS = '93.184.216.34';

const KEYRING = parseKeyring(`test:${randomBytes(32).toString('base64')}`, 'test');

export interface Received {
  readonly path: string;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
}

export interface Receiver {
  readonly requests: Received[];
  /** The status the next answers carry. */
  status: number;
  /** Milliseconds before the answer. */
  delayMs: number;
  /** A path answered this much later, whatever `delayMs` says. */
  readonly slowPaths: Map<string, number>;
  close(): Promise<void>;
  port: number;
}

export async function createReceiver(): Promise<Receiver> {
  const requests: Received[] = [];
  const server: Server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      requests.push({ path: request.url ?? '', headers: request.headers, body: Buffer.concat(chunks).toString('utf8') });
      setTimeout(() => {
        response.writeHead(receiver.status, { 'x-secret-echo': 'never-kept' });
        response.end('receiver-body-never-kept');
      }, receiver.slowPaths.get(request.url ?? '') ?? receiver.delayMs).unref();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('the receiver has no port');
  const receiver: Receiver = {
    requests,
    status: 200,
    delayMs: 0,
    slowPaths: new Map<string, number>(),
    port: address.port,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
  return receiver;
}

/** The transport of the fake network: the checked request, sent to the local receiver. */
export function transportTo(receiver: Receiver): Transport {
  return (hop) =>
    new Promise((resolve, reject) => {
      const request = httpRequest({ host: '127.0.0.1', port: receiver.port, method: hop.method, path: hop.url.pathname, headers: { ...hop.headers, host: hop.url.host }, signal: hop.signal, agent: false }, (response) => {
        resolve({
          status: response.statusCode ?? 0,
          headers: Object.fromEntries(Object.entries(response.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(', ') : v])),
          body: Readable.from(response),
          close: () => response.destroy(),
        });
      });
      request.on('error', reject);
      request.end(hop.body);
    });
}

export interface Instance {
  readonly server: HttpServer;
  readonly counter: SharedCounter;
}

export interface Answer {
  readonly status: number;
  readonly body: unknown;
  readonly text: string;
  readonly headers: Readonly<Record<string, unknown>>;
}

export interface Call {
  readonly method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  readonly url: string;
  readonly token?: string | undefined;
  readonly body?: object;
  readonly instance?: Instance;
  readonly headers?: Readonly<Record<string, string>>;
  readonly ip?: string;
}

export const MADE_KEY = z.object({ token: z.string(), key: z.object({ id: z.string(), publicId: z.string(), scopes: z.array(z.string()) }) });
export const MADE_ENDPOINT = z.object({ secret: z.string(), endpoint: z.object({ id: z.string(), topics: z.array(z.string()) }) });

export interface Shop {
  readonly merchant: Merchant;
  readonly base: string;
  readonly variantId: string;
  readonly productId: string;
  readonly zoneId: string;
}

export interface DevKit {
  readonly http: HttpKit;
  readonly m26a: DevelopersComposition;
  readonly orders: OrdersService;
  readonly first: Instance;
  readonly dispatcher: Dispatcher;
  readonly receiver: Receiver;
  /** Every line the servers logged. */
  readonly logs: string[];
  /** Another instance of the program on the same database, with its own counter. */
  instance(): Promise<Instance>;
  shop(): Promise<Shop>;
  call(call: Call): Promise<Answer>;
  /** Makes a key as the owner and returns its token and id. */
  key(shop: Shop, scopes: readonly string[], more?: { name?: string; expiresAt?: string }): Promise<{ readonly token: string; readonly id: string; readonly publicId: string }>;
  place(shop: Shop): Promise<PlacedOrder>;
  /** Delivers every waiting outbox event the webhooks listen to. */
  settle(): Promise<void>;
  /** Sends what is due and waits for it. */
  deliver(): Promise<number>;
  rows<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]): Promise<T[]>;
  close(): Promise<void>;
}

export interface DevKitOptions {
  readonly fetch?: GuardedFetch;
  readonly guard?: Partial<FetchGuardConfig>;
}

export async function createDevKit(options: DevKitOptions = {}): Promise<DevKit> {
  const http = await createHttpKit();
  const td = http.h.td;
  const clock = http.h.clock;
  const receiver = await createReceiver();
  const orders = createOrdersService({ repository: createPostgresOrders(td.db, createCheckoutHold({ data: postgresHoldData, clock }), clock), clock });
  const fetch = options.fetch ?? createGuardedFetch({ resolve: () => Promise.resolve([PUBLIC_ADDRESS]), transport: transportTo(receiver), ...options.guard });
  const m26a = composeDevelopers({ db: td.db, clock, keyring: KEYRING, orders, catalog: http.catalog, fetch });
  const dispatcher = createDispatcher({ db: td.db, clock });
  for (const consumer of consumersOf([m26a.feature])) dispatcher.register(consumer);
  const logs: string[] = [];
  const instances: Instance[] = [];

  async function instance(): Promise<Instance> {
    const counter = createSharedCounter({ clock, store: createPostgresCounterStore(td.db) });
    const server = createHttpServer({
      authenticator: http.h.identity.authenticator,
      storeActors: http.stores,
      audit: createPostgresAudit({ db: td.db, clock }),
      idempotency: createPostgresIdempotency({ db: td.db, clock }),
      apiKeys: { keys: m26a.keys, counter },
      // The program's own request line, on stdout.
      telemetry: composeObservability({ instance: 'test', studio: undefined }).telemetry,
      messages: createMessageCatalog(mergeMessages(KERNEL_MESSAGES, IDENTITY_MESSAGES, STORES_MESSAGES, CATALOG_MESSAGES, ORDERS_MESSAGES, ...messagesOf([m26a.feature]))),
      logger: { level: 'trace', stream: { write: (line: string) => void logs.push(line) } },
    });
    await server.register(storeRoutes({ stores: http.stores }));
    await server.register(catalogRoutes({ catalog: http.catalog }));
    await server.register(ordersRoutes({ orders }));
    for (const plugin of routesOf([m26a.feature])) await server.register(plugin);
    await server.ready();
    const made = { server, counter };
    instances.push(made);
    return made;
  }

  const first = await instance();

  async function call(input: Call): Promise<Answer> {
    const request: InjectOptions = {
      method: input.method ?? 'GET',
      url: input.url,
      headers: { ...(input.token === undefined ? {} : { authorization: `Bearer ${input.token}` }), ...input.headers },
      ...(input.ip === undefined ? {} : { remoteAddress: input.ip }),
      ...(input.body === undefined ? {} : { payload: input.body }),
    };
    const response = await (input.instance ?? first).server.app.inject(request);
    await new Promise((resolve) => setImmediate(resolve));
    const text = response.body;
    return { status: response.statusCode, body: text.startsWith('{') ? (JSON.parse(text) as unknown) : undefined, text, headers: response.headers };
  }

  return {
    http,
    m26a,
    orders,
    first,
    dispatcher,
    receiver,
    logs,
    instance,
    call,
    async shop() {
      const merchant = await http.newMerchant();
      const zoneId = await http.zone(merchant, 0n);
      const made = await http.variant(merchant, { priceMinor: 10000n, stock: 1000 });
      return { merchant, base: `/v1/stores/${merchant.storeId}`, variantId: made.variantId, productId: made.productId, zoneId };
    },
    async key(shop, scopes, more = {}) {
      const made = await call({
        method: 'POST',
        url: `${shop.base}/api-keys`,
        token: shop.merchant.owner.sessionToken,
        body: { name: more.name ?? 'integration', scopes, ...(more.expiresAt === undefined ? {} : { expiresAt: more.expiresAt }) },
      });
      if (made.status !== 201) throw new Error(`no key: ${String(made.status)} ${made.text}`);
      const body = MADE_KEY.parse(made.body);
      return { token: body.token, id: body.key.id, publicId: body.key.publicId };
    },
    place(shop) {
      return orders.placeOrder({
        storeId: shop.merchant.storeId,
        checkoutSession: randomUUID(),
        idempotencyKey: randomUUID(),
        ip: freshIp(),
        channel: 'online_store',
        language: 'ar',
        customer: { name: 'سعد العتيبي', phone: freshPhone() },
        address: { city: 'الرياض', line1: 'شارع الملك فهد، مبنى 4' },
        request: { lines: [{ variantId: shop.variantId, quantity: 1 }], zoneId: shop.zoneId, paymentMethod: 'cod' },
      });
    },
    async settle() {
      for (let round = 0; round < 200; round += 1) {
        await dispatcher.runOnce();
        const waiting = await td.admin.query<{ type: string; last_error: string | null }>('SELECT type, last_error FROM outbox_events WHERE done_at IS NULL AND type = ANY($1) LIMIT 3', [consumersOf([m26a.feature]).flatMap((c) => c.types)]);
        if (waiting.rows.length === 0) return;
        if (waiting.rows.some((w) => w.last_error !== null)) throw new Error(`events failed: ${JSON.stringify(waiting.rows)}`);
      }
      throw new Error('the outbox did not settle');
    },
    async deliver() {
      const started = await m26a.worker.runDue();
      await m26a.worker.drain();
      return started;
    },
    async rows(sql: string, params: readonly unknown[] = []) {
      return (await td.admin.query(sql, [...params])).rows;
    },
    async close() {
      for (const made of instances) await made.server.close();
      await receiver.close();
      await http.close();
    },
  };
}
