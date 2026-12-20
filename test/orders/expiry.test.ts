// ORD-6: an order past its time to confirm becomes `expired`, its payment `voided`, and its stock
// and coupon come back exactly once. The worker's use case is `expireDue`; it runs unscheduled here.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DAY, HOUR_MS, closeRig, countOf, createOrdersRig, eventTypes, holdState, makeShop, makeVariant, perform, place, rowOf, stockOf, type OrdersRig } from './kit.ts';

let rig: OrdersRig;

beforeAll(async () => {
  rig = await createOrdersRig();
});
afterAll(async () => {
  await closeRig(rig);
});

describe('ORD-6: an order past its time', () => {
  it('becomes expired with its payment voided, and gives back its stock and its coupon once', async () => {
    const variantId = await makeVariant(rig, { stock: 5 });
    const placed = await place(rig, { variantId, quantity: 2, coupon: 'SAVE' });
    expect(await stockOf(rig, variantId)).toBe(3);
    expect(await holdState(rig, placed.orderId)).toBe('held');

    rig.advance(24 * HOUR_MS);
    expect(await rig.orders.expireDue()).toEqual({ expired: 1 });

    const row = await rowOf(rig, placed.orderId);
    expect([row.status, row.fulfilment_status, row.payment_status]).toEqual(['expired', 'unfulfilled', 'voided']);
    expect(await stockOf(rig, variantId)).toBe(5);
    expect(await holdState(rig, placed.orderId)).toBe('released');
    expect(rig.hold.releaseCalls.get(placed.orderId)).toBe(1);
    expect(await countOf(rig, 'inventory_movements', "order_id = $1 AND reason = 'release'", [placed.orderId])).toBe(1);
    expect(await eventTypes(rig, placed.orderId)).toEqual(['order.created', 'order.status_changed']);

    // Run again: nothing is due, nothing is given back twice.
    expect(await rig.orders.expireDue()).toEqual({ expired: 0 });
    expect(await stockOf(rig, variantId)).toBe(5);
    expect(rig.hold.releaseCalls.get(placed.orderId)).toBe(1);
  });

  it('does nothing before the time is up, and acts at the very moment it is', async () => {
    const variantId = await makeVariant(rig, { stock: 2 });
    const placed = await place(rig, { variantId });
    rig.advance(24 * HOUR_MS - 1);
    expect(await rig.orders.expireDue()).toEqual({ expired: 0 });
    expect((await rowOf(rig, placed.orderId)).status).toBe('pending_confirmation');
    rig.advance(1);
    expect(await rig.orders.expireDue()).toEqual({ expired: 1 });
    expect((await rowOf(rig, placed.orderId)).status).toBe('expired');
  });

  it('leaves a confirmed order alone, however old', async () => {
    const variantId = await makeVariant(rig, { stock: 2 });
    const placed = await place(rig, { variantId });
    await perform(rig, placed.orderId, { action: 'confirm' });
    rig.advance(30 * DAY);
    expect(await rig.orders.expireDue()).toEqual({ expired: 0 });
    expect((await rowOf(rig, placed.orderId)).status).toBe('confirmed');
    expect(await stockOf(rig, variantId)).toBe(1);
  });

  it('expires the orders of every store, each in its own transaction', async () => {
    const other = await makeShop(rig.catalog);
    const mine = await makeVariant(rig, { stock: 3 });
    const theirs = await makeVariant(rig, { stock: 3, shop: other });
    const a = await place(rig, { variantId: mine });
    const b = await place(rig, { variantId: theirs, storeId: other.storeId });
    rig.advance(25 * HOUR_MS);
    expect(await rig.orders.expireDue()).toEqual({ expired: 2 });
    expect((await rowOf(rig, a.orderId)).status).toBe('expired');
    expect((await rowOf(rig, b.orderId)).status).toBe('expired');
    expect(await stockOf(rig, mine)).toBe(3);
    expect(await stockOf(rig, theirs)).toBe(3);
  });

  it('works in batches: `limit` bounds one run, the next run takes the rest', async () => {
    const variantId = await makeVariant(rig, { stock: 20 });
    const ids = await Promise.all([1, 2, 3, 4, 5].map(() => place(rig, { variantId })));
    rig.advance(25 * HOUR_MS);
    expect(await rig.orders.expireDue(2)).toEqual({ expired: 2 });
    expect(await rig.orders.expireDue(10)).toEqual({ expired: 3 });
    for (const { orderId } of ids) expect((await rowOf(rig, orderId)).status).toBe('expired');
    expect(await stockOf(rig, variantId)).toBe(20);
  });

  it('keeps the deadline an order was made with: a new timeout reaches new orders only', async () => {
    const variantId = await makeVariant(rig, { stock: 5 });
    const old = await place(rig, { variantId });
    await rig.orders.updateSettings(rig.owner, { confirmTimeoutHours: 6 });
    const fresh = await place(rig, { variantId });
    rig.advance(7 * HOUR_MS);
    expect(await rig.orders.expireDue()).toEqual({ expired: 1 });
    expect((await rowOf(rig, old.orderId)).status).toBe('pending_confirmation');
    expect((await rowOf(rig, fresh.orderId)).status).toBe('expired');
    const deadlines = await rig.admin.query<{ id: string; hours: string }>(
      'SELECT id, extract(epoch FROM confirm_deadline - created_at) / 3600 AS hours FROM orders WHERE id = ANY ($1)',
      [[old.orderId, fresh.orderId]],
    );
    expect(Object.fromEntries(deadlines.rows.map((r) => [r.id, Number(r.hours)]))).toEqual({ [old.orderId]: 24, [fresh.orderId]: 6 });
    await rig.orders.updateSettings(rig.owner, { confirmTimeoutHours: 24 });
    rig.advance(DAY);
    await rig.orders.expireDue();
  });

  it('writes who did it: the system, at the time, with the reason', async () => {
    const variantId = await makeVariant(rig, { stock: 1 });
    const placed = await place(rig, { variantId });
    rig.advance(25 * HOUR_MS);
    await rig.orders.expireDue();
    const history = await rig.orders.orderHistory(rig.owner, placed.orderId);
    expect(history.map((h) => [h.machine, h.from, h.to, h.action, h.actorKind, h.actorId])).toEqual([
      ['order', null, 'pending_confirmation', 'create', 'shopper', 'checkout'],
      ['order', 'pending_confirmation', 'expired', 'expire', 'system', 'expiry'],
      ['payment', 'pending', 'voided', 'expire', 'system', 'expiry'],
    ]);
    expect(history[1]?.reason).toBe('confirm_timeout');
  });

  it('does not touch a rejected order that is past its time (it has already ended)', async () => {
    const variantId = await makeVariant(rig, { stock: 1 });
    const placed = await place(rig, { variantId, coupon: 'SAVE' });
    await perform(rig, placed.orderId, { action: 'reject' });
    expect(await stockOf(rig, variantId)).toBe(1);
    rig.advance(25 * HOUR_MS);
    expect(await rig.orders.expireDue()).toEqual({ expired: 0 });
    expect(rig.hold.releaseCalls.get(placed.orderId)).toBe(1);
    expect(await countOf(rig, 'inventory_movements', "order_id = $1 AND reason = 'release'", [placed.orderId])).toBe(1);
  });
});
