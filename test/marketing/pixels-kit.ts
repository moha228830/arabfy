// Shared set-up of the milestone 27 part C tests: the apps rig (a real database, the order service, a shop) on the growth
// plan, with the pixels, WhatsApp and confirmations composed exactly as main.ts composes them, Meta replaced by the fake.
import { composeCustomers } from '../../src/compose/customers.ts';
import { composeMessaging, messageFactsOf, type MessagingComposition } from '../../src/compose/messaging.ts';
import { createDispatcher, type Dispatcher } from '../../src/kernel/events/index.ts';
import { createPlansService } from '../../src/modules/plans/index.ts';
import { createPostgresPlans } from '../../src/modules/plans/infra/postgres-plans.ts';
import { closeRig, createAppsRig, makeVariant, URLS, type AppsRig } from '../apps/kit.ts';
import { freshPhone, place, type PlaceOptions } from '../orders/kit.ts';
import { admin as adminPrincipal } from '../stores/kit.ts';
import { ACCESS_TOKEN, APP_SECRET, CAPI_TOKEN, PHONE_ID, PIXEL_ID, WABA_ID, graphFake, type GraphFake } from './graph.ts';
import { consumersOf, jobsOf } from '../../src/compose/feature.ts';

export * from './graph.ts';
export { closeRig, freshPhone };

export interface MarketingRig extends AppsRig {
  readonly graph: GraphFake;
  readonly m27c: MessagingComposition;
  /** The review link the reviews module would give each order, by order id. */
  readonly reviewLinks: Map<string, string>;
  readonly dispatcher: Dispatcher;
  /** A new cash-on-delivery order (or as asked). */
  order(options?: Partial<PlaceOptions>): Promise<{ readonly orderId: string; readonly phone: string }>;
  /** Carries the outbox events to the consumers, then runs every job once. */
  pump(): Promise<void>;
  enableWhatsapp(): Promise<void>;
  enableMetaPixel(options?: { token?: boolean }): Promise<void>;
}

export async function createMarketingRig(): Promise<MarketingRig> {
  const graph = graphFake();
  const rig = await createAppsRig({ graph: graph.fetch });
  const stores = rig.catalog.stores;
  const db = stores.td.db;
  const clock = stores.clock;
  await createPlansService({ repository: createPostgresPlans(db), clock }).changePlan(adminPrincipal(), { accountId: rig.shop.owner.id, plan: 'growth' });
  const m23 = composeCustomers({ db, clock });
  // The reviews module's link, as main.ts passes it: a test names it with `reviewLinks`, none sends the plain template.
  const reviewLinks = new Map<string, string>();
  const m27c = composeMessaging({ db, clock, urls: URLS, apps: rig.composition.apps, orders: rig.orders, customers: m23.customers, reviewLink: (_storeId, _subdomain, orderId) => Promise.resolve(reviewLinks.get(orderId)) });
  rig.composition.bindMessageFacts(messageFactsOf(m27c));
  const dispatcher = createDispatcher({ db, clock });
  for (const consumer of consumersOf(m27c.features)) dispatcher.register(consumer);
  let variantId: string | undefined;
  const marketing: MarketingRig = Object.assign(rig, {
    graph,
    m27c,
    reviewLinks,
    dispatcher,
    async order(options: Partial<PlaceOptions> = {}) {
      variantId ??= await makeVariant(rig, { stock: 1000 });
      const phone = options.phone ?? freshPhone();
      const placed = await place(rig, { variantId, ...options, phone });
      return { orderId: placed.orderId, phone };
    },
    async pump() {
      await dispatcher.runOnce();
      for (const job of jobsOf(m27c.features)) await job.run();
      // A reply or a status recorded by the inbound door is applied by the apps' worker.
      await rig.composition.apps.runDue();
    },
    async enableWhatsapp() {
      const apps = rig.composition.apps;
      await apps.install(rig.merchant, 'whatsapp');
      await apps.configure(rig.merchant, 'whatsapp', { phone_number_id: PHONE_ID, business_account_id: WABA_ID, access_token: ACCESS_TOKEN, app_secret: APP_SECRET });
      await apps.enable(rig.merchant, 'whatsapp');
    },
    async enableMetaPixel(options: { token?: boolean } = {}) {
      const apps = rig.composition.apps;
      await apps.install(rig.merchant, 'meta_pixel');
      await apps.configure(rig.merchant, 'meta_pixel', { pixel_id: PIXEL_ID, ...(options.token === false ? {} : { access_token: CAPI_TOKEN }) });
      await apps.enable(rig.merchant, 'meta_pixel');
    },
  });
  return marketing;
}
