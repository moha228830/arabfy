// ORD-28: every return of an order writes a row in `order_returns` with how it ended, in the same
// transaction as the move, and the order shows it. The three machines keep their `returned` status.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ACTIONS, actionsFrom } from '../../src/modules/orders/index.ts';
import { closeRig, completedOrder, countOf, createOrdersRig, drive, makeVariant, otherShop, place, rowOf, type OrdersRig } from './kit.ts';

let rig: OrdersRig;
beforeAll(async () => {
  rig = await createOrdersRig();
});
afterAll(async () => {
  await closeRig(rig);
});

interface ReturnRow {
  readonly kind: string;
  readonly restocked: boolean;
  readonly refund_minor: string;
  readonly reason: string;
}

async function returnsOf(orderId: string): Promise<ReturnRow[]> {
  const r = await rig.admin.query<ReturnRow>('SELECT kind, restocked, refund_minor::text AS refund_minor, reason FROM order_returns WHERE order_id = $1', [orderId]);
  return r.rows;
}

const OUT = [{ action: 'confirm' }, { action: 'ship' }, { action: 'fail' }] as const;

describe('ORD-28: a return writes how it ended', () => {
  it('a package that came back unpaid is an undelivered return: stock back, nothing paid back', async () => {
    const placed = await place(rig, { variantId: await makeVariant(rig, { stock: 5 }) });
    await drive(rig, placed.orderId, [...OUT, { action: 'back', reason: 'refused at the door' }]);
    expect(await returnsOf(placed.orderId)).toEqual([{ kind: 'undelivered', restocked: true, refund_minor: '0', reason: 'refused at the door' }]);
  });

  it('a package that came back with the money collected records the refund, the whole total', async () => {
    const placed = await place(rig, { variantId: await makeVariant(rig, { stock: 5 }), method: 'manual' });
    await drive(rig, placed.orderId, [{ action: 'confirm' }, { action: 'collect' }, { action: 'ship' }, { action: 'fail' }, { action: 'back', refundedToCustomer: true }]);
    const total = (await rowOf(rig, placed.orderId)).total_minor;
    expect(await returnsOf(placed.orderId)).toEqual([{ kind: 'undelivered', restocked: true, refund_minor: total, reason: '' }]);
  });

  it.each([true, false])('a return after delivery records the merchant\'s stock choice (%s) and the refund', async (restock) => {
    const orderId = await completedOrder(rig, await makeVariant(rig, { stock: 5 }));
    await rig.orders.perform(rig.owner, orderId, { action: 'return_after', refundedToCustomer: true, restock, reason: 'damaged' });
    const total = (await rowOf(rig, orderId)).total_minor;
    expect(await returnsOf(orderId)).toEqual([{ kind: 'after_delivery', restocked: restock, refund_minor: total, reason: 'damaged' }]);
  });

  it('the order shows its outcome, and an order that was not returned shows none', async () => {
    const returned = await completedOrder(rig, await makeVariant(rig, { stock: 5 }));
    await rig.orders.perform(rig.owner, returned, { action: 'return_after', refundedToCustomer: true, restock: true });
    const total = (await rowOf(rig, returned)).total_minor;
    expect((await rig.orders.getOrder(rig.owner, returned)).returnOutcome).toEqual({ kind: 'after_delivery', restocked: true, refundMinor: total, reason: '', at: rig.now() });
    const live = await place(rig, { variantId: await makeVariant(rig, { stock: 5 }) });
    expect((await rig.orders.getOrder(rig.owner, live.orderId)).returnOutcome).toBeNull();
  });

  it('writes nothing for the other endings, and nothing when the move is refused', async () => {
    const before = await countOf(rig, 'order_returns');
    const cancelled = await place(rig, { variantId: await makeVariant(rig, { stock: 5 }) });
    await drive(rig, cancelled.orderId, [{ action: 'confirm' }, { action: 'cancel' }]);
    const rejected = await place(rig, { variantId: await makeVariant(rig, { stock: 5 }) });
    await drive(rig, rejected.orderId, [{ action: 'reject' }]);
    const refused = await completedOrder(rig, await makeVariant(rig, { stock: 5 }));
    await expect(rig.orders.perform(rig.owner, refused, { action: 'return_after' })).rejects.toMatchObject({ code: 'orders.refund_required' });
    expect(await countOf(rig, 'order_returns')).toBe(before);
  });

  it('is exactly the moves that land in `returned`: no other action ends an order as returned', () => {
    const lands = new Set<string>();
    for (const status of ['confirmed', 'completed'] as const)
      for (const fulfilment of ['delivery_failed', 'delivered'] as const)
        for (const payment of ['pending', 'collected'] as const)
          for (const method of ['cod', 'manual'] as const)
            for (const a of actionsFrom({ status, fulfilment, payment, method, attempts: 1, late: false })) if (a.next.status === 'returned') lands.add(a.action);
    expect([...lands].toSorted()).toEqual(['back', 'return_after']);
    expect(ACTIONS).toContain('back');
  });

  it('is kept in the order\'s own store, and refuses a second row for one order', async () => {
    const placed = await place(rig, { variantId: await makeVariant(rig, { stock: 5 }) });
    await drive(rig, placed.orderId, [...OUT, { action: 'back' }]);
    const theirs = await otherShop(rig);
    const seen = await rig.catalog.stores.td.db.withStore(theirs.storeId, async (tx) => (await sql<{ n: string }>`SELECT count(*) AS n FROM order_returns`.execute(tx)).rows[0]?.n);
    expect(seen).toBe('0');
    await expect(
      rig.admin.query("INSERT INTO order_returns (store_id, id, order_id, kind, restocked, refund_minor, created_at) VALUES ($1, gen_random_uuid(), $2, 'undelivered', true, 0, now())", [rig.shop.storeId, placed.orderId]),
    ).rejects.toMatchObject({ code: '23505' });
  });
});

describe('ORD-28: the returns from before', () => {
  it('get their row by migration, once', async () => {
    const placed = await place(rig, { variantId: await makeVariant(rig, { stock: 5 }) });
    await drive(rig, placed.orderId, [...OUT, { action: 'back', reason: 'old return' }]);
    await rig.admin.query('DELETE FROM order_returns WHERE order_id = $1', [placed.orderId]);
    const file = fileURLToPath(new URL('../../db/migrations/0057_order_returns_backfill.sql', import.meta.url));
    const text = await readFile(file, 'utf8');
    await rig.catalog.stores.td.asMigrator(text);
    await rig.catalog.stores.td.asMigrator(text);
    expect(await returnsOf(placed.orderId)).toEqual([{ kind: 'undelivered', restocked: true, refund_minor: '0', reason: 'old return' }]);
  });
});
