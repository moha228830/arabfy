// Milestone 27 part C put together (spec 18.16): the pixel apps on the stores' pages, the WhatsApp channel of the
// notifications module, and cash-on-delivery confirmation. The apps are in src/apps; what decides is here in the base.
import { PIXEL_APPS, NOTIFICATION_APPS } from '../apps/catalogue.ts';
import { sendPurchase } from '../apps/pixels/meta-capi.ts';
import { TEMPLATES, verifyTokenOf } from '../apps/whatsapp/whatsapp.ts';
import type { FastifyInstance } from 'fastify';
import { OWNER_SCOPES, type Actor, type Scope } from '../kernel/actor.ts';
import type { Clock } from '../kernel/clock.ts';
import { currentStoreId, type Database, type Tx } from '../kernel/db/index.ts';
import { isAppError } from '../kernel/errors.ts';
import type { EventConsumer } from '../kernel/events/index.ts';
import { classifyHost, normalizeHostHeader } from '../kernel/http/hosts.ts';
import type { Dictionary, Language } from '../kernel/http/messages.ts';
import type { RoutePlugin } from '../kernel/http/routes.ts';
import { addPolicySources, storefrontCsp } from '../kernel/http/storefront-headers.ts';
import { storeOrigin, type UrlConfig } from '../kernel/http/urls.ts';
import type { AppsService } from '../modules/apps/index.ts';
import { createConfirmationsService, type ConfirmationsService } from '../modules/confirmations/index.ts';
import { CONFIRMATIONS_MESSAGES } from '../modules/confirmations/http/messages.ts';
import { confirmationRoutes } from '../modules/confirmations/http/routes.ts';
import { createPostgresConfirmations } from '../modules/confirmations/infra/postgres-confirmations.ts';
import type { CustomersService } from '../modules/customers/index.ts';
import { createWhatsappChannel, type WhatsappChannel } from '../modules/notifications/index.ts';
import { createPostgresWhatsapp } from '../modules/notifications/infra/postgres-whatsapp.ts';
import { whatsappRoutes } from '../modules/notifications/http/whatsapp-routes.ts';
import type { OrdersService } from '../modules/orders/index.ts';
import { createPixelsService, major, pixelFrame, pixelTag, withPixelFrame, PIXEL_FRAME_PATH, type PageEvent, type PixelsService, type StorePixels } from '../modules/pixels/index.ts';
import { pixelDoors, pixelRoutes } from '../modules/pixels/http/routes.ts';
import { createPostgresPixels } from '../modules/pixels/infra/postgres-pixels.ts';
import type { PixelPage } from '../modules/themes/application/storefront/types.ts';
import { logLine } from './log.ts';

export interface M27cStorefront {
  /** For the storefront's pages: the tag and the policy of a store with pixels. */
  pixels(storeId: string, page: PixelPage): Promise<{ readonly tag: string; readonly policy: string } | undefined>;
  /** Put on the storefront listener before its routes: the script, the claim and the tags of the checkout host's pages. */
  install(app: FastifyInstance, stores: { resolve(subdomain: string): Promise<{ readonly id: string; readonly status: string } | undefined> }): void;
}

export interface M27cComposition {
  readonly pixels: PixelsService;
  readonly whatsapp: WhatsappChannel<Tx>;
  readonly confirmations: ConfirmationsService;
  readonly consumers: readonly EventConsumer[];
  /** What runs on a timer beside the outbox. */
  readonly jobs: readonly { readonly name: string; run(): Promise<unknown> }[];
  readonly storefront: M27cStorefront;
  readonly plugins: readonly RoutePlugin[];
  readonly messages: Readonly<Record<Language, Dictionary>>;
}

export interface M27cInput {
  readonly db: Database;
  readonly clock: Clock;
  readonly urls: UrlConfig;
  readonly apps: Pick<AppsService, 'resolveApp' | 'get'>;
  readonly orders: Pick<OrdersService, 'perform'>;
  readonly customers: Pick<CustomersService, 'customerOfOrder'>;
  /** The review link of a delivered order (spec 18.15, from the reviews module): the delivered message carries it. */
  readonly reviewLink?: ((storeId: string, subdomain: string, orderId: string) => Promise<string | undefined>) | undefined;
}

const whatsappApp = (appId: string) => NOTIFICATION_APPS.find((a) => a.manifest.id === appId);

const log = (event: string, fields: Readonly<Record<string, unknown>>): void => logLine(event, fields);

const eventOf = (page: PixelPage): PageEvent => ({
  page: page.page,
  ...(page.product === undefined
    ? {}
    : { product: { id: page.product.id, value: page.product.amount === undefined || page.product.currency === undefined ? undefined : major(page.product.amount, page.product.currency), currency: page.product.currency } }),
});

/** The route's `:token`, when it has one. */
const tokenOf = (params: unknown): string | undefined =>
  typeof params === 'object' && params !== null && 'token' in params && typeof params.token === 'string' ? params.token : undefined;

/** An actor of the app, with exactly the scopes the step needs. */
const appActor = (storeId: string, id: string, scopes: readonly Scope[]): Actor => ({ kind: 'app', id, storeId, scopes: new Set(scopes.filter((s) => OWNER_SCOPES.has(s))) });

export function composeM27c(input: M27cInput): M27cComposition {
  const { db, clock, urls, apps, orders, customers } = input;

  const pixels = createPixelsService({
    repository: createPostgresPixels(db),
    definitions: PIXEL_APPS.map((a) => ({ appId: a.manifest.id, loader: a.loader, idField: a.idField, csp: (id: string) => a.csp(id) })),
    clock,
    log,
    events: {
      async send(storeId, event) {
        const found = await apps.resolveApp(storeId, 'meta_pixel', 'new');
        if (found === undefined) return undefined;
        return sendPurchase(found.runtime, { eventId: event.orderId, at: event.at, value: event.totalMinor, valueText: event.value, currency: event.currency, phone: event.phone, email: event.email });
      },
    },
  });

  let confirmations: ConfirmationsService | undefined;
  const { reviewLink } = input;
  const whatsapp = createWhatsappChannel({
    db,
    store: createPostgresWhatsapp(db),
    ...(reviewLink === undefined ? {} : { reviewLink: (_scope: Tx, order: { readonly id: string; readonly subdomain: string }) => {
      const storeId = currentStoreId();
      return storeId === undefined ? Promise.resolve(undefined) : reviewLink(storeId, order.subdomain, order.id);
    } }),
    urls,
    clock,
    log,
    senders: {
      async senderFor(storeId) {
        const found = await apps.resolveApp(storeId, 'whatsapp', 'new');
        return found === undefined ? undefined : whatsappApp(found.manifest.id)?.sender(found.runtime);
      },
    },
    outcome: async (_tx, outcome) => {
      const storeId = currentStoreId();
      if (outcome.kind === 'cod_confirm' && storeId !== undefined) await confirmations?.messageEnded(storeId, outcome);
    },
  });

  const messageStore = createPostgresWhatsapp(db);
  confirmations = createConfirmationsService({
    repository: createPostgresConfirmations(db),
    clock,
    log,
    ports: {
      async riskScore(storeId, orderId) {
        const found = await customers.customerOfOrder(appActor(storeId, 'whatsapp', ['read_customers', 'read_orders']), orderId);
        return found.risk?.score;
      },
      async act(storeId, orderId, action, actorId, reason) {
        try {
          await orders.perform(appActor(storeId, actorId, ['read_orders', 'write_orders']), orderId, { action, reason });
          return 'done';
        } catch (error) {
          // The table of moves refuses: the merchant, or time, moved the order first.
          if (isAppError(error) && error.code === 'orders.transition_refused') return 'moved';
          throw error;
        }
      },
      request: (tx, request) => whatsapp.requestConfirmation(tx, request),
      messageOf: (tx, messageId) => messageStore.byMessageId(tx, messageId),
      delivery: (tx, messageId, status) => messageStore.setDelivery(tx, messageId, status),
    },
  });
  const confirming = confirmations;

  const contextOf = (language: 'ar' | 'en', subdomain: string) => ({ language, subdomain, cookieDomain: urls.storesDomain.replace(/:\d+$/u, '') });
  const storefront: M27cStorefront = {
    async pixels(storeId, page) {
      const found = await pixels.forStore(storeId);
      if (found === undefined) return undefined;
      return { tag: pixelTag(found, eventOf(page), contextOf(page.language, page.subdomain)), policy: addPolicySources(storefrontCsp(urls), found.sources) };
    },
    install(app, stores) {
      void app.register(pixelDoors({ pixels, stores, urls, warn: log }));
      // The pages of the checkout host are the engine's own, and their addresses hold the order's secret token: no provider's
      // library runs on them. They carry a hidden frame of the store's own address instead, and their policy opens that frame only.
      app.addHook('onSend', async (request, reply, payload) => {
        const route = request.routeOptions.url;
        const kind = route === '/c/:token' ? 'checkout' : route === '/o/:store/:token' ? 'thanks' : route === '/track/:store' ? 'other' : undefined;
        if (kind === undefined || typeof payload !== 'string' || classifyHost(normalizeHostHeader(request.headers.host), urls).kind !== 'checkout') return payload;
        const subdomain = /href="\/checkout\.css\?s=([a-z0-9-]+)"/u.exec(payload)?.[1];
        const policy = reply.getHeader('content-security-policy');
        if (subdomain === undefined || typeof policy !== 'string') return payload;
        try {
          const store = await stores.resolve(subdomain);
          if (store === undefined || store.status !== 'active') return payload;
          const found: StorePixels | undefined = await pixels.forStore(store.id);
          if (found === undefined) return payload;
          const language = /<html lang="en"/u.test(payload) ? 'en' : 'ar';
          const token = tokenOf(request.params);
          const total = /name="seen_total" value="([0-9]{1,15})"/u.exec(payload)?.[1];
          const currency = total === undefined ? undefined : await pixels.currencyOf(store.id);
          const claim = kind === 'thanks' && token !== undefined ? await pixels.claimFor(store.id, token) : undefined;
          const query = new URLSearchParams(
            claim !== undefined
              ? { l: language, p: 'thanks', o: claim }
              : kind === 'checkout' && total !== undefined && currency !== undefined
                ? { l: language, p: 'checkout', v: String(major(total, currency)), c: currency }
                : { l: language },
          );
          const origin = storeOrigin(urls, subdomain);
          reply.header('content-security-policy', addPolicySources(policy, { script: [], connect: [], img: [], frame: [origin] }));
          return withPixelFrame(payload, pixelFrame(`${origin}${PIXEL_FRAME_PATH}?${query.toString()}`));
        } catch (error) {
          // A page is never lost for a pixel.
          log('pixels.tag_failed', { error: error instanceof Error ? error.name : 'unknown' });
          return payload;
        }
      });
    },
  };

  return {
    pixels,
    whatsapp,
    confirmations: confirming,
    consumers: [pixels.consumer, whatsapp.consumer, confirming.consumer],
    jobs: [
      { name: 'meta_server_events', run: () => pixels.sendDue() },
      { name: 'confirmations', run: () => confirming.runDue() },
      { name: 'whatsapp_messages', run: () => whatsapp.sendDue() },
    ],
    storefront,
    plugins: [
      pixelRoutes({ pixels }),
      confirmationRoutes({ confirmations: confirming }),
      whatsappRoutes({
        info: async (actor) => {
          const app = await apps.resolveApp(actor.storeId, 'whatsapp', 'setup');
          const verifyToken = app === undefined ? null : (verifyTokenOf(app.runtime) ?? null);
          return {
            installed: app !== undefined,
            webhookUrl: app?.runtime.notifyUrl ?? null,
            verifyToken,
            templates: TEMPLATES.map((t) => ({ name: t.name, params: t.params, buttons: t.buttons.map((b) => b.text), text: t.text })),
          };
        },
      }),
    ],
    messages: CONFIRMATIONS_MESSAGES,
  };
}

/** What the messaging app reports, applied by the confirmations. */
export const messageFactsOf = (m27c: M27cComposition): { status(storeId: string, messageId: string, status: 'sent' | 'delivered' | 'read' | 'failed'): Promise<void>; reply(storeId: string, messageId: string, answer: 'confirmed' | 'declined'): Promise<void> } => ({
  status: (storeId, messageId, status) => m27c.confirmations.messageStatus(storeId, messageId, status),
  reply: (storeId, messageId, answer) => m27c.confirmations.reply(storeId, messageId, answer),
});
