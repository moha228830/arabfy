// The messaging features (spec 18.16): the pixel apps on the stores' pages, the WhatsApp channel of the
// notifications module, and cash-on-delivery confirmation. The apps are in src/apps; what decides is here in the base.
import { PIXEL_APPS, NOTIFICATION_APPS } from '../apps/catalogue.ts';
import { sendPurchase } from '../apps/pixels/meta-capi.ts';
import { TEMPLATES, verifyTokenOf } from '../apps/whatsapp/whatsapp.ts';
import { OWNER_SCOPES, type Actor, type Scope } from '../kernel/actor.ts';
import type { Clock } from '../kernel/clock.ts';
import { currentStoreId, type Database, type Tx } from '../kernel/db/index.ts';
import { isAppError } from '../kernel/errors.ts';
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
import { createPixelsService, major, pixelFrame, pixelTag, PIXEL_FRAME_PATH, type PageEvent, type PixelsService, type StorePixels } from '../modules/pixels/index.ts';
import type { PageEndSlot } from '../modules/checkout/http/page-end.ts';
import { pixelDoors, pixelRoutes } from '../modules/pixels/http/routes.ts';
import { createPostgresPixels } from '../modules/pixels/infra/postgres-pixels.ts';
import type { PixelPage } from '../modules/themes/application/storefront/types.ts';
import type { Feature } from './feature.ts';
import { logLine } from './log.ts';

export interface MessagingComposition {
  readonly pixels: PixelsService;
  readonly whatsapp: WhatsappChannel<Tx>;
  readonly confirmations: ConfirmationsService;
  /** The pixels, the WhatsApp channel and cash-on-delivery confirmation, in that order. */
  readonly features: readonly Feature[];
}

export interface MessagingInput {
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

/** An actor of the app, with exactly the scopes the step needs. */
const appActor = (storeId: string, id: string, scopes: readonly Scope[]): Actor => ({ kind: 'app', id, storeId, scopes: new Set(scopes.filter((s) => OWNER_SCOPES.has(s))) });

export function composeMessaging(input: MessagingInput): MessagingComposition {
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
  // The checkout host's pages hold the order's secret token in their address: no provider's library runs on them. They
  // carry a hidden frame of the store's own address instead, and their policy opens that frame only. The page's facts come
  // typed from the routes that draw it.
  const pageEnd: PageEndSlot = async (facts) => {
    const store = await db.resolveStore(facts.subdomain);
    if (store === undefined || store.status !== 'active' || (await pixels.forStore(store.id)) === undefined) return undefined;
    const claim = facts.page === 'thanks' && facts.token !== undefined ? await pixels.claimFor(store.id, facts.token) : undefined;
    const query = new URLSearchParams(
      claim !== undefined
        ? { l: facts.language, p: 'thanks', o: claim }
        : facts.page === 'checkout' && facts.total !== undefined
          ? { l: facts.language, p: 'checkout', v: String(major(facts.total.minor, facts.total.currency)), c: facts.total.currency }
          : { l: facts.language },
    );
    const origin = storeOrigin(urls, facts.subdomain);
    return { html: pixelFrame(`${origin}${PIXEL_FRAME_PATH}?${query.toString()}`), frameSources: [origin] };
  };

  const pixelsFeature: Feature = {
    id: 'pixels',
    routes: [pixelRoutes({ pixels })],
    consumers: [pixels.consumer],
    jobs: [{ name: 'meta_server_events', run: () => pixels.sendDue(), every: 'appsMs' }],
    storefront: {
      async themePixels(storeId, page) {
        const found: StorePixels | undefined = await pixels.forStore(storeId);
        if (found === undefined) return undefined;
        return { tag: pixelTag(found, eventOf(page), contextOf(page.language, page.subdomain)), policy: addPolicySources(storefrontCsp(urls), found.sources) };
      },
      // The script, the frame and the claim of a purchase, before the routes.
      install(app, { stores }) {
        void app.register(pixelDoors({ pixels, stores, urls, warn: log }));
      },
      pageEnd,
    },
  };
  const whatsappFeature: Feature = {
    id: 'whatsapp',
    routes: [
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
    consumers: [whatsapp.consumer],
    jobs: [{ name: 'whatsapp_messages', run: () => whatsapp.sendDue(), every: 'appsMs' }],
  };
  const confirmationsFeature: Feature = {
    id: 'confirmations',
    routes: [confirmationRoutes({ confirmations: confirming })],
    messages: CONFIRMATIONS_MESSAGES,
    consumers: [confirming.consumer],
    jobs: [{ name: 'confirmations', run: () => confirming.runDue(), every: 'appsMs' }],
  };

  // Order matters within one pass: a confirmation queued by its job goes out in the same pass of the WhatsApp sender.
  return { pixels, whatsapp, confirmations: confirming, features: [pixelsFeature, confirmationsFeature, whatsappFeature] };
}

/** What the messaging app reports, applied by the confirmations. */
export const messageFactsOf = (messaging: Pick<MessagingComposition, 'confirmations'>): { status(storeId: string, messageId: string, status: 'sent' | 'delivered' | 'read' | 'failed'): Promise<void>; reply(storeId: string, messageId: string, answer: 'confirmed' | 'declined'): Promise<void> } => ({
  status: (storeId, messageId, status) => messaging.confirmations.messageStatus(storeId, messageId, status),
  reply: (storeId, messageId, answer) => messaging.confirmations.reply(storeId, messageId, answer),
});
