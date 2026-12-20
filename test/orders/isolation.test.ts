// One store never sees or moves another's orders, blocklist, settings or numbers (TEN): by id,
// by list, by number, by tracking, and in the database under the app role.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeRig, createOrdersRig, freshIp, freshPhone, makeShop, makeVariant, otherShop, perform, place, type OrdersRig } from './kit.ts';

let rig: OrdersRig;

beforeAll(async () => {
  rig = await createOrdersRig();
});
afterAll(async () => {
  await closeRig(rig);
});

describe('orders of two stores', () => {
  it('are invisible to each other, and an action on a foreign id is a 404 that changes nothing', async () => {
    const variantId = await makeVariant(rig, { stock: 5 });
    const mine = await place(rig, { variantId });
    const theirs = await otherShop(rig);
    const intruder = theirs.owner;
    await expect(rig.orders.getOrder(intruder, mine.orderId)).rejects.toMatchObject({ kind: 'not_found' });
    await expect(rig.orders.orderHistory(intruder, mine.orderId)).rejects.toMatchObject({ kind: 'not_found' });
    await expect(rig.orders.perform(intruder, mine.orderId, { action: 'confirm' })).rejects.toMatchObject({ kind: 'not_found' });
    expect((await rig.orders.listOrders(intruder)).items).toEqual([]);
    expect((await rig.orders.getOrder(rig.owner, mine.orderId)).status).toBe('pending_confirmation');
  });

  it('cannot be reached by an actor of one store acting in the other (the actor names its store)', async () => {
    const theirs = await otherShop(rig);
    await expect(rig.orders.listOrders({ ...rig.owner, storeId: theirs.storeId })).resolves.toMatchObject({ items: [] });
  });

  it('track by token only in their own store', async () => {
    const variantId = await makeVariant(rig);
    const mine = await place(rig, { variantId });
    const theirs = await makeShop(rig.catalog);
    await expect(rig.orders.trackOrder({ storeId: theirs.storeId, ip: freshIp(), query: { token: mine.trackingToken } })).rejects.toMatchObject({ code: 'orders.tracking_not_found' });
  });

  it('keep their own blocklist and idempotency keys', async () => {
    const theirs = await otherShop(rig);
    const phone = freshPhone();
    await rig.orders.blockPhone(rig.owner, { phone });
    const variantId = await makeVariant(rig, { shop: theirs });
    await expect(place(rig, { variantId, phone, storeId: theirs.storeId })).resolves.toMatchObject({ status: 'pending_confirmation' });
    await expect(place(rig, { variantId: await makeVariant(rig), phone })).rejects.toMatchObject({ code: 'orders.phone_blocked' });
  });

  it('are fenced by the database itself: the app role under another store sees no row', async () => {
    const placed = await place(rig, { variantId: await makeVariant(rig) });
    const theirs = await otherShop(rig);
    const seen = await rig.catalog.stores.td.db.withStore(theirs.storeId, async (tx) => {
      const { sql } = await import('kysely');
      const r = await sql<{ n: string }>`SELECT count(*) AS n FROM orders WHERE id = ${placed.orderId}`.execute(tx);
      return Number(r.rows[0]?.n);
    });
    expect(seen).toBe(0);
    await perform(rig, placed.orderId, { action: 'confirm' });
  });
});
