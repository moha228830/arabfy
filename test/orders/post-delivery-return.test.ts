// ORD-13: a return after delivery is refused without the merchant's tick that the money went back.
// With it: the payment is `refunded` with the amount recorded, and the stock comes back only if
// the merchant chose it.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DAY, closeRig, completedOrder, countOf, createOrdersRig, eventTypes, makeVariant, normalised, rowOf, stockOf, triple, place, drive, type OrdersRig } from './kit.ts';

let rig: OrdersRig;

beforeAll(async () => {
  rig = await createOrdersRig();
});
afterAll(async () => {
  await closeRig(rig);
});

describe('ORD-13: a return after delivery', () => {
  it('is refused without the tick that the money went back, and changes nothing', async () => {
    const variantId = await makeVariant(rig, { stock: 5 });
    const orderId = await completedOrder(rig, variantId);
    for (const body of [{ action: 'return_after' }, { action: 'return_after', refundedToCustomer: false }, { action: 'return_after', restock: true }] as const) {
      await expect(rig.orders.perform(rig.owner, orderId, body)).rejects.toMatchObject({ kind: 'invalid', code: 'orders.refund_required' });
    }
    expect(await triple(rig, orderId)).toBe('completed/delivered/collected/1');
    expect((await rowOf(rig, orderId)).refund_minor).toBeNull();
    expect(await stockOf(rig, variantId)).toBe(4);
  });

  it('with the tick: the order is returned, the payment refunded with its amount, and the stock stays out unless asked', async () => {
    const variantId = await makeVariant(rig, { stock: 5 });
    const orderId = await completedOrder(rig, variantId);
    const total = (await rowOf(rig, orderId)).total_minor;
    const done = await rig.orders.perform(rig.owner, orderId, { action: 'return_after', refundedToCustomer: true, restock: false, reason: 'damaged' });
    expect([done.status, done.fulfilmentStatus, done.paymentStatus]).toEqual(['returned', 'delivered', 'refunded']);
    expect(done.refund).toEqual({ amountMinor: total, at: rig.now() });
    expect(done.restocked).toBe(false);
    expect(await stockOf(rig, variantId)).toBe(4);
    expect(await countOf(rig, 'inventory_movements', "order_id = $1 AND reason = 'release'", [orderId])).toBe(0);
    expect(await eventTypes(rig, orderId)).toEqual(['order.created', 'order.status_changed', 'order.confirmed', 'order.status_changed', 'order.status_changed']);
  });

  it('gives the stock back, once, when the merchant chooses to', async () => {
    const variantId = await makeVariant(rig, { stock: 5 });
    const orderId = await completedOrder(rig, variantId);
    const done = await rig.orders.perform(rig.owner, orderId, { action: 'return_after', refundedToCustomer: true, restock: true });
    expect(done.restocked).toBe(true);
    expect(await stockOf(rig, variantId)).toBe(5);
    expect(await countOf(rig, 'inventory_movements', "order_id = $1 AND reason = 'release'", [orderId])).toBe(1);
    // Nothing more can be done to it: not a second return, not a second give back.
    await expect(rig.orders.perform(rig.owner, orderId, { action: 'return_after', refundedToCustomer: true, restock: true })).rejects.toMatchObject({ code: 'orders.transition_refused' });
    expect(await stockOf(rig, variantId)).toBe(5);
  });

  it('does not give the coupon back (the goods were delivered)', async () => {
    const variantId = await makeVariant(rig, { stock: 5 });
    const placed = await place(rig, { variantId, coupon: 'SAVE' });
    await drive(rig, placed.orderId, [{ action: 'confirm' }, { action: 'ship' }, { action: 'deliver' }, { action: 'collect' }]);
    await rig.orders.perform(rig.owner, placed.orderId, { action: 'return_after', refundedToCustomer: true, restock: true });
    expect(rig.hold.releaseCalls.get(placed.orderId)).toBeUndefined();
  });

  it('is possible only from a completed order', async () => {
    const variantId = await makeVariant(rig, { stock: 5 });
    const placed = await place(rig, { variantId });
    await drive(rig, placed.orderId, [{ action: 'confirm' }, { action: 'ship' }, { action: 'deliver' }]);
    await expect(rig.orders.perform(rig.owner, placed.orderId, { action: 'return_after', refundedToCustomer: true })).rejects.toMatchObject({ code: 'orders.transition_refused' });
  });

  it('is still possible long after the week of corrections, and counts against the number', async () => {
    const variantId = await makeVariant(rig, { stock: 5 });
    const orderId = await completedOrder(rig, variantId);
    rig.advance(40 * DAY);
    const done = await rig.orders.perform(rig.owner, orderId, { action: 'return_after', refundedToCustomer: true });
    expect(done.phoneReturns).toBe(1);
    expect(await countOf(rig, 'order_phone_returns', 'phone = $1 AND returns = 1', [done.customer.phone])).toBe(1);
    expect(normalised('0500000000')).toBe('+966500000000');
  });

  it('is held by the database: the refund cannot be recorded with another amount, or left out', async () => {
    const variantId = await makeVariant(rig, { stock: 5 });
    const orderId = await completedOrder(rig, variantId);
    const { sql } = await import('kysely');
    const stamp = async (tx: Parameters<Parameters<typeof rig.catalog.stores.td.db.withStore>[1]>[0]) =>
      sql`SELECT set_config('app.order_action', 'return_after', true), set_config('app.order_actor_kind', 'owner', true), set_config('app.order_actor_id', 'x', true)`.execute(tx);
    const withoutAmount = rig.catalog.stores.td.db.withStore(rig.shop.storeId, async (tx) => {
      await stamp(tx);
      await sql`UPDATE orders SET status = 'returned', payment_status = 'refunded' WHERE id = ${orderId}`.execute(tx);
    });
    await expect(withoutAmount).rejects.toMatchObject({ code: '23514' });
    const wrongAmount = rig.catalog.stores.td.db.withStore(rig.shop.storeId, async (tx) => {
      await stamp(tx);
      await sql`UPDATE orders SET status = 'returned', payment_status = 'refunded', refund_minor = 1, refunded_at = now() WHERE id = ${orderId}`.execute(tx);
    });
    await expect(wrongAmount).rejects.toMatchObject({ code: '23514' });
    expect(await triple(rig, orderId)).toBe('completed/delivered/collected/1');
  });
});
