// The apps framework put together (spec 18.4): the merchant's steps and the one notification entry, on Postgres; the apps of
// src/apps; the keys in the store secrets vault under the keyring outside the database; and the guarded door out each app is given.
// Payments and apps need each other (an app's notification becomes a payment event; a payment asks which gateway the store has),
// so the payments service is bound after both exist, and the adapter reaches it through that binding. Orders and the carrier apps
// are the same: orders ask for a carrier (made here, before orders exist) and a carrier's word is applied by orders (bound after).
import type { Database } from '../kernel/db/index.ts';
import type { Clock } from '../kernel/clock.ts';
import { AppError } from '../kernel/errors.ts';
import { createGuardedFetch, type GuardedFetch } from '../kernel/http/fetch-guard.ts';
import type { Dictionary, Language } from '../kernel/http/messages.ts';
import type { RoutePlugin } from '../kernel/http/routes.ts';
import { platformOrigin, type UrlConfig } from '../kernel/http/urls.ts';
import { createAppHttp } from '../kernel/providers/app-http.ts';
import type { ProviderCalls } from '../kernel/providers/provider-calls.ts';
import { createSecretStore, type Keyring } from '../kernel/secrets/index.ts';
import { NOTIFICATION_APPS, PAYMENT_APPS, PIXEL_APPS, SHIPPING_APPS, TAX_INVOICE_APPS } from '../apps/catalogue.ts';
import { createNotificationsKind, type MessageFacts } from '../apps/notifications-kind.ts';
import { createTrackingKind } from '../apps/tracking-kind.ts';
import { createPaymentKind, createStoreProviders } from '../apps/payment-kind.ts';
import { createShippingKind, createStoreCarriers } from '../apps/shipping-kind.ts';
import { createStoreTaxInvoicers, createTaxInvoiceKind } from '../apps/tax-invoice-kind.ts';
import { createAppsService, type AppVault, type AppsService } from '../modules/apps/index.ts';
import { APPS_MESSAGES } from '../modules/apps/http/messages.ts';
import { appsRoutes } from '../modules/apps/http/routes.ts';
import { createPostgresApps } from '../modules/apps/infra/postgres-apps.ts';
import type { TaxInvoicers } from '../modules/einvoice/index.ts';
import { switchOnPaymentMethod } from '../modules/checkout/infra/owner-sql.ts';
import type { CarrierDirectory, OrdersService } from '../modules/orders/index.ts';
import type { InboundHandoff, PaymentsService, StoreProviders } from '../modules/payments/index.ts';

export interface AppsComposition {
  readonly apps: AppsService;
  readonly plugins: readonly RoutePlugin[];
  readonly messages: Readonly<Record<Language, Dictionary>>;
  /** The gateways stores installed, as the payments module wants them. */
  readonly storeProviders: StoreProviders;
  /** The legacy notification path hands a store's notification to the apps' entry through this. */
  readonly inbound: InboundHandoff;
  /** The carriers stores installed, as the orders module wants them (spec 18.7.1). */
  readonly carriers: CarrierDirectory;
  /** Call once the payments service exists. */
  bindPayments(payments: PaymentsService): void;
  /** Call once the orders service exists: a carrier's notifications are applied through it. */
  bindOrders(orders: OrdersService): void;
  /** The tax invoice apps stores installed, as the e-invoicing module wants them (spec 18.9). */
  readonly invoicers: TaxInvoicers;
  /** Call once the confirmations exist: what WhatsApp says about messages is applied through them. */
  bindMessageFacts(facts: MessageFacts): void;
  /** Call once the e-invoicing service exists: the app may not be removed while it has work open. */
  bindEinvoice(einvoice: { hasOpenWork(storeId: string): Promise<boolean> }): void;
}

export interface AppsInput {
  readonly db: Database;
  readonly clock: Clock;
  readonly urls: UrlConfig;
  readonly providers: ProviderCalls;
  /** Absent in a program with no secrets keys: apps can be listed, and nothing that needs a key works. */
  readonly keyring: Keyring | undefined;
  /** For a test: the fetch the apps reach the outside through (the stand-in of a provider's server). */
  readonly fetch?: GuardedFetch | undefined;
}

const NO_VAULT: AppVault = {
  put: () => Promise.reject(new AppError('unavailable', 'apps.vault_unavailable')),
  get: () => Promise.reject(new AppError('unavailable', 'apps.vault_unavailable')),
  remove: () => Promise.resolve(),
};

export function composeApps(input: AppsInput): AppsComposition {
  let payments: PaymentsService | undefined;
  const bound = (): PaymentsService => {
    if (payments === undefined) throw new Error('the payments service is not bound to the apps yet');
    return payments;
  };
  let orders: OrdersService | undefined;
  const ordersBound = (): OrdersService => {
    if (orders === undefined) throw new Error('the orders service is not bound to the apps yet');
    return orders;
  };
  let messageFacts: MessageFacts | undefined;
  const factsBound = (): MessageFacts => {
    if (messageFacts === undefined) throw new Error('the confirmations are not bound to the apps yet');
    return messageFacts;
  };
  let einvoice: { hasOpenWork(storeId: string): Promise<boolean> } | undefined;
  const einvoiceBound = (): { hasOpenWork(storeId: string): Promise<boolean> } => {
    if (einvoice === undefined) throw new Error('the e-invoicing service is not bound to the apps yet');
    return einvoice;
  };
  const fetch = input.fetch ?? createGuardedFetch();
  const apps = createAppsService({
    repository: createPostgresApps(input.db, switchOnPaymentMethod),
    manifests: [...PAYMENT_APPS, ...SHIPPING_APPS, ...TAX_INVOICE_APPS, ...PIXEL_APPS, ...NOTIFICATION_APPS].map((a) => a.manifest),
    kinds: [
      createPaymentKind(PAYMENT_APPS, { applyEvent: (s, m, e) => bound().applyEvent(s, m, e), hasOpenWork: (s, m) => bound().hasOpenWork(s, m) }),
      createShippingKind(SHIPPING_APPS, { applyTracking: (s, a, e) => ordersBound().applyTracking(s, a, e), hasOpenCarrierWork: (s, a) => ordersBound().hasOpenCarrierWork(s, a) }),
      createTaxInvoiceKind(TAX_INVOICE_APPS, { hasOpenWork: (s) => einvoiceBound().hasOpenWork(s) }),
      createTrackingKind(),
      createNotificationsKind(NOTIFICATION_APPS, { status: (s, m, st) => factsBound().status(s, m, st), reply: (s, m, an) => factsBound().reply(s, m, an) }),
    ],
    vault: input.keyring === undefined ? NO_VAULT : createSecretStore({ db: input.db, keyring: input.keyring }),
    httpFor: (manifest) => createAppHttp({ fetch, calls: input.providers }, manifest.id, manifest.hosts),
    publicApi: platformOrigin(input.urls),
    clock: input.clock,
  });
  const storeProviders = createStoreProviders(PAYMENT_APPS, apps);
  return {
    apps,
    plugins: [appsRoutes({ apps })],
    messages: APPS_MESSAGES,
    storeProviders,
    carriers: createStoreCarriers(SHIPPING_APPS, (storeId, appId, purpose) => apps.resolveApp(storeId, appId, purpose)),
    inbound: async (storeId, method, raw) => {
      if (method !== 'card') return false;
      const gateway = await apps.resolveGateway(storeId, method, 'settle');
      if (gateway === undefined) return false;
      await apps.receive({ storeId, appId: gateway.manifest.id, ...raw });
      return true;
    },
    bindPayments(service) {
      payments = service;
    },
    bindOrders(service) {
      orders = service;
    },
    invoicers: createStoreTaxInvoicers(TAX_INVOICE_APPS, (storeId, appId, purpose) => apps.resolveApp(storeId, appId, purpose)),
    bindMessageFacts(facts) {
      messageFacts = facts;
    },
    bindEinvoice(service) {
      einvoice = service;
    },
  };
}
