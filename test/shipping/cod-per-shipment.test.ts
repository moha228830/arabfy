// SHP-7: cash on delivery is collected per parcel. Each parcel's due is the order's total shared by the value of its lines; the order
// is collected (one capture of the whole total) only when every parcel that stayed is delivered with its cash in.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createShippingRig, type ShippingRig } from './kit.ts';

let t: ShippingRig;
beforeAll(async () => {
  t = await createShippingRig();
});
afterAll(async () => {
  await t.close();
});

const owner = () => ({ ...t.staff, kind: 'owner' as const });

async function parcels(method: 'cod' | 'manual' = 'cod') {
  const a = await t.variant({ priceMinor: 3333n });
  const b = await t.variant({ priceMinor: 1001n });
  const placed = await t.place({ lines: [{ variantId: a.variantId, quantity: 1 }, { variantId: b.variantId, quantity: 2 }], method });
  await t.confirm(placed.orderId);
  const before = await t.orders.getOrder(t.staff, placed.orderId);
  const lineB = before.lines.find((l) => l.variantId === b.variantId)?.id ?? '';
  const split = await t.orders.splitShipment(t.staff, placed.orderId, before.shipments[0]?.id ?? '', [{ orderLineId: lineB, quantity: 2 }]);
  return { orderId: placed.orderId, first: split.shipments[0]?.id ?? '', second: split.shipments[1]?.id ?? '', total: BigInt(split.totalMinor) };
}
const act = (orderId: string, shipmentId: string, action: 'ship' | 'deliver' | 'fail' | 'collect_cash' | 'uncollect_cash' | 'undeliver', extra: object = {}) =>
  t.orders.performShipment(t.staff, orderId, shipmentId, { action, ...extra });

describe('SHP-7: cash on delivery by parcel', () => {
  it('shares the total by the value of the lines, to the minor unit, with what is left on the parcel of the earliest line', async () => {
    const p = await parcels();
    const detail = await t.orders.getOrder(t.staff, p.orderId);
    const dues = detail.shipments.map((s) => BigInt(s.dueMinor));
    expect(dues.reduce((a, b) => a + b, 0n)).toBe(p.total);
    const gross = [3333n, 2002n];
    const floor = gross.map((g) => (p.total * g) / 5335n);
    expect(dues[1]).toBe(floor[1]);
    expect(dues[0]).toBe(p.total - (floor[1] ?? 0n));
  });

  it('collects the order only when the last parcel\'s cash is in, with one capture of the whole total', async () => {
    const p = await parcels();
    await act(p.orderId, p.first, 'ship');
    await act(p.orderId, p.second, 'ship');
    await act(p.orderId, p.first, 'deliver');
    const early = await act(p.orderId, p.first, 'collect_cash');
    expect(early).toMatchObject({ paymentStatus: 'pending', status: 'confirmed' });
    await act(p.orderId, p.second, 'deliver');
    const done = await act(p.orderId, p.second, 'collect_cash');
    expect(done).toMatchObject({ paymentStatus: 'collected', status: 'completed', fulfilmentStatus: 'delivered' });
    const ledger = await t.sql<{ kind: string; amount_minor: string }>('SELECT kind, amount_minor::text FROM payment_transactions WHERE order_id = $1', [p.orderId]);
    expect(ledger).toEqual([{ kind: 'capture', amount_minor: p.total.toString() }]);
  });

  it('refuses cash before delivery, cash twice, and cash on an order that is not cash on delivery', async () => {
    const p = await parcels();
    await act(p.orderId, p.first, 'ship');
    await expect(act(p.orderId, p.first, 'collect_cash')).rejects.toMatchObject({ code: 'orders.shipment_transition_refused' });
    await act(p.orderId, p.first, 'deliver');
    await act(p.orderId, p.first, 'collect_cash');
    await expect(act(p.orderId, p.first, 'collect_cash')).rejects.toMatchObject({ code: 'orders.shipment_transition_refused' });
    const manual = await parcels('manual');
    await act(manual.orderId, manual.first, 'ship');
    await act(manual.orderId, manual.first, 'deliver');
    await expect(act(manual.orderId, manual.first, 'collect_cash')).rejects.toMatchObject({ code: 'orders.shipment_transition_refused' });
  });

  it('gives a parcel\'s cash back only to the owner, with a reason, and only while the order is not collected', async () => {
    const p = await parcels();
    await act(p.orderId, p.first, 'ship');
    await act(p.orderId, p.first, 'deliver');
    await act(p.orderId, p.first, 'collect_cash');
    await expect(act(p.orderId, p.first, 'uncollect_cash', { reason: 'miscount' })).rejects.toMatchObject({ code: 'orders.owner_only' });
    await expect(t.orders.performShipment(owner(), p.orderId, p.first, { action: 'uncollect_cash' })).rejects.toMatchObject({ code: 'orders.reason_required' });
    const back = await t.orders.performShipment(owner(), p.orderId, p.first, { action: 'uncollect_cash', reason: 'miscount' });
    expect(back.shipments.find((s) => s.id === p.first)?.cashCollected).toBe(false);
  });

  it('a parcel that comes back does not owe its cash: the order is collected from the rest', async () => {
    const p = await parcels();
    await act(p.orderId, p.first, 'ship');
    await act(p.orderId, p.second, 'ship');
    await act(p.orderId, p.second, 'deliver');
    await act(p.orderId, p.first, 'fail');
    const back = await t.orders.performShipment(t.staff, p.orderId, p.first, { action: 'back' });
    const redraft = back.shipments.find((s) => s.status === 'unfulfilled');
    expect(redraft).toBeDefined();
    await act(p.orderId, redraft?.id ?? '', 'ship');
    await act(p.orderId, redraft?.id ?? '', 'deliver');
    await act(p.orderId, redraft?.id ?? '', 'collect_cash');
    const done = await act(p.orderId, p.second, 'collect_cash');
    expect(done).toMatchObject({ paymentStatus: 'collected', status: 'completed' });
  });

  it('the old collect button on a delivered order takes the cash of every parcel', async () => {
    const p = await parcels();
    await t.orders.perform(t.staff, p.orderId, { action: 'ship' });
    await t.orders.perform(t.staff, p.orderId, { action: 'deliver' });
    const done = await t.orders.perform(t.staff, p.orderId, { action: 'collect' });
    expect(done).toMatchObject({ paymentStatus: 'collected', status: 'completed' });
    expect(done.shipments.every((s) => s.cashCollected)).toBe(true);
  });
});
