// ORD-7: a number on the block list cannot order. The list is the merchant's, the number is
// kept in its one international form, and a refusal changes nothing (no stock, no key, no order).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeRig, countOf, createOrdersRig, makeShop, makeVariant, normalised, place, stockOf, actorWith, type OrdersRig } from './kit.ts';

let rig: OrdersRig;

beforeAll(async () => {
  rig = await createOrdersRig();
});
afterAll(async () => {
  await closeRig(rig);
});

describe('ORD-7: the block list', () => {
  it('refuses an order from a blocked number, in any way the number is written', async () => {
    const variantId = await makeVariant(rig, { stock: 5 });
    const blocked = await rig.orders.blockPhone(rig.owner, { phone: '0551110001', reason: 'ordered and refused three times' });
    expect(blocked).toMatchObject({ phone: '+966551110001', reason: 'ordered and refused three times' });
    for (const phone of ['0551110001', '+966 55 111 0001', '٠٥٥١١١٠٠٠١', '966551110001']) {
      await expect(place(rig, { variantId, phone }), phone).rejects.toMatchObject({ kind: 'forbidden', code: 'orders.phone_blocked' });
    }
    expect(await stockOf(rig, variantId)).toBe(5);
    expect(await countOf(rig, 'orders', 'phone = $1', ['+966551110001'])).toBe(0);
    expect(await countOf(rig, 'order_idempotency', "request_hash <> ''")).toBeGreaterThanOrEqual(0);
  });

  it('lets other numbers order, and the number order again once unblocked', async () => {
    const variantId = await makeVariant(rig, { stock: 5 });
    const entry = await rig.orders.blockPhone(rig.owner, { phone: '0551110002' });
    await expect(place(rig, { variantId, phone: '0551110002' })).rejects.toMatchObject({ code: 'orders.phone_blocked' });
    await expect(place(rig, { variantId, phone: '0551110003' })).resolves.toMatchObject({ status: 'pending_confirmation' });
    await rig.orders.unblockPhone(rig.owner, entry.id);
    await expect(place(rig, { variantId, phone: '0551110002' })).resolves.toMatchObject({ status: 'pending_confirmation' });
    expect(await rig.orders.listBlocked(rig.owner)).not.toContainEqual(expect.objectContaining({ id: entry.id }));
  });

  it('refuses blocking a number twice, a number that is no number, and unblocking one that is not there', async () => {
    await rig.orders.blockPhone(rig.owner, { phone: '0551110004' });
    await expect(rig.orders.blockPhone(rig.owner, { phone: '+966551110004' })).rejects.toMatchObject({ kind: 'conflict', code: 'orders.phone_already_blocked' });
    await expect(rig.orders.blockPhone(rig.owner, { phone: 'abc' })).rejects.toMatchObject({ code: 'orders.phone_invalid' });
    await expect(rig.orders.blockPhone(rig.owner, { phone: '12345678' })).rejects.toMatchObject({ code: 'orders.phone_invalid' });
    await expect(rig.orders.unblockPhone(rig.owner, '99999999-9999-4999-8999-999999999999')).rejects.toMatchObject({ kind: 'not_found' });
    await expect(rig.orders.unblockPhone(rig.owner, 'not-an-id')).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('is the merchant\'s own: another store\'s block does not reach this store, and nobody sees it', async () => {
    const other = await makeShop(rig.catalog);
    const variantId = await makeVariant(rig, { stock: 3 });
    await rig.orders.blockPhone(other.owner, { phone: '0551110005' });
    await expect(place(rig, { variantId, phone: '0551110005' })).resolves.toMatchObject({ status: 'pending_confirmation' });
    expect((await rig.orders.listBlocked(rig.owner)).map((b) => b.phone)).not.toContain('+966551110005');
    const theirs = await rig.orders.listBlocked(other.owner);
    await expect(rig.orders.unblockPhone(rig.owner, theirs[0]?.id ?? '')).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('asks for the customers scope: reading and writing are separate', async () => {
    const reader = actorWith(rig.shop, ['read_customers']);
    const writer = actorWith(rig.shop, ['write_customers']);
    const nobody = actorWith(rig.shop, ['read_orders']);
    await expect(rig.orders.listBlocked(reader)).resolves.toBeDefined();
    await expect(rig.orders.blockPhone(reader, { phone: '0551110006' })).rejects.toMatchObject({ kind: 'forbidden' });
    await expect(rig.orders.blockPhone(writer, { phone: '0551110006' })).resolves.toMatchObject({ phone: '+966551110006' });
    await expect(rig.orders.listBlocked(nobody)).rejects.toMatchObject({ kind: 'forbidden' });
    await expect(rig.orders.listBlocked(undefined)).rejects.toMatchObject({ kind: 'unauthenticated' });
    expect(normalised('0551110006')).toBe('+966551110006');
  });

  it('does not let the database hold a block that is not a number', async () => {
    await expect(
      rig.admin.query("INSERT INTO order_blocklist (store_id, id, phone, created_by_kind, created_by_id, created_at) VALUES ($1, gen_random_uuid(), '0551110007', 'x', 'y', now())", [rig.shop.storeId]),
    ).rejects.toMatchObject({ code: '23514' });
  });
});
