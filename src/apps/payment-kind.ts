// How the framework talks to a payment app (spec 18.4): the adapter of the `payment` kind. It turns the framework's steps (check
// the keys, read a notification, do the recorded work, ask about open work) into the payment provider's calls and the payments
// module's use cases, and it makes a store's provider for the payments module. An app only ever answers; the payments module checks
// what it says against the hold and decides (the base decides, the app reports).
import { PAYMENT_METHOD_IDS } from '../modules/orders/index.ts';
import type { AppManifest, AppRuntime, InboundMessage, KindAdapter, RawInbound } from '../modules/apps/index.ts';
import { decodeEvent, encodeEvent, type PaymentProvider, type PaymentsService, type ProviderPurpose, type StoreProviders } from '../modules/payments/index.ts';
import type { PaymentApp } from './types.ts';

function appOf(apps: readonly PaymentApp[], manifest: AppManifest): PaymentApp {
  const found = apps.find((a) => a.manifest.id === manifest.id);
  if (found === undefined) throw new Error(`no payment app ${manifest.id}`);
  return found;
}

export function createPaymentKind(apps: readonly PaymentApp[], payments: Pick<PaymentsService, 'applyEvent' | 'hasOpenWork'>): KindAdapter {
  return {
    kind: 'payment',
    verify: (manifest, runtime) => appOf(apps, manifest).verify(runtime),

    async read(manifest: AppManifest, runtime: AppRuntime, raw: RawInbound): Promise<InboundMessage | undefined> {
      const event = await appOf(apps, manifest).create(runtime).parseNotification({ body: raw.body, headers: raw.headers, query: raw.query });
      if (event === undefined) return undefined;
      return { eventKey: event.eventId, occurredAt: event.occurredAt, payload: encodeEvent(event) };
    },

    async apply(storeId, manifest, payload) {
      const event = decodeEvent(payload);
      const method = manifest.method;
      if (event === undefined || method === undefined || !PAYMENT_METHOD_IDS.includes(method)) return;
      await payments.applyEvent(storeId, method, event);
    },

    hasOpenWork: (storeId, manifest) => (manifest.method === undefined ? Promise.resolve(false) : payments.hasOpenWork(storeId, manifest.method)),
  };
}

/** The payment providers of the stores that installed a gateway: made from that store's own settings and keys, for one use. */
export function createStoreProviders(
  apps: readonly PaymentApp[],
  gateways: { resolveGateway(storeId: string, method: 'card', purpose: ProviderPurpose): Promise<{ readonly manifest: AppManifest; readonly runtime: AppRuntime } | undefined> },
): StoreProviders {
  return {
    async providerFor(storeId, method, purpose): Promise<PaymentProvider | undefined> {
      if (method !== 'card') return undefined;
      const gateway = await gateways.resolveGateway(storeId, method, purpose);
      return gateway === undefined ? undefined : appOf(apps, gateway.manifest).create(gateway.runtime);
    },
  };
}
