// RTN-2: a return moves forward only: asked, then approved or refused, then received; and each step is the merchant's alone.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createShippingRig, deliveredOrder, type ShippingRig } from './kit.ts';

let t: ShippingRig;
beforeAll(async () => {
  t = await createShippingRig();
});
afterAll(async () => {
  await t.close();
});

async function asked(quantity = 2) {
  const o = await deliveredOrder(t, { lines: [{ priceMinor: 2500n, quantity }] });
  const line = o.lineIds[0] ?? '';
  const ret = await t.orders.requestReturn(t.staff, o.orderId, { lines: [{ lineId: line, quantity: 1 }] });
  return { o, line, ret };
}

describe('RTN-2: the steps of a return', () => {
  it('goes asked, approved, received and each step is written with when', async () => {
    const { o, line, ret } = await asked();
    const approved = await t.orders.decideReturn(t.staff, o.orderId, ret.id, { approve: true, note: 'ok' });
    expect(approved).toMatchObject({ status: 'approved', decisionNote: 'ok' });
    expect(approved.decidedAt).not.toBeNull();
    const received = await t.orders.receiveReturn(t.staff, o.orderId, ret.id, { lines: [{ lineId: line, receivedQuantity: 1, disposition: 'restock' }] });
    expect(received).toMatchObject({ status: 'received', lines: [{ receivedQuantity: 1, disposition: 'restock' }] });
    expect(received.receivedAt).not.toBeNull();
  });

  it('refuses a step out of order, and changes nothing', async () => {
    const { o, line, ret } = await asked();
    await expect(t.orders.receiveReturn(t.staff, o.orderId, ret.id, { lines: [{ lineId: line, receivedQuantity: 1, disposition: 'restock' }] })).rejects.toMatchObject({ code: 'returns.transition_refused' });
    await t.orders.decideReturn(t.staff, o.orderId, ret.id, { approve: false });
    await expect(t.orders.decideReturn(t.staff, o.orderId, ret.id, { approve: true })).rejects.toMatchObject({ code: 'returns.transition_refused' });
    await expect(t.orders.receiveReturn(t.staff, o.orderId, ret.id, { lines: [{ lineId: line, receivedQuantity: 1, disposition: 'restock' }] })).rejects.toMatchObject({ code: 'returns.transition_refused' });
    const list = await t.orders.listReturns(t.staff, o.orderId);
    expect(list.map((r) => r.status)).toEqual(['refused']);
  });

  it('refuses a receipt that does not say every line, says more than was asked, or has no disposition', async () => {
    const { o, line, ret } = await asked();
    await t.orders.decideReturn(t.staff, o.orderId, ret.id, { approve: true });
    await expect(t.orders.receiveReturn(t.staff, o.orderId, ret.id, { lines: [] })).rejects.toMatchObject({ code: 'returns.lines_invalid' });
    await expect(t.orders.receiveReturn(t.staff, o.orderId, ret.id, { lines: [{ lineId: line, receivedQuantity: 2, disposition: 'restock' }] })).rejects.toMatchObject({ code: 'returns.received_invalid' });
    await expect(t.orders.receiveReturn(t.staff, o.orderId, ret.id, { lines: [Object.assign({ lineId: line, receivedQuantity: 1, disposition: 'restock' as const }, { disposition: 'sell' })] })).rejects.toMatchObject({ code: 'returns.disposition_invalid' });
    expect((await t.orders.listReturns(t.staff, o.orderId))[0]?.status).toBe('approved');
  });

  it('the database moves a return forward only, and writes what came back once', async () => {
    const { ret } = await asked();
    await expect(t.sql("UPDATE returns SET status = 'received', received_at = now() WHERE id = $1", [ret.id])).rejects.toMatchObject({ code: '23514' });
    await expect(t.sql("UPDATE return_lines SET received_quantity = 1, disposition = 'restock' WHERE return_id = $1", [ret.id])).rejects.toMatchObject({ code: '23514' });
  });

  it('an unknown or foreign return is not found', async () => {
    const { o } = await asked();
    await expect(t.orders.decideReturn(t.staff, o.orderId, '99999999-9999-4999-8999-999999999999', { approve: true })).rejects.toMatchObject({ code: 'returns.not_found' });
  });
});
