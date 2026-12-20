// ORD-21: with auto-confirm on, an ordinary order is confirmed at once, in the same transaction
// as its creation; an order from a number that has had a return waits for the merchant. Off by
// default. The auto-confirmed order passes through the same machine and leaves its history.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeRig, countOf, createOrdersRig, drive, eventTypes, freshPhone, makeVariant, place, rowOf, stockOf, type OrdersRig } from './kit.ts';

let rig: OrdersRig;

beforeAll(async () => {
  rig = await createOrdersRig();
});
afterAll(async () => {
  await closeRig(rig);
});

async function returnedOrderOf(phone: string, variantId: string): Promise<void> {
  const placed = await place(rig, { variantId, phone });
  await drive(rig, placed.orderId, [{ action: 'confirm' }, { action: 'ship' }, { action: 'fail' }, { action: 'back' }]);
  expect((await rowOf(rig, placed.orderId)).status).toBe('returned');
}

describe('ORD-21: auto-confirm', () => {
  it('is off by default: the order waits', async () => {
    expect((await rig.orders.getSettings(rig.owner)).autoConfirm).toBe(false);
    const variantId = await makeVariant(rig);
    expect(await place(rig, { variantId })).toMatchObject({ status: 'pending_confirmation' });
  });

  it('confirms an ordinary order at once, with its history and events', async () => {
    await rig.orders.updateSettings(rig.owner, { autoConfirm: true });
    const variantId = await makeVariant(rig, { stock: 3 });
    const placed = await place(rig, { variantId });
    expect(placed.status).toBe('confirmed');
    const row = await rowOf(rig, placed.orderId);
    expect(row.confirmed_at).not.toBeNull();
    expect(await eventTypes(rig, placed.orderId)).toEqual(['order.created', 'order.status_changed', 'order.confirmed']);
    const history = await rig.admin.query<{ actor_kind: string; actor_id: string; to_status: string }>(
      'SELECT actor_kind, actor_id, to_status FROM order_status_history WHERE order_id = $1 ORDER BY id',
      [placed.orderId],
    );
    expect(history.rows).toEqual(expect.arrayContaining([{ actor_kind: 'system', actor_id: 'auto_confirm', to_status: 'confirmed' }]));
    expect(await stockOf(rig, variantId)).toBe(2);
  });

  it('leaves an order from a number that has had a return waiting for the merchant', async () => {
    await rig.orders.updateSettings(rig.owner, { autoConfirm: true });
    const variantId = await makeVariant(rig, { stock: 10 });
    const phone = freshPhone();
    await rig.orders.updateSettings(rig.owner, { autoConfirm: false });
    await returnedOrderOf(phone, variantId);
    await rig.orders.updateSettings(rig.owner, { autoConfirm: true });
    const again = await place(rig, { variantId, phone });
    expect(again.status).toBe('pending_confirmation');
    expect(await eventTypes(rig, again.orderId)).toEqual(['order.created']);
    // Another number is still confirmed.
    expect((await place(rig, { variantId })).status).toBe('confirmed');
  });

  it('counts a number that wrote its phone another way as the same number', async () => {
    const variantId = await makeVariant(rig, { stock: 10 });
    const phone = freshPhone();
    await rig.orders.updateSettings(rig.owner, { autoConfirm: false });
    await returnedOrderOf(phone, variantId);
    await rig.orders.updateSettings(rig.owner, { autoConfirm: true });
    expect((await place(rig, { variantId, phone: `+966${phone.slice(1)}` })).status).toBe('pending_confirmation');
  });

  it('does not treat a post-delivery return differently from one that never arrived: both count', async () => {
    const variantId = await makeVariant(rig, { stock: 10 });
    const phone = freshPhone();
    await rig.orders.updateSettings(rig.owner, { autoConfirm: false });
    const placed = await place(rig, { variantId, phone });
    await drive(rig, placed.orderId, [{ action: 'confirm' }, { action: 'ship' }, { action: 'deliver' }, { action: 'collect' }, { action: 'return_after', refundedToCustomer: true }]);
    expect(await countOf(rig, 'order_phone_returns', 'phone = $1', [(await rig.admin.query<{ phone: string }>('SELECT phone FROM orders WHERE id = $1', [placed.orderId])).rows[0]?.phone])).toBe(1);
    await rig.orders.updateSettings(rig.owner, { autoConfirm: true });
    expect((await place(rig, { variantId, phone })).status).toBe('pending_confirmation');
  });

  it('turning it off again returns to waiting', async () => {
    await rig.orders.updateSettings(rig.owner, { autoConfirm: false });
    const variantId = await makeVariant(rig);
    expect((await place(rig, { variantId })).status).toBe('pending_confirmation');
  });
});
