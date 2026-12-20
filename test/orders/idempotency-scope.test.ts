// ORD-15: the key's scope is (store, checkout session, key). The same key from another
// checkout session does not give back the first session's answer.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeRig, countOf, createOrdersRig, makeShop, makeVariant, place, placeInput, stockOf, type OrdersRig } from './kit.ts';

let rig: OrdersRig;

beforeAll(async () => {
  rig = await createOrdersRig();
});
afterAll(async () => {
  await closeRig(rig);
});

describe('ORD-15: the scope of the idempotency key', () => {
  it('does not return the answer of another checkout session that used the same key', async () => {
    const variantId = await makeVariant(rig, { stock: 10 });
    const first = await place(rig, { variantId, session: 'session-one', key: 'same-key' });
    const second = await place(rig, { variantId, session: 'session-two', key: 'same-key' });
    expect(second.orderId).not.toBe(first.orderId);
    expect(second.number).toBe(first.number + 1);
    expect(second.trackingToken).not.toBe(first.trackingToken);
    expect(await stockOf(rig, variantId)).toBe(8);
  });

  it('does not even compare the bodies of two sessions: a different body under the same key is no mismatch there', async () => {
    const variantId = await makeVariant(rig, { stock: 10 });
    await place(rig, { variantId, session: 'a', key: 'k', quantity: 1 });
    await expect(place(rig, { variantId, session: 'b', key: 'k', quantity: 2 })).resolves.toMatchObject({ status: 'pending_confirmation' });
  });

  it('still returns the first answer inside one session', async () => {
    const variantId = await makeVariant(rig, { stock: 10 });
    const input = placeInput(rig, { variantId, session: 'one-session', key: 'one-key' });
    const first = await rig.orders.placeOrder(input);
    const again = await rig.orders.placeOrder(input);
    expect(again.orderId).toBe(first.orderId);
  });

  it('keeps the key inside its store: another store with the same session and key makes its own order', async () => {
    const other = await makeShop(rig.catalog);
    const mine = await makeVariant(rig, { stock: 4 });
    const theirs = await makeVariant(rig, { stock: 4, shop: other });
    const a = await place(rig, { variantId: mine, session: 's', key: 'store-key' });
    const b = await place(rig, { variantId: theirs, session: 's', key: 'store-key', storeId: other.storeId });
    expect(b.orderId).not.toBe(a.orderId);
    expect(await countOf(rig, 'order_idempotency', 'idem_key = $1', ['store-key'])).toBe(2);
    expect(await stockOf(rig, mine)).toBe(3);
    expect(await stockOf(rig, theirs)).toBe(3);
  });

  it('makes two sessions at the same moment two orders', async () => {
    const variantId = await makeVariant(rig, { stock: 10 });
    const [a, b] = await Promise.all([place(rig, { variantId, session: 'x', key: 'same' }), place(rig, { variantId, session: 'y', key: 'same' })]);
    expect(a.orderId).not.toBe(b.orderId);
    expect(new Set([a.number, b.number]).size).toBe(2);
  });
});
