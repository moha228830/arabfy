// ORD-23: a manual payment that was collected, then the order was cancelled or came back to the
// merchant: the payment is `refunded`, with the merchant's tick, and never stays `collected`.
// Without the tick nothing happens. A payment that was never collected is voided instead.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeRig, createOrdersRig, drive, makeVariant, place, rowOf, stockOf, triple, type OrdersRig } from './kit.ts';

let rig: OrdersRig;

beforeAll(async () => {
  rig = await createOrdersRig();
});
afterAll(async () => {
  await closeRig(rig);
});

async function manualOrder(variantId: string, steps: readonly Parameters<typeof drive>[2][number][]): Promise<string> {
  const placed = await place(rig, { variantId, method: 'manual' });
  await drive(rig, placed.orderId, steps);
  return placed.orderId;
}

describe('ORD-23: refund of a manual payment', () => {
  it('cancelling a collected order is refused without the tick, and with it the payment is refunded', async () => {
    const variantId = await makeVariant(rig, { stock: 4 });
    const orderId = await manualOrder(variantId, [{ action: 'confirm' }, { action: 'collect' }]);
    expect(await triple(rig, orderId)).toBe('confirmed/unfulfilled/collected/0');
    await expect(rig.orders.perform(rig.owner, orderId, { action: 'cancel' })).rejects.toMatchObject({ kind: 'invalid', code: 'orders.refund_required' });
    expect(await triple(rig, orderId)).toBe('confirmed/unfulfilled/collected/0');
    const done = await rig.orders.perform(rig.owner, orderId, { action: 'cancel', refundedToCustomer: true, reason: 'customer asked' });
    expect([done.status, done.paymentStatus]).toEqual(['cancelled', 'refunded']);
    expect(done.refund).toEqual({ amountMinor: (await rowOf(rig, orderId)).total_minor, at: rig.now() });
    expect(await stockOf(rig, variantId)).toBe(4);
  });

  it('a package that comes back after the collection is refunded, with the tick', async () => {
    const variantId = await makeVariant(rig, { stock: 4 });
    const orderId = await manualOrder(variantId, [{ action: 'confirm' }, { action: 'collect' }, { action: 'ship' }, { action: 'fail' }]);
    await expect(rig.orders.perform(rig.owner, orderId, { action: 'back' })).rejects.toMatchObject({ code: 'orders.refund_required' });
    const done = await rig.orders.perform(rig.owner, orderId, { action: 'back', refundedToCustomer: true });
    expect([done.status, done.fulfilmentStatus, done.paymentStatus]).toEqual(['returned', 'returned_to_merchant', 'refunded']);
    expect(await stockOf(rig, variantId)).toBe(4);
  });

  it('a package that comes back before any collection voids the payment, with no tick needed', async () => {
    const variantId = await makeVariant(rig, { stock: 4 });
    const orderId = await manualOrder(variantId, [{ action: 'confirm' }, { action: 'ship' }, { action: 'fail' }, { action: 'back' }]);
    expect(await triple(rig, orderId)).toBe('returned/returned_to_merchant/voided/1');
    expect((await rowOf(rig, orderId)).refund_minor).toBeNull();
  });

  it('never leaves collected money on an ended order, by any path (the database refuses it)', async () => {
    const variantId = await makeVariant(rig, { stock: 4 });
    const orderId = await manualOrder(variantId, [{ action: 'confirm' }, { action: 'collect' }]);
    await expect(
      rig.admin.query("UPDATE orders SET status = 'cancelled' WHERE id = $1", [orderId]),
    ).rejects.toThrow();
    await expect(
      rig.admin.query("UPDATE orders SET status = 'cancelled', payment_status = 'collected' WHERE id = $1", [orderId]),
    ).rejects.toThrow();
    expect(await triple(rig, orderId)).toBe('confirmed/unfulfilled/collected/0');
  });

  it('a manual payment can be collected before the delivery, and before the order is confirmed it cannot', async () => {
    const variantId = await makeVariant(rig, { stock: 4 });
    const placed = await place(rig, { variantId, method: 'manual' });
    await expect(rig.orders.perform(rig.owner, placed.orderId, { action: 'collect' })).rejects.toMatchObject({ code: 'orders.transition_refused' });
    await drive(rig, placed.orderId, [{ action: 'confirm' }, { action: 'collect' }, { action: 'prepare' }, { action: 'ship' }, { action: 'deliver' }]);
    expect(await triple(rig, placed.orderId)).toBe('completed/delivered/collected/1');
  });
});
