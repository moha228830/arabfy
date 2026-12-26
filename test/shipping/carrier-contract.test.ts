// SHP-10 and CAR-3: one suite every carrier passes, the fake of the orders module and the three carrier apps (the fake may not be
// easier to satisfy than they are). A carrier makes a waybill with a label, cancels it, says where it stands and reads its own
// notification; it never touches the database and never moves a parcel. Each carrier brings a `Harness`: the way ITS server tells
// us about a parcel (a signed notification, a forged one, one signed but not understood) and what it can and cannot do (Aramex has no
// notifications and no cancellation, so it is held to saying so, not to doing them).
import { describe, expect, it } from 'vitest';
import { aramex } from '../../src/apps/aramex/aramex.ts';
import { BOSTA_SECRET_HEADER, bosta } from '../../src/apps/bosta/bosta.ts';
import { oto } from '../../src/apps/oto/oto.ts';
import type { Carrier, CarrierParcel, TrackingFact, TrackingNotification } from '../../src/modules/orders/domain/carrier.ts';
import { createFakeCarrier } from '../../src/modules/orders/infra/fake-carrier.ts';
import { aramexStub } from './stubs/aramex-stub.ts';
import { bostaStub } from './stubs/bosta-stub.ts';
import { aramexRuntime, bostaRuntime, otoRuntime, parcelOf, saudiParcel } from './stubs/carrier-kit.ts';
import { otoStub } from './stubs/oto-stub.ts';

interface Harness {
  readonly carrier: Carrier;
  readonly parcel: (reference: string) => CarrierParcel;
  /** The carrier's server says that something happened to a waybill (what `status` answers from then on) and signs its notification. */
  said(waybill: string, fact: TrackingFact, eventId?: string): TrackingNotification;
  forged(waybill: string, fact: TrackingFact): TrackingNotification;
  unrecognised(): TrackingNotification;
  /** The event id the carrier reports for the notification just said. */
  eventId(waybill: string, fact: TrackingFact, said?: string): string;
  /** What `status` answers after these facts were said, in order. */
  statusAfter(said: readonly TrackingFact[]): readonly TrackingFact[];
  /** A carrier that sends notifications. One that does not is held to reading none. */
  readonly pushes: boolean;
  /** A carrier that can cancel a waybill. One that cannot is held to refusing with a reason. */
  readonly cancels: boolean;
}

const cases: readonly { readonly name: string; readonly make: () => Harness }[] = [
  {
    name: 'the fake carrier',
    make() {
      const fake = createFakeCarrier();
      return { carrier: fake, parcel: (r) => saudiParcel(r), said: (w, f, e) => fake.say(w, f, e), forged: (w, f) => fake.forge(w, f), unrecognised: () => fake.unrecognised(), eventId: (w, f, s) => s ?? `${w}:${f}`, statusAfter: (s) => s, pushes: true, cancels: true };
    },
  },
  {
    name: 'the Bosta app',
    make() {
      const stub = bostaStub();
      const state: Record<TrackingFact, number> = { picked_up: 21, out_for_delivery: 41, delivered: 45, failed: 47, returned: 46, cash_collected: 45 };
      return {
        carrier: bosta.create(bostaRuntime(stub)),
        parcel: (r) => parcelOf(r),
        said: (w, f) => stub.say(w, f),
        forged: (w, f) => stub.notification(w, state[f], { headers: { [BOSTA_SECRET_HEADER]: 'not-the-secret-at-all' } }),
        unrecognised: () => stub.notification([...stub.deliveries.keys()][0] ?? '1', 48),
        eventId: (w, f) => stub.eventIdOf(w, state[f], stub.lastTimeStamp()),
        // Bosta knows the state a delivery is in, not its history; a delivery that carried cash is cash collected when it is delivered.
        statusAfter: (s) => (s.at(-1) === 'delivered' ? ['delivered', 'cash_collected'] : s.slice(-1)),
        pushes: true,
        cancels: true,
      };
    },
  },
  {
    name: 'the OTO app',
    make() {
      const stub = otoStub();
      return {
        carrier: oto.create(otoRuntime(stub)),
        parcel: (r) => saudiParcel(r),
        said: (w, f) => stub.say(w, f),
        forged: (w, f) => stub.webhook(w, stub.statusOf(f), { secret: 'not-the-secret-at-all' }),
        unrecognised: () => stub.webhook([...stub.orders.keys()][0] ?? 'x', 'shipmentCreated'),
        eventId: (w, f) => `${w}:${stub.statusOf(f)}:${String(stub.lastTimestamp())}`,
        statusAfter: (s) => s.slice(-1),
        pushes: true,
        cancels: true,
      };
    },
  },
  {
    name: 'the Aramex app',
    make() {
      const stub = aramexStub();
      const nothing: TrackingNotification = { body: new TextEncoder().encode('{}'), headers: {} };
      return {
        carrier: aramex.create(aramexRuntime(stub)),
        parcel: (r) => saudiParcel(r),
        said(w, f) {
          stub.update(w, stub.codeOf(f));
          return nothing;
        },
        forged: () => nothing,
        unrecognised: () => nothing,
        eventId: (w, f) => `${w}:${f}`,
        statusAfter: (s) => s,
        pushes: false,
        cancels: false,
      };
    },
  },
];

for (const { name, make } of cases) {
  describe(`SHP-10, CAR-3: ${name} keeps the carrier contract`, () => {
    it('makes a waybill with a tracking number and a label (an address, or a file it hands over), and the same one for the same reference', async () => {
      const { carrier, parcel } = make();
      const first = await carrier.createShipment(parcel('ref-1'));
      expect(first.waybill).not.toBe('');
      expect(first.trackingNumber).not.toBe('');
      if (first.labelUrl === '') {
        const file = await carrier.label?.(parcel('ref-1').storeId, first.waybill);
        expect(file?.contentType).toBe('application/pdf');
        expect(file?.bytes.byteLength).toBeGreaterThan(0);
      } else {
        expect(first.labelUrl).toMatch(/^https:\/\//u);
      }
      expect(await carrier.createShipment(parcel('ref-1'))).toEqual(first);
      const other = await carrier.createShipment(parcel('ref-2'));
      expect(other.waybill).not.toBe(first.waybill);
    });

    if (make().cancels) {
      it('cancels a waybill that has not moved, again with the same answer, and refuses one that was picked up', async () => {
        const h = make();
        const store = h.parcel('x').storeId;
        const a = await h.carrier.createShipment(h.parcel('ref-a'));
        expect(await h.carrier.cancel(store, a.waybill)).toEqual({ kind: 'cancelled' });
        expect(await h.carrier.cancel(store, a.waybill)).toEqual({ kind: 'cancelled' });
        const b = await h.carrier.createShipment(h.parcel('ref-b'));
        h.said(b.waybill, 'picked_up');
        expect(await h.carrier.cancel(store, b.waybill)).toMatchObject({ kind: 'refused' });
        expect(await h.carrier.cancel(store, 'NO-SUCH')).toMatchObject({ kind: 'refused' });
      });
    } else {
      it('refuses to cancel a waybill, always with a reason, because the carrier has no way to', async () => {
        const h = make();
        const store = h.parcel('x').storeId;
        const a = await h.carrier.createShipment(h.parcel('ref-a'));
        const answer = await h.carrier.cancel(store, a.waybill);
        expect(answer).toMatchObject({ kind: 'refused' });
        expect(answer.kind === 'refused' ? answer.reason : '').not.toBe('');
        expect(await h.carrier.cancel(store, 'NO-SUCH')).toMatchObject({ kind: 'refused' });
      });
    }

    it('says where a parcel stands: every fact so far, oldest first, and nothing for a parcel that did not move', async () => {
      const h = make();
      const store = h.parcel('x').storeId;
      const w = await h.carrier.createShipment(h.parcel('ref-s'));
      expect(await h.carrier.status(store, w.waybill)).toEqual([]);
      h.said(w.waybill, 'picked_up');
      h.said(w.waybill, 'delivered');
      expect(await h.carrier.status(store, w.waybill)).toEqual(h.statusAfter(['picked_up', 'delivered']));
    });

    if (make().pushes) {
      it('reads its own notification, and says the same event id for the same notification', async () => {
        const h = make();
        const w = await h.carrier.createShipment(h.parcel('ref-n'));
        const note = h.said(w.waybill, 'out_for_delivery', 'evt-7');
        const event = await h.carrier.parseTracking(note);
        expect(event).toMatchObject({ eventId: h.eventId(w.waybill, 'out_for_delivery', 'evt-7'), waybill: w.waybill, fact: 'out_for_delivery' });
        expect(await h.carrier.parseTracking(note)).toEqual(event);
      });

      it('throws for a notification that is not signed by the carrier, and drops one it does not understand', async () => {
        const h = make();
        const w = await h.carrier.createShipment(h.parcel('ref-f'));
        await expect(h.carrier.parseTracking(h.forged(w.waybill, 'delivered'))).rejects.toThrow();
        expect(await h.carrier.parseTracking(h.unrecognised())).toBeUndefined();
      });

      it('never moves anything by itself: its answers are facts, and nothing in them is a state of a parcel', async () => {
        const h = make();
        const w = await h.carrier.createShipment(h.parcel('ref-x'));
        const event = await h.carrier.parseTracking(h.said(w.waybill, 'delivered'));
        expect(Object.keys(event ?? {}).filter((k) => k !== 'occurredAt').toSorted()).toEqual(['eventId', 'fact', 'waybill']);
      });
    } else {
      it('reads no notification at all, whatever it holds, because the carrier sends none', async () => {
        const h = make();
        const w = await h.carrier.createShipment(h.parcel('ref-f'));
        expect(await h.carrier.parseTracking(h.said(w.waybill, 'delivered'))).toBeUndefined();
        expect(await h.carrier.parseTracking(h.forged(w.waybill, 'delivered'))).toBeUndefined();
        expect(await h.carrier.parseTracking(h.unrecognised())).toBeUndefined();
      });
    }
  });
}
