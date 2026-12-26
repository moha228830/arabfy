// RTN-4: the order becomes «returned» only when everything delivered is back, once, with all the money back; and the old return after
// delivery still works for an order that was never asked back line by line.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createShippingRig, deliveredOrder, type ShippingRig } from './kit.ts';

let t: ShippingRig;
beforeAll(async () => {
  t = await createShippingRig();
});
afterAll(async () => {
  await t.close();
});

async function giveBack(orderId: string, lineId: string, quantity: number, disposition: 'restock' | 'write_off') {
  const ret = await t.orders.requestReturn(t.staff, orderId, { lines: [{ lineId, quantity }] });
  await t.orders.decideReturn(t.staff, orderId, ret.id, { approve: true });
  return t.orders.receiveReturn(t.staff, orderId, ret.id, { lines: [{ lineId, receivedQuantity: quantity, disposition }] });
}

describe('RTN-4: when the order is returned', () => {
  it('stays completed while part is back, and becomes returned with all its money back when the last unit comes', async () => {
    const o = await deliveredOrder(t, { lines: [{ priceMinor: 2000n, quantity: 2 }], discountMinor: 300n });
    const line = o.lineIds[0] ?? '';
    await giveBack(o.orderId, line, 1, 'restock');
    const half = await t.orders.getOrder(t.staff, o.orderId);
    expect(half).toMatchObject({ status: 'completed', paymentStatus: 'collected', returnOutcome: null });
    await giveBack(o.orderId, line, 1, 'write_off');
    const done = await t.orders.getOrder(t.staff, o.orderId);
    expect(done).toMatchObject({ status: 'returned', paymentStatus: 'refunded', fulfilmentStatus: 'delivered' });
    expect(done.returnOutcome).toMatchObject({ kind: 'after_delivery', restocked: true });
    const ledger = await t.sql<{ net: string }>("SELECT (sum(amount_minor) FILTER (WHERE kind = 'capture') - sum(amount_minor) FILTER (WHERE kind = 'refund'))::text AS net FROM payment_transactions WHERE order_id = $1", [o.orderId]);
    expect(ledger[0]?.net).toBe('0');
    const history = await t.sql<{ to_status: string }>("SELECT to_status FROM order_status_history WHERE order_id = $1 AND machine = 'order' ORDER BY seq", [o.orderId]);
    expect(history.at(-1)?.to_status).toBe('returned');
    await expect(t.orders.requestReturn(t.staff, o.orderId, { lines: [{ lineId: line, quantity: 1 }] })).rejects.toMatchObject({ code: 'returns.order_not_returnable' });
  });

  it('is not returned while a line that was delivered is still with the shopper, nor while a parcel has not arrived', async () => {
    const a = await t.variant({ priceMinor: 1000n });
    const b = await t.variant({ priceMinor: 1000n });
    const placed = await t.place({ lines: [{ variantId: a.variantId, quantity: 1 }, { variantId: b.variantId, quantity: 1 }], method: 'manual' });
    await t.confirm(placed.orderId);
    await t.orders.perform(t.staff, placed.orderId, { action: 'collect' });
    const detail = await t.orders.getOrder(t.staff, placed.orderId);
    const lineA = detail.lines.find((l) => l.variantId === a.variantId)?.id ?? '';
    const lineB = detail.lines.find((l) => l.variantId === b.variantId)?.id ?? '';
    const split = await t.orders.splitShipment(t.staff, placed.orderId, detail.shipments[0]?.id ?? '', [{ orderLineId: lineB, quantity: 1 }]);
    const [first, second] = split.shipments;
    await t.orders.performShipment(t.staff, placed.orderId, first?.id ?? '', { action: 'ship' });
    await t.orders.performShipment(t.staff, placed.orderId, first?.id ?? '', { action: 'deliver' });
    await giveBack(placed.orderId, lineA, 1, 'restock');
    expect((await t.orders.getOrder(t.staff, placed.orderId)).status).toBe('confirmed');
    await t.orders.performShipment(t.staff, placed.orderId, second?.id ?? '', { action: 'ship' });
    await t.orders.performShipment(t.staff, placed.orderId, second?.id ?? '', { action: 'deliver' });
    expect((await t.orders.getOrder(t.staff, placed.orderId)).status).toBe('completed');
    await giveBack(placed.orderId, lineB, 1, 'restock');
    expect((await t.orders.getOrder(t.staff, placed.orderId)).status).toBe('returned');
  });

  it('two receipts at once cannot both close the order', async () => {
    const o = await deliveredOrder(t, { lines: [{ priceMinor: 1500n, quantity: 2 }] });
    const line = o.lineIds[0] ?? '';
    const a = await t.orders.requestReturn(t.staff, o.orderId, { lines: [{ lineId: line, quantity: 1 }] });
    const b = await t.orders.requestReturn(t.staff, o.orderId, { lines: [{ lineId: line, quantity: 1 }] });
    await t.orders.decideReturn(t.staff, o.orderId, a.id, { approve: true });
    await t.orders.decideReturn(t.staff, o.orderId, b.id, { approve: true });
    const results = await Promise.allSettled([a, b].map((r) => t.orders.receiveReturn(t.staff, o.orderId, r.id, { lines: [{ lineId: line, receivedQuantity: 1, disposition: 'restock' }] })));
    expect(results.every((r) => r.status === 'fulfilled')).toBe(true);
    const outcomes = await t.sql<{ n: string }>('SELECT count(*)::text AS n FROM order_returns WHERE order_id = $1', [o.orderId]);
    expect(outcomes[0]?.n).toBe('1');
    expect((await t.orders.getOrder(t.staff, o.orderId)).status).toBe('returned');
  });

  it('the old return after delivery still works on an order nobody asked back, and writes its outcome', async () => {
    const o = await deliveredOrder(t, { lines: [{ priceMinor: 1500n, quantity: 1 }] });
    const done = await t.orders.perform(t.staff, o.orderId, { action: 'return_after', refundedToCustomer: true, restock: true });
    expect(done).toMatchObject({ status: 'returned', paymentStatus: 'refunded' });
    expect(done.returnOutcome).toMatchObject({ kind: 'after_delivery', restocked: true });
  });
});
