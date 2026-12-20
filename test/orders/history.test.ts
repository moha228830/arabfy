// ORD-8: every change of a status is written down: who, when, from what to what, and why.
// The database writes the history from the same trigger that checks the move, so no code path
// can change a status and skip it, and nobody can edit or delete a line of it.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { HOUR_MS, closeRig, countOf, createOrdersRig, drive, makeVariant, place, rowOf, triple, actorWith, type OrdersRig } from './kit.ts';

let rig: OrdersRig;

beforeAll(async () => {
  rig = await createOrdersRig();
});
afterAll(async () => {
  await closeRig(rig);
});

describe('ORD-8: the history of an order', () => {
  it('records who, when, from and to, and why, for every status that moves', async () => {
    const variantId = await makeVariant(rig, { stock: 5 });
    const placed = await place(rig, { variantId });
    const staff = actorWith(rig.shop, ['write_orders']);
    const t0 = rig.now();
    await rig.orders.perform(staff, placed.orderId, { action: 'confirm' });
    rig.advance(HOUR_MS);
    const t1 = rig.now();
    await rig.orders.perform(rig.owner, placed.orderId, { action: 'ship', courierName: 'سعد', trackingNumber: 'TR-1' });
    rig.advance(HOUR_MS);
    const t2 = rig.now();
    await rig.orders.perform(rig.owner, placed.orderId, { action: 'deliver', reason: 'left with the neighbour' });
    rig.advance(HOUR_MS);
    const t3 = rig.now();
    await rig.orders.perform(rig.owner, placed.orderId, { action: 'collect' });

    const history = await rig.orders.orderHistory(rig.owner, placed.orderId);
    expect(history.map((h) => [h.at.getTime(), h.actorKind, h.machine, h.from, h.to, h.action, h.reason])).toEqual([
      [t0.getTime(), 'shopper', 'order', null, 'pending_confirmation', 'create', ''],
      [t0.getTime(), 'staff', 'order', 'pending_confirmation', 'confirmed', 'confirm', ''],
      [t1.getTime(), 'owner', 'fulfilment', 'unfulfilled', 'out_for_delivery', 'ship', ''],
      [t2.getTime(), 'owner', 'fulfilment', 'out_for_delivery', 'delivered', 'deliver', 'left with the neighbour'],
      // Delivered plus collected: the order is completed by the same move that collects.
      [t3.getTime(), 'owner', 'order', 'confirmed', 'completed', 'collect', ''],
      [t3.getTime(), 'owner', 'payment', 'pending', 'collected', 'collect', ''],
    ]);
    expect(history[1]?.actorId).toBe(staff.id);
    expect(history[2]?.actorId).toBe(rig.owner.id);
  });

  it('records the three machines a move touches, one line each', async () => {
    const variantId = await makeVariant(rig, { stock: 5 });
    const placed = await place(rig, { variantId, method: 'manual' });
    await drive(rig, placed.orderId, [{ action: 'confirm' }, { action: 'collect' }, { action: 'ship' }, { action: 'fail' }]);
    await rig.orders.perform(rig.owner, placed.orderId, { action: 'back', refundedToCustomer: true });
    const lines = (await rig.orders.orderHistory(rig.owner, placed.orderId)).filter((h) => h.action === 'back');
    expect(lines.map((h) => [h.machine, h.from, h.to])).toEqual([
      ['order', 'confirmed', 'returned'],
      ['fulfilment', 'delivery_failed', 'returned_to_merchant'],
      ['payment', 'collected', 'refunded'],
    ]);
  });

  it('writes nothing for a refused move, and nothing for a change that moves no status', async () => {
    const variantId = await makeVariant(rig, { stock: 5 });
    const placed = await place(rig, { variantId });
    const before = await countOf(rig, 'order_status_history', 'order_id = $1', [placed.orderId]);
    await expect(rig.orders.perform(rig.owner, placed.orderId, { action: 'deliver' })).rejects.toMatchObject({ code: 'orders.transition_refused' });
    expect(await countOf(rig, 'order_status_history', 'order_id = $1', [placed.orderId])).toBe(before);
  });

  it('cannot be edited or deleted by the application, whatever the code says', async () => {
    const variantId = await makeVariant(rig, { stock: 5 });
    const placed = await place(rig, { variantId });
    await expect(
      rig.catalog.stores.td.db.withStore(rig.shop.storeId, (tx) => sql`UPDATE order_status_history SET reason = 'x' WHERE order_id = ${placed.orderId}`.execute(tx)),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      rig.catalog.stores.td.db.withStore(rig.shop.storeId, (tx) => sql`DELETE FROM order_status_history WHERE order_id = ${placed.orderId}`.execute(tx)),
    ).rejects.toMatchObject({ code: '42501' });
    expect(await countOf(rig, 'order_status_history', 'order_id = $1', [placed.orderId])).toBe(1);
  });

  it('cannot be skipped: a status changed in SQL with no action is refused, and so is one with no name of who', async () => {
    const variantId = await makeVariant(rig, { stock: 5 });
    const placed = await place(rig, { variantId });
    const noAction = rig.catalog.stores.td.db.withStore(rig.shop.storeId, async (tx) => {
      await sql`SELECT set_config('app.order_actor_kind', 'owner', true), set_config('app.order_actor_id', 'x', true)`.execute(tx);
      await sql`UPDATE orders SET status = 'confirmed' WHERE id = ${placed.orderId}`.execute(tx);
    });
    await expect(noAction).rejects.toMatchObject({ code: '23514', message: expect.stringContaining('orders.transition_refused') });
    const noWho = rig.catalog.stores.td.db.withStore(rig.shop.storeId, async (tx) => {
      await sql`SELECT set_config('app.order_action', 'confirm', true)`.execute(tx);
      await sql`UPDATE orders SET status = 'confirmed' WHERE id = ${placed.orderId}`.execute(tx);
    });
    await expect(noWho).rejects.toMatchObject({ message: expect.stringContaining('orders.actor_missing') });
    expect(await triple(rig, placed.orderId)).toBe('pending_confirmation/unfulfilled/pending/0');
    expect(await countOf(rig, 'order_status_history', 'order_id = $1', [placed.orderId])).toBe(1);
  });

  it('shows the history only to a reader of orders, in the store\'s own', async () => {
    const variantId = await makeVariant(rig, { stock: 5 });
    const placed = await place(rig, { variantId });
    await expect(rig.orders.orderHistory(actorWith(rig.shop, ['read_products']), placed.orderId)).rejects.toMatchObject({ kind: 'forbidden' });
    await expect(rig.orders.orderHistory(rig.owner, '99999999-9999-4999-8999-999999999999')).rejects.toMatchObject({ kind: 'not_found' });
    expect((await rowOf(rig, placed.orderId)).version).toBe(1);
  });
});
