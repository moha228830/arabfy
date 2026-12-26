// SHP-4: an order's shipments hold exactly what it ordered, the order's delivery status follows them, and the database says no to
// what the rules do not allow. The use-case side is exercised with the real orders module; the table-level rules with raw SQL.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createShippingRig, type ShippingRig } from './kit.ts';

let t: ShippingRig;
beforeAll(async () => {
  t = await createShippingRig();
});
afterAll(async () => {
  await t.close();
});

describe('SHP-4: every order is born with one draft shipment holding all its lines', () => {
  it('creates the shipment with the lines and their quantities', async () => {
    const a = await t.variant();
    const b = await t.variant();
    const placed = await t.place({ lines: [{ variantId: a.variantId, quantity: 2 }, { variantId: b.variantId, quantity: 3 }] });
    const shipments = await t.sql<{ id: string; status: string; attempts: number; number: number }>('SELECT id, status, attempts, number FROM shipments WHERE order_id = $1', [placed.orderId]);
    expect(shipments).toHaveLength(1);
    expect(shipments[0]).toMatchObject({ status: 'unfulfilled', attempts: 0, number: 1 });
    const lines = await t.sql<{ quantity: number }>('SELECT quantity FROM shipment_lines WHERE shipment_id = $1 ORDER BY quantity', [shipments[0]?.id]);
    expect(lines.map((l) => l.quantity)).toEqual([2, 3]);
  });
});

async function twoParcels(method: 'cod' | 'manual' = 'cod') {
  const a = await t.variant({ priceMinor: 3000n });
  const b = await t.variant({ priceMinor: 1000n });
  const placed = await t.place({ lines: [{ variantId: a.variantId, quantity: 2 }, { variantId: b.variantId, quantity: 1 }], method });
  await t.confirm(placed.orderId);
  const before = await t.orders.getOrder(t.staff, placed.orderId);
  const lineB = before.lines.find((l) => l.variantId === b.variantId)?.id ?? '';
  const split = await t.orders.splitShipment(t.staff, placed.orderId, before.shipments[0]?.id ?? '', [{ orderLineId: lineB, quantity: 1 }]);
  const [first, second] = split.shipments;
  return { orderId: placed.orderId, first: first?.id ?? '', second: second?.id ?? '', lineB, lineA: before.lines.find((l) => l.variantId === a.variantId)?.id ?? '' };
}
const move = (orderId: string, shipmentId: string, action: Parameters<ShippingRig['orders']['performShipment']>[3]['action'], extra: object = {}) =>
  t.orders.performShipment(t.staff, orderId, shipmentId, { action, ...extra });

describe('SHP-4: splitting and joining draft parcels', () => {
  it('splits a draft into two that together hold exactly what was ordered', async () => {
    const p = await twoParcels();
    const detail = await t.orders.getOrder(t.staff, p.orderId);
    expect(detail.shipments.map((s) => s.lines)).toEqual([[{ orderLineId: p.lineA, quantity: 2 }], [{ orderLineId: p.lineB, quantity: 1 }]]);
    expect(detail.fulfilmentStatus).toBe('unfulfilled');
  });

  it('refuses a split that asks for more than the parcel holds, for nothing, or that leaves it empty', async () => {
    const p = await twoParcels();
    await expect(t.orders.splitShipment(t.staff, p.orderId, p.first, [{ orderLineId: p.lineA, quantity: 3 }])).rejects.toMatchObject({ code: 'orders.split_quantity' });
    await expect(t.orders.splitShipment(t.staff, p.orderId, p.first, [{ orderLineId: p.lineA, quantity: 0 }])).rejects.toMatchObject({ code: 'orders.split_quantity' });
    await expect(t.orders.splitShipment(t.staff, p.orderId, p.first, [{ orderLineId: p.lineA, quantity: 2 }])).rejects.toMatchObject({ code: 'orders.split_leaves_nothing' });
    await expect(t.orders.splitShipment(t.staff, p.orderId, p.first, [])).rejects.toMatchObject({ code: 'orders.split_invalid' });
    await expect(t.orders.splitShipment(t.staff, p.orderId, p.first, [{ orderLineId: p.lineB, quantity: 1 }])).rejects.toMatchObject({ code: 'orders.split_quantity' });
  });

  it('joins two drafts back into one and keeps the lines whole', async () => {
    const p = await twoParcels();
    const joined = await t.orders.mergeShipments(t.staff, p.orderId, p.second, p.first);
    expect(joined.shipments.find((s) => s.id === p.first)?.lines).toEqual([{ orderLineId: p.lineA, quantity: 2 }, { orderLineId: p.lineB, quantity: 1 }]);
    expect(joined.shipments.find((s) => s.id === p.second)?.status).toBe('cancelled');
    await expect(t.orders.mergeShipments(t.staff, p.orderId, p.first, p.first)).rejects.toMatchObject({ code: 'orders.merge_same' });
  });

  it('does not let a parcel that left change its lines, even in raw SQL', async () => {
    const p = await twoParcels();
    await move(p.orderId, p.first, 'ship');
    await expect(t.sql('UPDATE shipment_lines SET quantity = 1 WHERE shipment_id = $1', [p.first])).rejects.toMatchObject({ code: '23514' });
    await expect(t.orders.splitShipment(t.staff, p.orderId, p.first, [{ orderLineId: p.lineA, quantity: 1 }])).rejects.toMatchObject({ code: 'orders.shipment_locked' });
  });

  it('refuses in the database a parcel that holds more than was ordered, or leaves a line out', async () => {
    const p = await twoParcels();
    await expect(t.sql('UPDATE shipment_lines SET quantity = 3 WHERE shipment_id = $1 AND order_line_id = $2', [p.first, p.lineA])).rejects.toMatchObject({ code: '23514' });
    await expect(t.sql('DELETE FROM shipment_lines WHERE shipment_id = $1', [p.second])).rejects.toMatchObject({ code: '23514' });
  });
});

describe('SHP-4: the order follows its parcels', () => {
  it('derives the delivery status and the attempts through a partial delivery, a failure and a retry', async () => {
    const p = await twoParcels();
    const state = async () => {
      const o = await t.orders.getOrder(t.staff, p.orderId);
      return `${o.fulfilmentStatus}/${String(o.deliveryAttempts)}`;
    };
    await move(p.orderId, p.first, 'prepare');
    expect(await state()).toBe('preparing/0');
    await move(p.orderId, p.first, 'ship', { courierName: 'Fake', trackingNumber: 'T1' });
    expect(await state()).toBe('out_for_delivery/1');
    await move(p.orderId, p.second, 'ship');
    await move(p.orderId, p.first, 'deliver');
    expect(await state()).toBe('out_for_delivery/1');
    await move(p.orderId, p.second, 'fail');
    expect(await state()).toBe('delivery_failed/1');
    await move(p.orderId, p.second, 'retry');
    expect(await state()).toBe('out_for_delivery/2');
    await move(p.orderId, p.second, 'deliver');
    expect(await state()).toBe('delivered/2');
    const history = await t.sql<{ action: string }>("SELECT action FROM order_status_history WHERE order_id = $1 AND machine = 'fulfilment' ORDER BY seq", [p.orderId]);
    expect(history.map((h) => h.action)).toEqual(['prepare', 'ship', 'fail', 'retry', 'deliver']);
  });

  it('refuses a move the parcel table does not have, and changes nothing', async () => {
    const p = await twoParcels();
    await expect(move(p.orderId, p.first, 'deliver')).rejects.toMatchObject({ kind: 'conflict', code: 'orders.shipment_transition_refused' });
    await expect(move(p.orderId, p.first, 'cancel')).rejects.toMatchObject({ code: 'orders.shipment_action_unknown' });
    await expect(move(p.orderId, '99999999-9999-4999-8999-999999999999', 'ship')).rejects.toMatchObject({ code: 'orders.shipment_not_found' });
    expect((await t.orders.getOrder(t.staff, p.orderId)).fulfilmentStatus).toBe('unfulfilled');
  });

  it('keeps a parcel from going back while another is still out, and gives its lines a new draft when one was delivered', async () => {
    const p = await twoParcels();
    await move(p.orderId, p.first, 'ship');
    await move(p.orderId, p.second, 'ship');
    await move(p.orderId, p.first, 'fail');
    await expect(move(p.orderId, p.first, 'back')).rejects.toMatchObject({ code: 'orders.shipment_transition_refused' });
    await move(p.orderId, p.second, 'deliver');
    const back = await move(p.orderId, p.first, 'back');
    expect(back.shipments.map((s) => s.status)).toEqual(['returned_to_merchant', 'delivered', 'unfulfilled']);
    expect(back.shipments[2]?.lines).toEqual([{ orderLineId: p.lineA, quantity: 2 }]);
    expect(back.fulfilmentStatus).toBe('out_for_delivery');
    await move(p.orderId, back.shipments[2]?.id ?? '', 'ship');
    const done = await move(p.orderId, back.shipments[2]?.id ?? '', 'deliver');
    expect(done.fulfilmentStatus).toBe('delivered');
  });

  it('returns the order only when every parcel is back, and gives the stock and the coupon back once', async () => {
    const p = await twoParcels();
    await move(p.orderId, p.first, 'ship');
    await move(p.orderId, p.second, 'ship');
    await move(p.orderId, p.first, 'fail');
    await move(p.orderId, p.second, 'fail');
    const half = await move(p.orderId, p.first, 'back');
    expect(half.status).toBe('confirmed');
    const all = await move(p.orderId, p.second, 'back');
    expect(all).toMatchObject({ status: 'returned', fulfilmentStatus: 'returned_to_merchant', paymentStatus: 'voided' });
    expect(all.returnOutcome).toMatchObject({ kind: 'undelivered', restocked: true });
  });

  it('only a confirmed order moves its parcels', async () => {
    const a = await t.variant();
    const placed = await t.place({ lines: [{ variantId: a.variantId, quantity: 1 }] });
    const detail = await t.orders.getOrder(t.staff, placed.orderId);
    await expect(move(placed.orderId, detail.shipments[0]?.id ?? '', 'ship')).rejects.toMatchObject({ code: 'orders.shipment_transition_refused' });
  });
});
