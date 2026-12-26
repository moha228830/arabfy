// RTN-1: the merchant asks back delivered lines and quantities, and no more than was delivered, however many ask at once.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createShippingRig, deliveredOrder, type ShippingRig } from './kit.ts';

let t: ShippingRig;
beforeAll(async () => {
  t = await createShippingRig();
});
afterAll(async () => {
  await t.close();
});

describe('RTN-1: asking a return back', () => {
  it('asks back part of a delivered line and holds that part until it is decided', async () => {
    const o = await deliveredOrder(t, { lines: [{ priceMinor: 2000n, quantity: 3 }] });
    const asked = await t.orders.requestReturn(t.staff, o.orderId, { lines: [{ lineId: o.lineIds[0] ?? '', quantity: 2 }], reason: 'damaged' });
    expect(asked).toMatchObject({ status: 'requested', number: 1, reason: 'damaged', lines: [{ quantity: 2, receivedQuantity: null }] });
    await expect(t.orders.requestReturn(t.staff, o.orderId, { lines: [{ lineId: o.lineIds[0] ?? '', quantity: 2 }] })).rejects.toMatchObject({ code: 'returns.quantity_exceeds' });
    const rest = await t.orders.requestReturn(t.staff, o.orderId, { lines: [{ lineId: o.lineIds[0] ?? '', quantity: 1 }] });
    expect(rest.number).toBe(2);
  });

  it('gives a refused return\'s quantity back to be asked again', async () => {
    const o = await deliveredOrder(t, { lines: [{ priceMinor: 2000n, quantity: 1 }] });
    const first = await t.orders.requestReturn(t.staff, o.orderId, { lines: [{ lineId: o.lineIds[0] ?? '', quantity: 1 }] });
    await t.orders.decideReturn(t.staff, o.orderId, first.id, { approve: false, note: 'used' });
    const again = await t.orders.requestReturn(t.staff, o.orderId, { lines: [{ lineId: o.lineIds[0] ?? '', quantity: 1 }] });
    expect(again.number).toBe(2);
  });

  it('refuses what was not delivered, what is not a line of the order, an empty ask and a bad quantity', async () => {
    const o = await deliveredOrder(t, { lines: [{ priceMinor: 1000n, quantity: 1 }] });
    const line = o.lineIds[0] ?? '';
    await expect(t.orders.requestReturn(t.staff, o.orderId, { lines: [{ lineId: line, quantity: 2 }] })).rejects.toMatchObject({ code: 'returns.quantity_exceeds' });
    await expect(t.orders.requestReturn(t.staff, o.orderId, { lines: [{ lineId: line, quantity: 0 }] })).rejects.toMatchObject({ code: 'returns.quantity_invalid' });
    await expect(t.orders.requestReturn(t.staff, o.orderId, { lines: [{ lineId: '99999999-9999-4999-8999-999999999999', quantity: 1 }] })).rejects.toMatchObject({ code: 'returns.line_unknown' });
    await expect(t.orders.requestReturn(t.staff, o.orderId, { lines: [] })).rejects.toMatchObject({ code: 'returns.lines_invalid' });
  });

  it('refuses a line of an order whose parcel did not arrive, and an order whose money is not collected', async () => {
    const a = await t.variant();
    const b = await t.variant();
    const placed = await t.place({ lines: [{ variantId: a.variantId, quantity: 1 }, { variantId: b.variantId, quantity: 1 }], method: 'manual' });
    await t.confirm(placed.orderId);
    await t.orders.perform(t.staff, placed.orderId, { action: 'collect' });
    const detail = await t.orders.getOrder(t.staff, placed.orderId);
    const lineB = detail.lines.find((l) => l.variantId === b.variantId)?.id ?? '';
    const split = await t.orders.splitShipment(t.staff, placed.orderId, detail.shipments[0]?.id ?? '', [{ orderLineId: lineB, quantity: 1 }]);
    const [first, second] = split.shipments;
    await t.orders.performShipment(t.staff, placed.orderId, first?.id ?? '', { action: 'ship' });
    await t.orders.performShipment(t.staff, placed.orderId, first?.id ?? '', { action: 'deliver' });
    await expect(t.orders.requestReturn(t.staff, placed.orderId, { lines: [{ lineId: lineB, quantity: 1 }] })).rejects.toMatchObject({ code: 'returns.quantity_exceeds' });
    expect(second?.status).toBe('unfulfilled');
    const unpaid = await deliveredOrder(t, { lines: [{ priceMinor: 1000n, quantity: 1 }], stop: 'delivered' });
    await expect(t.orders.requestReturn(t.staff, unpaid.orderId, { lines: [{ lineId: unpaid.lineIds[0] ?? '', quantity: 1 }] })).rejects.toMatchObject({ code: 'returns.not_collected' });
  });

  it('never lets two asks at once hold more than was delivered', async () => {
    const o = await deliveredOrder(t, { lines: [{ priceMinor: 1000n, quantity: 2 }] });
    const line = o.lineIds[0] ?? '';
    const results = await Promise.allSettled([1, 2, 3, 4].map(() => t.orders.requestReturn(t.staff, o.orderId, { lines: [{ lineId: line, quantity: 1 }] })));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
    const held = await t.sql<{ n: string }>('SELECT coalesce(sum(quantity), 0)::text AS n FROM return_lines WHERE order_line_id = $1', [line]);
    expect(held[0]?.n).toBe('2');
  });

  it('the database refuses a return that holds more than was delivered, even in raw SQL', async () => {
    const o = await deliveredOrder(t, { lines: [{ priceMinor: 1000n, quantity: 1 }] });
    const ret = await t.orders.requestReturn(t.staff, o.orderId, { lines: [{ lineId: o.lineIds[0] ?? '', quantity: 1 }] });
    await expect(t.sql('UPDATE return_lines SET quantity = 2 WHERE return_id = $1', [ret.id])).rejects.toMatchObject({ code: '23514' });
  });
});
