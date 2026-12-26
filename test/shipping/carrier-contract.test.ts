// SHP-10: one suite every carrier passes, the fake of the orders module and, from part B on, each carrier app (the fake may not be
// easier to satisfy than they are). A carrier makes a waybill with a label, cancels it, says where it stands and reads its own
// notification; it never touches the database and never moves a parcel. Each carrier brings a `Harness`: the way ITS server tells
// us about a parcel (a signed notification, a forged one, one signed but not understood).
import { describe, expect, it } from 'vitest';
import type { Carrier, CarrierParcel, TrackingFact, TrackingNotification } from '../../src/modules/orders/domain/carrier.ts';
import { createFakeCarrier } from '../../src/modules/orders/infra/fake-carrier.ts';

interface Harness {
  readonly carrier: Carrier;
  /** The carrier's server says that something happened to a waybill (what `status` answers from then on) and signs its notification. */
  said(waybill: string, fact: TrackingFact, eventId?: string): TrackingNotification;
  forged(waybill: string, fact: TrackingFact): TrackingNotification;
  unrecognised(): TrackingNotification;
}

const cases: readonly { readonly name: string; readonly make: () => Harness }[] = [
  {
    name: 'the fake carrier',
    make() {
      const fake = createFakeCarrier();
      return { carrier: fake, said: (w, f, e) => fake.say(w, f, e), forged: (w, f) => fake.forge(w, f), unrecognised: () => fake.unrecognised() };
    },
  },
];

const parcel = (reference: string): CarrierParcel => ({
  storeId: '11111111-1111-4111-8111-111111111111',
  reference,
  orderNumber: 1001,
  recipient: { name: 'سعد', phone: '+966500000001', city: 'الرياض', line1: 'شارع الملك فهد', line2: '', notes: '' },
  items: [{ title: 'قميص', quantity: 2 }],
  cashMinor: 12500n,
  currency: 'SAR',
  weightGrams: 800,
});

for (const { name, make } of cases) {
  describe(`SHP-10: ${name} keeps the carrier contract`, () => {
    it('makes a waybill with a tracking number and a label address, and the same one for the same reference', async () => {
      const { carrier } = make();
      const first = await carrier.createShipment(parcel('ref-1'));
      expect(first.waybill).not.toBe('');
      expect(first.trackingNumber).not.toBe('');
      expect(first.labelUrl).toMatch(/^https:\/\//u);
      expect(await carrier.createShipment(parcel('ref-1'))).toEqual(first);
      const other = await carrier.createShipment(parcel('ref-2'));
      expect(other.waybill).not.toBe(first.waybill);
    });

    it('cancels a waybill that has not moved, again with the same answer, and refuses one that was picked up', async () => {
      const h = make();
      const a = await h.carrier.createShipment(parcel('ref-a'));
      expect(await h.carrier.cancel(parcel('ref-a').storeId, a.waybill)).toEqual({ kind: 'cancelled' });
      expect(await h.carrier.cancel(parcel('ref-a').storeId, a.waybill)).toEqual({ kind: 'cancelled' });
      const b = await h.carrier.createShipment(parcel('ref-b'));
      h.said(b.waybill, 'picked_up');
      expect(await h.carrier.cancel(parcel('ref-b').storeId, b.waybill)).toMatchObject({ kind: 'refused' });
      expect(await h.carrier.cancel(parcel('ref-a').storeId, 'NO-SUCH')).toMatchObject({ kind: 'refused' });
    });

    it('says where a parcel stands: every fact so far, oldest first, and nothing for a parcel that did not move', async () => {
      const h = make();
      const w = await h.carrier.createShipment(parcel('ref-s'));
      expect(await h.carrier.status(parcel('ref-s').storeId, w.waybill)).toEqual([]);
      h.said(w.waybill, 'picked_up');
      h.said(w.waybill, 'delivered');
      expect(await h.carrier.status(parcel('ref-s').storeId, w.waybill)).toEqual(['picked_up', 'delivered']);
    });

    it('reads its own notification, and says the same event id for the same notification', async () => {
      const h = make();
      const w = await h.carrier.createShipment(parcel('ref-n'));
      const note = h.said(w.waybill, 'out_for_delivery', 'evt-7');
      const event = await h.carrier.parseTracking(note);
      expect(event).toMatchObject({ eventId: 'evt-7', waybill: w.waybill, fact: 'out_for_delivery' });
      expect(await h.carrier.parseTracking(note)).toEqual(event);
    });

    it('throws for a notification that is not signed by the carrier, and drops one it does not understand', async () => {
      const h = make();
      const w = await h.carrier.createShipment(parcel('ref-f'));
      await expect(h.carrier.parseTracking(h.forged(w.waybill, 'delivered'))).rejects.toThrow();
      expect(await h.carrier.parseTracking(h.unrecognised())).toBeUndefined();
    });

    it('never moves anything by itself: its answers are facts, and nothing in them is a state of a parcel', async () => {
      const h = make();
      const w = await h.carrier.createShipment(parcel('ref-x'));
      const note = h.said(w.waybill, 'cash_collected');
      const event = await h.carrier.parseTracking(note);
      expect(Object.keys(event ?? {}).toSorted()).toEqual(['eventId', 'fact', 'waybill']);
    });
  });
}
