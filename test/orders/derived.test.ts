// ORD-10: delivered plus collected makes the order `completed` in the very transaction that does
// the second of them, in either order. Nobody presses "completed"; the rule is in the database.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { closeRig, createOrdersRig, drive, eventTypes, makeVariant, place, rowOf, triple, type OrdersRig } from './kit.ts';

let rig: OrdersRig;

beforeAll(async () => {
  rig = await createOrdersRig();
});
afterAll(async () => {
  await closeRig(rig);
});

describe('ORD-10: the derived status', () => {
  it('completes a cash on delivery order when the collection is recorded after the delivery, in that transaction', async () => {
    const variantId = await makeVariant(rig, { stock: 3 });
    const placed = await place(rig, { variantId });
    await drive(rig, placed.orderId, [{ action: 'confirm' }, { action: 'ship' }, { action: 'deliver' }]);
    expect(await triple(rig, placed.orderId)).toBe('confirmed/delivered/pending/1');
    const done = await rig.orders.perform(rig.owner, placed.orderId, { action: 'collect' });
    // The answer of the very call already says completed.
    expect([done.status, done.fulfilmentStatus, done.paymentStatus]).toEqual(['completed', 'delivered', 'collected']);
    expect(await triple(rig, placed.orderId)).toBe('completed/delivered/collected/1');
    expect((await rowOf(rig, placed.orderId)).completed_at).toEqual(rig.now());
    expect(await eventTypes(rig, placed.orderId)).toEqual(['order.created', 'order.status_changed', 'order.confirmed', 'order.status_changed']);
  });

  it('completes a manual payment when the delivery comes after the collection', async () => {
    const variantId = await makeVariant(rig, { stock: 3 });
    const placed = await place(rig, { variantId, method: 'manual' });
    await drive(rig, placed.orderId, [{ action: 'confirm' }, { action: 'collect' }, { action: 'ship' }]);
    expect(await triple(rig, placed.orderId)).toBe('confirmed/out_for_delivery/collected/1');
    const done = await rig.orders.perform(rig.owner, placed.orderId, { action: 'deliver' });
    expect(done.status).toBe('completed');
    expect(done.allowedActions.toSorted()).toEqual(['fix_uncollect', 'fix_undeliver', 'return_after']);
  });

  it('does not complete on one of the two, and sends a status event only when the status changes', async () => {
    const variantId = await makeVariant(rig, { stock: 3 });
    const placed = await place(rig, { variantId, method: 'manual' });
    await drive(rig, placed.orderId, [{ action: 'confirm' }, { action: 'collect' }]);
    expect((await rowOf(rig, placed.orderId)).status).toBe('confirmed');
    await drive(rig, placed.orderId, [{ action: 'prepare' }, { action: 'ship' }]);
    expect(await eventTypes(rig, placed.orderId)).toEqual(['order.created', 'order.status_changed', 'order.confirmed']);
  });

  it('puts the status in the payload of the event, with the previous one and whether it is paid', async () => {
    const variantId = await makeVariant(rig, { stock: 3 });
    const placed = await place(rig, { variantId });
    await drive(rig, placed.orderId, [{ action: 'confirm' }, { action: 'ship' }, { action: 'deliver' }, { action: 'collect' }]);
    const r = await rig.admin.query<{ payload: Record<string, unknown>; entity_version: number }>(
      "SELECT payload, entity_version FROM outbox_events WHERE entity_id = $1 AND type = 'order.status_changed' ORDER BY created_at, id DESC",
      [placed.orderId],
    );
    const last = r.rows.find((e) => e.payload['status'] === 'completed');
    expect(last?.payload).toMatchObject({ status: 'completed', previousStatus: 'confirmed', paid: true, fulfilmentStatus: 'delivered', paymentStatus: 'collected', action: 'collect' });
    expect(last?.payload['itemIds']).toHaveLength(1);
  });

  it('is enforced by the database: a collect that says "confirmed" over a delivered order is refused', async () => {
    const variantId = await makeVariant(rig, { stock: 3 });
    const placed = await place(rig, { variantId });
    await drive(rig, placed.orderId, [{ action: 'confirm' }, { action: 'ship' }, { action: 'deliver' }]);
    const lie = rig.catalog.stores.td.db.withStore(rig.shop.storeId, async (tx) => {
      await sql`SELECT set_config('app.order_action', 'collect', true), set_config('app.order_actor_kind', 'owner', true), set_config('app.order_actor_id', 'x', true)`.execute(tx);
      await sql`UPDATE orders SET payment_status = 'collected' WHERE id = ${placed.orderId}`.execute(tx);
    });
    // The CHECK of the derived rule refuses it before the trigger's own comparison would.
    await expect(lie).rejects.toMatchObject({ code: '23514' });
    expect(await triple(rig, placed.orderId)).toBe('confirmed/delivered/pending/1');
    // And completed cannot be written by hand either.
    const hand = rig.catalog.stores.td.db.withStore(rig.shop.storeId, async (tx) => {
      await sql`SELECT set_config('app.order_action', 'collect', true), set_config('app.order_actor_kind', 'owner', true), set_config('app.order_actor_id', 'x', true)`.execute(tx);
      await sql`UPDATE orders SET status = 'completed' WHERE id = ${placed.orderId}`.execute(tx);
    });
    await expect(hand).rejects.toMatchObject({ code: '23514' });
  });

  it('turns a package back with the merchant into a returned order on its own, the money voided', async () => {
    const variantId = await makeVariant(rig, { stock: 3 });
    const placed = await place(rig, { variantId });
    await drive(rig, placed.orderId, [{ action: 'confirm' }, { action: 'ship' }, { action: 'fail' }]);
    const back = await rig.orders.perform(rig.owner, placed.orderId, { action: 'back' });
    expect([back.status, back.fulfilmentStatus, back.paymentStatus]).toEqual(['returned', 'returned_to_merchant', 'voided']);
  });
});
