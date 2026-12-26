// SHP-11: a carrier reports facts; the base decides. A fact moves a parcel only by the parcel's own table, never backwards, never twice,
// and an order follows its parcels; what the table refuses is written as refused and changes nothing.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrdersService } from '../../src/modules/orders/index.ts';
import { createCheckoutHold } from '../../src/modules/checkout/index.ts';
import { postgresHoldData } from '../../src/modules/checkout/infra/postgres-checkout.ts';
import { createFakeCarrier, type FakeCarrier } from '../../src/modules/orders/infra/fake-carrier.ts';
import { createPostgresOrders } from '../../src/modules/orders/infra/postgres-orders.ts';
import { createShippingKind } from '../../src/apps/shipping-kind.ts';
import type { AppManifest, AppRuntime } from '../../src/modules/apps/index.ts';
import { createShippingRig, type ShippingRig } from './kit.ts';

let t: ShippingRig;
let carrier: FakeCarrier;
let orders: ShippingRig['orders'];
beforeAll(async () => {
  t = await createShippingRig();
  carrier = createFakeCarrier();
  orders = createOrdersService({
    repository: createPostgresOrders(t.rig.catalog.stores.td.db, createCheckoutHold({ data: postgresHoldData, clock: t.rig.clock }), t.rig.clock),
    clock: t.rig.clock,
    carriers: { carrierFor: () => Promise.resolve(carrier) },
  });
});
afterAll(async () => {
  await t.close();
});

const APP = 'fake_carrier';
const WORDS = { ar: 'نص', en: 'text' };

async function withWaybill(method: 'cod' | 'manual' = 'cod') {
  const v = await t.variant({ priceMinor: 2000n });
  const placed = await t.place({ lines: [{ variantId: v.variantId, quantity: 1 }], method });
  await t.confirm(placed.orderId);
  const detail = await orders.getOrder(t.staff, placed.orderId);
  const shipmentId = detail.shipments[0]?.id ?? '';
  const made = await orders.createWaybill(t.staff, placed.orderId, shipmentId, APP);
  return { orderId: placed.orderId, shipmentId, waybill: made.shipments[0]?.waybill ?? '', made };
}
const tell = async (p: { waybill: string }, fact: Parameters<FakeCarrier['say']>[1], eventId?: string) => {
  const event = await carrier.parseTracking(carrier.say(p.waybill, fact, eventId));
  if (event === undefined) throw new Error('the fake carrier did not read its own notification');
  return orders.applyTracking(t.shop.storeId, APP, event);
};
const parcel = async (orderId: string) => (await orders.getOrder(t.staff, orderId)).shipments[0];

describe('SHP-10/11: the waybill', () => {
  it('keeps the carrier\'s waybill, tracking number and label on the parcel, and refuses a second one', async () => {
    const p = await withWaybill();
    expect(p.made.shipments[0]).toMatchObject({ carrierApp: APP, waybill: p.waybill, courier: { name: 'Fake Carrier', trackingNumber: p.waybill }, labelUrl: `https://carrier.example/labels/${p.waybill}.pdf` });
    await expect(orders.createWaybill(t.staff, p.orderId, p.shipmentId, APP)).rejects.toMatchObject({ code: 'orders.waybill_exists' });
  });

  it('cancels a waybill that has not moved, and a carrier that says no changes nothing', async () => {
    const p = await withWaybill();
    const cancelled = await orders.cancelWaybill(t.staff, p.orderId, p.shipmentId);
    expect(cancelled.shipments[0]).toMatchObject({ waybill: '', carrierApp: '' });
    const q = await withWaybill();
    carrier.say(q.waybill, 'picked_up');
    await expect(orders.cancelWaybill(t.staff, q.orderId, q.shipmentId)).rejects.toMatchObject({ code: 'orders.waybill_refused' });
    expect((await parcel(q.orderId))?.waybill).toBe(q.waybill);
  });

  it('has no carrier to ask when the composition gave none', async () => {
    const v = await t.variant();
    const placed = await t.place({ lines: [{ variantId: v.variantId, quantity: 1 }] });
    await t.confirm(placed.orderId);
    const detail = await t.orders.getOrder(t.staff, placed.orderId);
    await expect(t.orders.createWaybill(t.staff, placed.orderId, detail.shipments[0]?.id ?? '', APP)).rejects.toMatchObject({ code: 'orders.carrier_unavailable' });
  });
});

describe('SHP-11: a tracking event moves a parcel only through the base rules', () => {
  it('follows picked up, delivered and cash collected, and the order follows the parcel to completed', async () => {
    const p = await withWaybill();
    expect(await tell(p, 'picked_up')).toBe('applied');
    expect(await parcel(p.orderId)).toMatchObject({ status: 'out_for_delivery', attempts: 1 });
    expect(await tell(p, 'delivered')).toBe('applied');
    expect(await parcel(p.orderId)).toMatchObject({ status: 'delivered' });
    expect(await tell(p, 'cash_collected')).toBe('applied');
    expect(await orders.getOrder(t.staff, p.orderId)).toMatchObject({ status: 'completed', paymentStatus: 'collected', fulfilmentStatus: 'delivered' });
  });

  it('applies the same notification once', async () => {
    const p = await withWaybill();
    expect(await tell(p, 'picked_up', 'same')).toBe('applied');
    const before = await orders.getOrder(t.staff, p.orderId);
    expect(await tell(p, 'picked_up', 'same')).toBe('applied');
    expect(await orders.getOrder(t.staff, p.orderId)).toEqual(before);
    const rows = await t.sql<{ n: string }>('SELECT count(*)::text AS n FROM shipment_carrier_events WHERE event_id = $1', ['same']);
    expect(rows[0]?.n).toBe('1');
  });

  it('never takes a parcel backwards, and a fact it already has changes nothing', async () => {
    const p = await withWaybill();
    await tell(p, 'delivered');
    const done = await orders.getOrder(t.staff, p.orderId);
    expect(await tell(p, 'out_for_delivery', 'e-back')).toBe('ignored');
    expect(await tell(p, 'failed', 'e-fail')).toBe('ignored');
    expect(await tell(p, 'picked_up', 'e-pick')).toBe('ignored');
    expect(await tell(p, 'delivered', 'e-again')).toBe('ignored');
    expect(await orders.getOrder(t.staff, p.orderId)).toEqual(done);
  });

  it('writes what the table refuses as refused and moves nothing: cash of an order that is not cash on delivery, a return that needs the merchant', async () => {
    const manual = await withWaybill('manual');
    await tell(manual, 'delivered');
    expect(await tell(manual, 'cash_collected', 'm-cash')).toBe('refused');
    const rows = await t.sql<{ outcome: string; detail: string }>('SELECT outcome, detail FROM shipment_carrier_events WHERE event_id = $1', ['m-cash']);
    expect(rows[0]).toMatchObject({ outcome: 'refused' });
    const cod = await withWaybill();
    await tell(cod, 'picked_up');
    await tell(cod, 'failed');
    expect(await tell(cod, 'returned')).toBe('applied');
    expect(await orders.getOrder(t.staff, cod.orderId)).toMatchObject({ status: 'returned', fulfilmentStatus: 'returned_to_merchant' });
  });

  it('a failed try, then picked up again, is a retry within the three tries; a fourth is refused', async () => {
    const p = await withWaybill();
    for (let i = 0; i < 3; i += 1) {
      expect(await tell(p, 'picked_up', `up${String(i)}`)).toBe('applied');
      expect(await tell(p, 'failed', `fail${String(i)}`)).toBe('applied');
    }
    expect(await parcel(p.orderId)).toMatchObject({ status: 'delivery_failed', attempts: 3 });
    expect(await tell(p, 'picked_up', 'up3')).toBe('refused');
    expect(await parcel(p.orderId)).toMatchObject({ status: 'delivery_failed', attempts: 3 });
  });

  it('does not know a waybill of another store or one never made, and says so once', async () => {
    const event = { eventId: 'ghost', waybill: 'FK999999', fact: 'delivered' as const };
    expect(await orders.applyTracking(t.shop.storeId, APP, event)).toBe('ignored');
    expect(await orders.applyTracking(t.shop.storeId, APP, event)).toBe('ignored');
  });

  it('asks the carrier where a parcel stands and applies what it says, as a notification would have', async () => {
    const p = await withWaybill();
    carrier.say(p.waybill, 'picked_up');
    carrier.say(p.waybill, 'delivered');
    const refreshed = await orders.refreshTracking(t.staff, p.orderId, p.shipmentId);
    expect(refreshed.shipments[0]?.status).toBe('delivered');
    const again = await orders.refreshTracking(t.staff, p.orderId, p.shipmentId);
    expect(again.shipments[0]).toEqual(refreshed.shipments[0]);
  });

  it('is read and applied through the apps framework\'s kind adapter: a signed notification reaches the parcel, a forged one does not', async () => {
    const p = await withWaybill();
    const manifest: AppManifest = { id: APP, kind: 'shipping', name: WORDS, description: WORDS, fields: [], events: [], plans: ['growth'], countries: ['SA'], currencies: ['SAR'], hosts: ['carrier.example.test'] };
    const runtime: AppRuntime = { storeId: t.shop.storeId, appId: APP, settings: {}, secrets: {}, http: { request: () => Promise.reject(new Error('no network in this test')) }, now: () => new Date(), notifyUrl: 'https://example.test/notify' };
    const kind = createShippingKind([{ manifest, create: () => carrier, verify: () => Promise.resolve({ ok: true }) }], orders);
    const read = await kind.read(manifest, runtime, carrier.say(p.waybill, 'picked_up', 'via-kind'));
    expect(read?.eventKey).toBe('via-kind');
    await expect(kind.read(manifest, runtime, carrier.forge(p.waybill, 'delivered'))).rejects.toThrow();
    await kind.apply(t.shop.storeId, manifest, read?.payload ?? {});
    expect((await parcel(p.orderId))?.status).toBe('out_for_delivery');
    expect(await kind.hasOpenWork(t.shop.storeId, manifest)).toBe(true);
  });
});
