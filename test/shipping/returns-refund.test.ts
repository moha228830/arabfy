// RTN-3: what came back goes back to the shipper's money by line, at the line's net price, and to the shelf or to the bin by line.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { returnLineAmount } from '../../src/modules/orders/domain/returns.ts';
import { createShippingRig, deliveredOrder, type ShippingRig } from './kit.ts';

let t: ShippingRig;
beforeAll(async () => {
  t = await createShippingRig();
});
afterAll(async () => {
  await t.close();
});

const level = async (variantId: string): Promise<number> => Number((await t.sql<{ available: number }>('SELECT available FROM inventory_levels WHERE variant_id = $1', [variantId]))[0]?.available);

async function receive(orderId: string, lines: readonly { lineId: string; quantity: number }[], got: readonly { lineId: string; receivedQuantity: number; disposition: 'restock' | 'write_off' }[], refundShipping = false) {
  const ret = await t.orders.requestReturn(t.staff, orderId, { lines, refundShipping });
  await t.orders.decideReturn(t.staff, orderId, ret.id, { approve: true });
  return t.orders.receiveReturn(t.staff, orderId, ret.id, { lines: got });
}

describe('RTN-3: the refund of a return', () => {
  it('restocks what is restocked, writes off the rest, and refunds the lines that came back at their price', async () => {
    const o = await deliveredOrder(t, { lines: [{ priceMinor: 3000n, quantity: 2 }, { priceMinor: 1000n, quantity: 3 }] });
    const a = o.lineIds[0] ?? '';
    const b = o.lineIds[1] ?? '';
    const before = [await level(o.variantIds[0] ?? ''), await level(o.variantIds[1] ?? '')];
    const done = await receive(o.orderId, [{ lineId: a, quantity: 2 }, { lineId: b, quantity: 1 }], [
      { lineId: a, receivedQuantity: 1, disposition: 'restock' },
      { lineId: b, receivedQuantity: 1, disposition: 'write_off' },
    ]);
    expect(done.refundedMinor).toBe('4000');
    expect(done.lines.map((l) => l.refundMinor)).toEqual(['3000', '1000']);
    expect([await level(o.variantIds[0] ?? ''), await level(o.variantIds[1] ?? '')]).toEqual([(before[0] ?? 0) + 1, before[1]]);
    const ledger = await t.sql<{ kind: string; amount_minor: string; refund_id: string | null }>("SELECT kind, amount_minor::text, refund_id FROM payment_transactions WHERE order_id = $1 AND kind = 'refund'", [o.orderId]);
    expect(ledger).toEqual([{ kind: 'refund', amount_minor: '4000', refund_id: done.refundId }]);
    const link = await t.sql<{ return_id: string }>('SELECT return_id FROM order_refunds WHERE id = $1', [done.refundId]);
    expect(link[0]?.return_id).toBe(done.id);
    const detail = await t.orders.getOrder(t.staff, o.orderId);
    expect(detail).toMatchObject({ status: 'completed', paymentStatus: 'collected' });
  });

  it('refunds at the net price when the order had a discount, to the minor unit, and every part adds up', async () => {
    const o = await deliveredOrder(t, { lines: [{ priceMinor: 1000n, quantity: 3 }, { priceMinor: 700n, quantity: 1 }], discountMinor: 1001n });
    const a = o.lineIds[0] ?? '';
    const b = o.lineIds[1] ?? '';
    const first = await receive(o.orderId, [{ lineId: a, quantity: 1 }], [{ lineId: a, receivedQuantity: 1, disposition: 'restock' }]);
    const second = await receive(o.orderId, [{ lineId: a, quantity: 2 }, { lineId: b, quantity: 1 }], [
      { lineId: a, receivedQuantity: 2, disposition: 'restock' },
      { lineId: b, receivedQuantity: 1, disposition: 'restock' },
    ]);
    const lines = [{ id: a, quantity: 3, lineTotalMinor: 3000n }, { id: b, quantity: 1, lineTotalMinor: 700n }];
    const expectA1 = returnLineAmount(1001n, lines, a, 0, 1);
    expect(BigInt(first.refundedMinor)).toBe(expectA1);
    const spent = BigInt(first.refundedMinor) + BigInt(second.refundedMinor);
    expect(spent).toBe(3700n - 1001n);
    const detail = await t.orders.getOrder(t.staff, o.orderId);
    expect(o.total - spent).toBe(BigInt(detail.deliveryMinor) + BigInt(detail.codFeeMinor));
  });

  it('gives the delivery fee back with a return once, and no more than the order charged', async () => {
    const o = await deliveredOrder(t, { lines: [{ priceMinor: 2000n, quantity: 2 }] });
    const line = o.lineIds[0] ?? '';
    const first = await receive(o.orderId, [{ lineId: line, quantity: 1 }], [{ lineId: line, receivedQuantity: 1, disposition: 'restock' }], true);
    expect(BigInt(first.refundShippingMinor)).toBeGreaterThan(0n);
    const detail = await t.orders.getOrder(t.staff, o.orderId);
    expect(first.refundedMinor).toBe((2000n + BigInt(detail.deliveryMinor)).toString());
    await expect(t.orders.requestReturn(t.staff, o.orderId, { lines: [{ lineId: line, quantity: 1 }], refundShipping: true })).rejects.toMatchObject({ code: 'returns.shipping_claimed' });
  });

  it('refunds nothing for a line that did not come back, and still closes the return', async () => {
    const o = await deliveredOrder(t, { lines: [{ priceMinor: 2000n, quantity: 2 }, { priceMinor: 500n, quantity: 1 }] });
    const a = o.lineIds[0] ?? '';
    const b = o.lineIds[1] ?? '';
    const done = await receive(o.orderId, [{ lineId: a, quantity: 1 }, { lineId: b, quantity: 1 }], [
      { lineId: a, receivedQuantity: 0, disposition: 'write_off' },
      { lineId: b, receivedQuantity: 1, disposition: 'restock' },
    ]);
    expect(done).toMatchObject({ status: 'received', refundedMinor: '500' });
    const none = await receive(o.orderId, [{ lineId: a, quantity: 1 }], [{ lineId: a, receivedQuantity: 0, disposition: 'write_off' }]);
    expect(none).toMatchObject({ status: 'received', refundId: null, refundedMinor: '0' });
  });

  it('is a refund of the partial kind with a return: an ordinary partial refund still takes the unit price and never the last money', async () => {
    const o = await deliveredOrder(t, { lines: [{ priceMinor: 1000n, quantity: 2 }] });
    await expect(t.orders.refundOrder(t.staff, o.orderId, { lines: [{ lineId: o.lineIds[0] ?? '', quantity: 2 }], shippingMinor: '500' })).rejects.toMatchObject({ code: 'payments.refund_everything_by_action' });
    const part = await t.orders.refundOrder(t.staff, o.orderId, { lines: [{ lineId: o.lineIds[0] ?? '', quantity: 1 }] });
    expect(part.refund.amountMinor).toBe('1000');
  });

  it('the database refuses a refund line of a return at any other price, and a refund of a return above what is refundable', async () => {
    const o = await deliveredOrder(t, { lines: [{ priceMinor: 1000n, quantity: 2 }] });
    const line = o.lineIds[0] ?? '';
    const ret = await t.orders.requestReturn(t.staff, o.orderId, { lines: [{ lineId: line, quantity: 1 }] });
    await expect(
      t.sql(
        `WITH r AS (INSERT INTO order_refunds (store_id, id, order_id, amount_minor, actor_kind, actor_id, at, return_id) VALUES ($1, gen_random_uuid(), $2, 999, 'owner', 'x', now(), $3) RETURNING id)
         INSERT INTO order_refund_lines (store_id, refund_id, line_id, quantity, amount_minor) SELECT $1, id, $4, 1, 999 FROM r`,
        [t.shop.storeId, o.orderId, ret.id, line],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });
});
