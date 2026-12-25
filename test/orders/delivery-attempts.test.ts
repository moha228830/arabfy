// ORD-14: the fourth delivery attempt, after three have failed, is refused. The counter goes up
// when the order is sent and when it is sent again; the database holds it to three.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { closeRig, createOrdersRig, drive, makeVariant, place, rowOf, triple, type OrdersRig } from './kit.ts';

let rig: OrdersRig;

beforeAll(async () => {
  rig = await createOrdersRig();
});
afterAll(async () => {
  await closeRig(rig);
});

describe('ORD-14: three attempts', () => {
  it('refuses the fourth attempt after three that failed, and still lets the order go back to the merchant', async () => {
    const variantId = await makeVariant(rig, { stock: 3 });
    const placed = await place(rig, { variantId });
    await drive(rig, placed.orderId, [{ action: 'confirm' }, { action: 'ship', courierName: 'Ali', trackingNumber: 'T-1' }]);
    expect(await triple(rig, placed.orderId)).toBe('confirmed/out_for_delivery/pending/1');
    await drive(rig, placed.orderId, [{ action: 'fail' }, { action: 'retry' }]);
    expect(await triple(rig, placed.orderId)).toBe('confirmed/out_for_delivery/pending/2');
    await drive(rig, placed.orderId, [{ action: 'fail' }, { action: 'retry' }]);
    expect(await triple(rig, placed.orderId)).toBe('confirmed/out_for_delivery/pending/3');
    await drive(rig, placed.orderId, [{ action: 'fail' }]);
    await expect(rig.orders.perform(rig.owner, placed.orderId, { action: 'retry' })).rejects.toMatchObject({ kind: 'conflict', code: 'orders.transition_refused' });
    expect(await triple(rig, placed.orderId)).toBe('confirmed/delivery_failed/pending/3');
    const detail = await rig.orders.getOrder(rig.owner, placed.orderId);
    expect(detail.allowedActions).toEqual(['back']);
    const back = await rig.orders.perform(rig.owner, placed.orderId, { action: 'back' });
    expect(back.status).toBe('returned');
    expect(back.deliveryAttempts).toBe(3);
  });

  it('counts a delivery that works after a failure: two attempts, completed', async () => {
    const variantId = await makeVariant(rig, { stock: 3 });
    const placed = await place(rig, { variantId });
    await drive(rig, placed.orderId, [{ action: 'confirm' }, { action: 'ship' }, { action: 'fail' }, { action: 'retry' }, { action: 'deliver' }, { action: 'collect' }]);
    expect(await triple(rig, placed.orderId)).toBe('completed/delivered/collected/2');
  });

  it('records the courier on the way out, and keeps it when the retry names none', async () => {
    const variantId = await makeVariant(rig, { stock: 3 });
    const placed = await place(rig, { variantId });
    await drive(rig, placed.orderId, [{ action: 'confirm' }, { action: 'prepare' }, { action: 'ship', courierName: ' Ali ', trackingNumber: 'T-1' }]);
    expect(await rig.orders.getOrder(rig.owner, placed.orderId)).toMatchObject({ courier: { name: 'Ali', trackingNumber: 'T-1' } });
    await drive(rig, placed.orderId, [{ action: 'fail' }, { action: 'retry', courierName: 'Omar' }]);
    expect(await rig.orders.getOrder(rig.owner, placed.orderId)).toMatchObject({ courier: { name: 'Omar', trackingNumber: 'T-1' } });
  });

  it('is held by the database: no write can make the counter four', async () => {
    const variantId = await makeVariant(rig, { stock: 3 });
    const placed = await place(rig, { variantId });
    await drive(rig, placed.orderId, [{ action: 'confirm' }, { action: 'ship' }, { action: 'fail' }, { action: 'retry' }, { action: 'fail' }, { action: 'retry' }, { action: 'fail' }]);
    const four = rig.catalog.stores.td.db.withStore(rig.shop.storeId, async (tx) => {
      await sql`SELECT set_config('app.order_action', 'retry', true), set_config('app.order_actor_kind', 'owner', true), set_config('app.order_actor_id', 'x', true)`.execute(tx);
      await sql`UPDATE orders SET fulfilment_status = 'out_for_delivery', delivery_attempts = 4 WHERE id = ${placed.orderId}`.execute(tx);
    });
    await expect(four).rejects.toMatchObject({ code: '23514' });
    await expect(rig.admin.query('UPDATE orders SET delivery_attempts = 4 WHERE id = $1', [placed.orderId])).rejects.toMatchObject({ code: '23514' });
    expect((await rowOf(rig, placed.orderId)).delivery_attempts).toBe(3);
  });

  it('keeps an order that is not yet shipped at zero attempts, and a direct delivery from preparing counts one', async () => {
    const variantId = await makeVariant(rig, { stock: 3 });
    const placed = await place(rig, { variantId });
    await drive(rig, placed.orderId, [{ action: 'confirm' }, { action: 'prepare' }]);
    expect((await rowOf(rig, placed.orderId)).delivery_attempts).toBe(0);
    await drive(rig, placed.orderId, [{ action: 'ship' }]);
    expect((await rowOf(rig, placed.orderId)).delivery_attempts).toBe(1);
  });
});
