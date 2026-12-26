// The carrier used in tests and in the demo (spec 18.7): it keeps its waybills and the facts it has about them in memory, signs the
// notifications it sends with a secret, and refuses what a carrier would refuse (cancelling a parcel that was picked up). It is not
// easier to satisfy than a real carrier: the one contract test (test/shipping/carrier-contract.test.ts) runs against it as against them.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { TRACKING_FACTS, type Carrier, type CarrierParcel, type CarrierWaybill, type TrackingEvent, type TrackingFact, type TrackingNotification } from '../domain/carrier.ts';

export const FAKE_SIGNATURE_HEADER = 'x-fake-signature';

export interface FakeCarrier extends Carrier {
  /** The carrier's server says a fact happened to a waybill: what `status` answers from now on, and the signed notification it sends. */
  say(waybill: string, fact: TrackingFact, eventId?: string): TrackingNotification;
  /** The same notification, signed by somebody who does not have the secret. */
  forge(waybill: string, fact: TrackingFact, eventId?: string): TrackingNotification;
  /** Signed rightly, about something this program does not read. */
  unrecognised(): TrackingNotification;
  readonly waybills: ReadonlyMap<string, { readonly reference: string; readonly cancelled: boolean }>;
}

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const sign = (secret: string, body: Uint8Array): string => createHmac('sha256', secret).update(body).digest('hex');

function notify(signedWith: string, waybill: string, fact: TrackingFact, eventId: string): TrackingNotification {
  const body = bytes(JSON.stringify({ id: eventId, waybill, fact }));
  return { body, headers: { [FAKE_SIGNATURE_HEADER]: sign(signedWith, body) } };
}

function fields(value: object): Readonly<Record<string, unknown>> {
  return Object.fromEntries(Object.entries(value));
}

export function createFakeCarrier(secret = 'fake-carrier-secret'): FakeCarrier {
  const byReference = new Map<string, CarrierWaybill>();
  const known = new Map<string, { reference: string; cancelled: boolean }>();
  const facts = new Map<string, TrackingFact[]>();
  let counter = 0;

  return {
    waybills: known,

    createShipment(parcel: CarrierParcel): Promise<CarrierWaybill> {
      const kept = byReference.get(parcel.reference);
      if (kept !== undefined) return Promise.resolve(kept);
      counter += 1;
      const waybill = `FK${String(100000 + counter)}`;
      const made: CarrierWaybill = { waybill, trackingNumber: waybill, courierName: 'Fake Carrier', labelUrl: `https://carrier.example/labels/${waybill}.pdf` };
      byReference.set(parcel.reference, made);
      known.set(waybill, { reference: parcel.reference, cancelled: false });
      return Promise.resolve(made);
    },

    cancel(_storeId, waybill) {
      const entry = known.get(waybill);
      if (entry === undefined) return Promise.resolve({ kind: 'refused', reason: 'unnamedwaybill' });
      if ((facts.get(waybill) ?? []).length > 0) return Promise.resolve({ kind: 'refused', reason: 'already_moving' });
      entry.cancelled = true;
      return Promise.resolve({ kind: 'cancelled' });
    },

    status: (_storeId, waybill) => Promise.resolve([...(facts.get(waybill) ?? [])]),

    parseTracking(notification): Promise<TrackingEvent | undefined> {
      const given = notification.headers[FAKE_SIGNATURE_HEADER] ?? '';
      const right = sign(secret, notification.body);
      if (given.length !== right.length || !timingSafeEqual(Buffer.from(given), Buffer.from(right))) return Promise.reject(new Error('the signature is not the carrier\'s'));
      let parsed: unknown;
      try {
        parsed = JSON.parse(new TextDecoder().decode(notification.body));
      } catch {
        return Promise.resolve(undefined);
      }
      if (typeof parsed !== 'object' || parsed === null) return Promise.resolve(undefined);
      const { id, waybill, fact } = fields(parsed);
      if (typeof id !== 'string' || typeof waybill !== 'string' || typeof fact !== 'string') return Promise.resolve(undefined);
      const named = TRACKING_FACTS.find((f) => f === fact);
      return Promise.resolve(named === undefined ? undefined : { eventId: id, waybill, fact: named });
    },

    say(waybill, fact, eventId) {
      facts.set(waybill, [...(facts.get(waybill) ?? []), fact]);
      return notify(secret, waybill, fact, eventId ?? `${waybill}:${fact}`);
    },

    forge: (waybill, fact, eventId) => notify('not-the-secret', waybill, fact, eventId ?? `${waybill}:${fact}`),

    unrecognised() {
      const body = bytes(JSON.stringify({ id: 'x', kind: 'something-else' }));
      return { body, headers: { [FAKE_SIGNATURE_HEADER]: sign(secret, body) } };
    },
  };
}
