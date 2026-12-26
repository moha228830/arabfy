// How the framework talks to a carrier app (spec 18.7): the adapter of the `shipping` kind, as payment-kind.ts is for gateways. It turns
// the framework's steps into the carrier's calls and the orders module's use cases: a carrier's notification is read and written once
// by the one inbound entry, and applied later as a FACT about a parcel, which the orders module checks against the parcel's own table.
// An app only answers; the base decides.
import { TRACKING_FACTS, type CarrierDirectory, type OrdersService, type TrackingEvent } from '../modules/orders/index.ts';
import type { AppManifest, AppRuntime, InboundMessage, KindAdapter, RawInbound } from '../modules/apps/index.ts';
import type { ShippingApp } from './types.ts';

function appOf(apps: readonly ShippingApp[], manifest: AppManifest): ShippingApp {
  const found = apps.find((a) => a.manifest.id === manifest.id);
  if (found === undefined) throw new Error(`no shipping app ${manifest.id}`);
  return found;
}

function eventOf(payload: Readonly<Record<string, unknown>>): TrackingEvent | undefined {
  const { eventId, waybill, fact } = payload;
  const known = TRACKING_FACTS.find((f) => f === fact);
  if (typeof eventId !== 'string' || typeof waybill !== 'string' || known === undefined) return undefined;
  return { eventId, waybill, fact: known };
}

export function createShippingKind(apps: readonly ShippingApp[], orders: Pick<OrdersService, 'applyTracking' | 'hasOpenCarrierWork'>): KindAdapter {
  return {
    kind: 'shipping',
    verify: (manifest, runtime) => appOf(apps, manifest).verify(runtime),

    async read(manifest: AppManifest, runtime: AppRuntime, raw: RawInbound): Promise<InboundMessage | undefined> {
      const event = await appOf(apps, manifest).create(runtime).parseTracking({ body: raw.body, headers: raw.headers, query: raw.query });
      if (event === undefined) return undefined;
      return { eventKey: event.eventId, occurredAt: event.occurredAt, payload: { eventId: event.eventId, waybill: event.waybill, fact: event.fact } };
    },

    async apply(storeId, manifest, payload) {
      const event = eventOf(payload);
      if (event === undefined) return;
      await orders.applyTracking(storeId, manifest.id, event);
    },

    hasOpenWork: (storeId, manifest) => orders.hasOpenCarrierWork(storeId, manifest.id),
  };
}

/** The carriers of the stores that installed a carrier app: made from that store's own settings and keys, for one use. */
export function createStoreCarriers(
  apps: readonly ShippingApp[],
  resolve: (storeId: string, appId: string, purpose: 'new' | 'settle') => Promise<{ readonly manifest: AppManifest; readonly runtime: AppRuntime } | undefined>,
): CarrierDirectory {
  return {
    async carrierFor(storeId, carrierApp, purpose = 'settle') {
      const found = await resolve(storeId, carrierApp, purpose);
      return found === undefined ? undefined : appOf(apps, found.manifest).create(found.runtime);
    },
  };
}
