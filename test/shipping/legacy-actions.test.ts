// SHP-12: the old order buttons are shortcuts for every parcel. They give the result the old table said, or they refuse and change
// nothing when the parcels are not all in the state the button needs.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createShippingRig, type ShippingRig } from './kit.ts';

let t: ShippingRig;
beforeAll(async () => {
  t = await createShippingRig();
});
afterAll(async () => {
  await t.close();
});

async function split() {
  const a = await t.variant();
  const b = await t.variant();
  const placed = await t.place({ lines: [{ variantId: a.variantId, quantity: 1 }, { variantId: b.variantId, quantity: 1 }] });
  await t.confirm(placed.orderId);
  const before = await t.orders.getOrder(t.staff, placed.orderId);
  const lineB = before.lines.find((l) => l.variantId === b.variantId)?.id ?? '';
  const two = await t.orders.splitShipment(t.staff, placed.orderId, before.shipments[0]?.id ?? '', [{ orderLineId: lineB, quantity: 1 }]);
  return { orderId: placed.orderId, first: two.shipments[0]?.id ?? '', second: two.shipments[1]?.id ?? '' };
}

describe('SHP-12: the old buttons over many parcels', () => {
  it('ship, deliver and the rest move every parcel the same way', async () => {
    const p = await split();
    const out = await t.orders.perform(t.staff, p.orderId, { action: 'ship', courierName: 'Fake', trackingNumber: 'T-1' });
    expect(out.shipments.map((s) => s.status)).toEqual(['out_for_delivery', 'out_for_delivery']);
    expect(out.shipments.map((s) => s.courier.trackingNumber)).toEqual(['T-1', 'T-1']);
    expect(out.deliveryAttempts).toBe(1);
    const failed = await t.orders.perform(t.staff, p.orderId, { action: 'fail' });
    expect(failed.shipments.map((s) => s.status)).toEqual(['delivery_failed', 'delivery_failed']);
    const retried = await t.orders.perform(t.staff, p.orderId, { action: 'retry' });
    expect(retried).toMatchObject({ deliveryAttempts: 2, fulfilmentStatus: 'out_for_delivery' });
    const delivered = await t.orders.perform(t.staff, p.orderId, { action: 'deliver' });
    expect(delivered.shipments.map((s) => s.status)).toEqual(['delivered', 'delivered']);
  });

  it('refuses a button the parcels disagree with, and changes nothing', async () => {
    const p = await split();
    await t.orders.performShipment(t.staff, p.orderId, p.first, { action: 'ship' });
    await t.orders.performShipment(t.staff, p.orderId, p.first, { action: 'fail' });
    await t.orders.performShipment(t.staff, p.orderId, p.second, { action: 'ship' });
    const before = await t.orders.getOrder(t.staff, p.orderId);
    expect(before.fulfilmentStatus).toBe('out_for_delivery');
    await expect(t.orders.perform(t.staff, p.orderId, { action: 'deliver' })).rejects.toMatchObject({ kind: 'conflict', code: 'orders.use_shipment_buttons' });
    const after = await t.orders.getOrder(t.staff, p.orderId);
    expect(after.shipments).toEqual(before.shipments);
    expect(after.version).toBe(before.version);
  });

  it('cancel ends every parcel with the order', async () => {
    const p = await split();
    await t.orders.performShipment(t.staff, p.orderId, p.first, { action: 'prepare' });
    const done = await t.orders.perform(t.staff, p.orderId, { action: 'cancel' });
    expect(done.status).toBe('cancelled');
    expect(done.shipments.map((s) => s.status)).toEqual(['cancelled', 'cancelled']);
  });

  it('rejecting a waiting order cancels its draft parcel', async () => {
    const v = await t.variant();
    const placed = await t.place({ lines: [{ variantId: v.variantId, quantity: 1 }] });
    const done = await t.orders.perform(t.staff, placed.orderId, { action: 'reject' });
    expect(done.shipments.map((s) => s.status)).toEqual(['cancelled']);
  });

  it('the allowed parcel buttons follow the order and the parcel', async () => {
    const p = await split();
    const detail = await t.orders.getOrder(t.staff, p.orderId);
    expect(detail.shipmentActions[p.first]).toEqual(['prepare', 'ship']);
    await t.orders.performShipment(t.staff, p.orderId, p.first, { action: 'ship' });
    expect((await t.orders.getOrder(t.staff, p.orderId)).shipmentActions[p.first]).toEqual(['deliver', 'fail']);
  });
});
