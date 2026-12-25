// ORD-25: the coupon use goes back when an order comes back, before delivery (`back`, both
// variants) or after it (`return_after`), and the uses stuck on orders that already came back
// are freed by the migration.
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeRig, createOrdersRig, drive, holdState, makeVariant, place, rowOf, type OrdersRig } from './kit.ts';

let rig: OrdersRig;
beforeAll(async () => {
  rig = await createOrdersRig();
});
afterAll(async () => {
  await closeRig(rig);
});

const OUT = [{ action: 'confirm' }, { action: 'ship' }, { action: 'fail' }] as const;

describe('ORD-25: a coupon use comes back with the order', () => {
  it('goes back when the package returns to the merchant unpaid', async () => {
    const placed = await place(rig, { variantId: await makeVariant(rig, { stock: 5 }), coupon: 'SAVE' });
    await drive(rig, placed.orderId, [...OUT, { action: 'back' }]);
    expect(await holdState(rig, placed.orderId)).toBe('released');
  });

  it('goes back when the package returns with money collected (the refund variant)', async () => {
    const placed = await place(rig, { variantId: await makeVariant(rig, { stock: 5 }), coupon: 'SAVE', method: 'manual' });
    await drive(rig, placed.orderId, [{ action: 'confirm' }, { action: 'collect' }, { action: 'ship' }, { action: 'fail' }, { action: 'back', refundedToCustomer: true }]);
    expect(await holdState(rig, placed.orderId)).toBe('released');
  });

  it('goes back when a delivered order is returned after delivery', async () => {
    const placed = await place(rig, { variantId: await makeVariant(rig, { stock: 5 }), coupon: 'SAVE' });
    await drive(rig, placed.orderId, [{ action: 'confirm' }, { action: 'ship' }, { action: 'deliver' }, { action: 'collect' }, { action: 'return_after', refundedToCustomer: true }]);
    expect(await holdState(rig, placed.orderId)).toBe('released');
    expect(rig.hold.releaseCalls.get(placed.orderId)).toBe(1);
  });

  it('keeps the use while the order is still on its way', async () => {
    const placed = await place(rig, { variantId: await makeVariant(rig, { stock: 5 }), coupon: 'SAVE' });
    await drive(rig, placed.orderId, [...OUT]);
    expect(await holdState(rig, placed.orderId)).toBe('held');
  });
});

describe('ORD-25: uses stuck from before', () => {
  it('the migration frees the redemptions of returned orders and leaves the others', async () => {
    const returned = await place(rig, { variantId: await makeVariant(rig, { stock: 5 }) });
    await drive(rig, returned.orderId, [...OUT, { action: 'back' }]);
    const live = await place(rig, { variantId: await makeVariant(rig, { stock: 5 }) });
    const couponId = randomUUID();
    const storeId = rig.shop.storeId;
    await rig.admin.query("INSERT INTO coupons (store_id, id, code, kind, amount) VALUES ($1, $2, 'STUCK', 'fixed', 100)", [storeId, couponId]);
    for (const orderId of [returned.orderId, live.orderId]) {
      await rig.admin.query('INSERT INTO coupon_redemptions (store_id, order_id, coupon_id, discount_amount, held_at) VALUES ($1, $2, $3, 100, now())', [storeId, orderId, couponId]);
    }
    expect((await rowOf(rig, returned.orderId)).status).toBe('returned');

    const file = fileURLToPath(new URL('../../db/migrations/0053_release_returned_coupons.sql', import.meta.url));
    await rig.catalog.stores.td.asMigrator(await readFile(file, 'utf8'));

    const rows = await rig.admin.query<{ order_id: string; released: boolean }>('SELECT order_id, released_at IS NOT NULL AS released FROM coupon_redemptions WHERE coupon_id = $1', [couponId]);
    expect(new Map(rows.rows.map((r) => [r.order_id, r.released]))).toEqual(
      new Map([
        [returned.orderId, true],
        [live.orderId, false],
      ]),
    );
  });
});
