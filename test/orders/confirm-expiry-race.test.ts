// ORD-9: a confirm and an expiry at the same moment: one wins, the stock is right either way.
// Both are "compare, then swap" on a waiting order; they take turns on the order's row.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HOUR_MS, closeRig, countOf, createOrdersRig, holdState, makeVariant, pause, place, rowOf, stockOf, type OrdersRig } from './kit.ts';

let rig: OrdersRig;

beforeAll(async () => {
  rig = await createOrdersRig();
});
afterAll(async () => {
  await closeRig(rig);
});

type Winner = 'confirm' | 'expire';

/** A transaction that holds the order's row, so the two contenders queue behind it and are released together. */
async function holdRow(orderId: string): Promise<() => Promise<void>> {
  const client = await rig.admin.connect();
  await client.query('BEGIN');
  await client.query('SELECT 1 FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
  return async () => {
    await client.query('COMMIT');
    client.release();
  };
}

/**
 * Waits until `count` sessions of this test's database are queued on a lock. A fixed pause is not
 * enough on a loaded machine: the second contender could reach the row before the first one queued.
 */
async function queuedOnLock(count: number): Promise<void> {
  for (let i = 0; i < 500; i += 1) {
    const r = await rig.admin.query<{ n: string }>(
      "SELECT count(*)::text AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
    );
    if (Number(r.rows[0]?.n) >= count) return;
    await pause(10);
  }
  throw new Error(`fewer than ${count} sessions queued on a lock after 5 s`);
}

async function settle(orderId: string, variantId: string, confirm: Promise<unknown>, expire: Promise<boolean>): Promise<Winner> {
  const [confirmed, expired] = await Promise.allSettled([confirm, expire]);
  const row = await rowOf(rig, orderId);
  if (confirmed.status === 'fulfilled') {
    // Confirm won: the expiry found the order no longer waiting and did nothing.
    expect(expired).toEqual({ status: 'fulfilled', value: false });
    expect(row.status).toBe('confirmed');
    expect(row.payment_status).toBe('pending');
    expect(await stockOf(rig, variantId)).toBe(4);
    expect(await holdState(rig, orderId)).toBe('held');
    expect(await countOf(rig, 'inventory_movements', "order_id = $1 AND reason = 'release'", [orderId])).toBe(0);
    return 'confirm';
  }
  // Expire won: the confirm was refused as a move the table does not have, and the order changed only once.
  expect(confirmed.reason).toMatchObject({ kind: 'conflict', code: 'orders.transition_refused' });
  expect(expired).toEqual({ status: 'fulfilled', value: true });
  expect(row.status).toBe('expired');
  expect(row.payment_status).toBe('voided');
  expect(await stockOf(rig, variantId)).toBe(5);
  expect(await holdState(rig, orderId)).toBe('released');
  expect(await countOf(rig, 'inventory_movements', "order_id = $1 AND reason = 'release'", [orderId])).toBe(1);
  expect(rig.hold.releaseCalls.get(orderId)).toBe(1);
  return 'expire';
}

describe('ORD-9: confirm and expiry at the same moment', () => {
  it('lets whoever is first on the row win, in both orders, and leaves the stock right', async () => {
    const seen = new Set<Winner>();
    for (let round = 0; round < 12; round += 1) {
      const variantId = await makeVariant(rig, { stock: 5 });
      const placed = await place(rig, { variantId, coupon: 'SAVE' });
      rig.advance(25 * HOUR_MS);
      const release = await holdRow(placed.orderId);
      const confirmFirst = round % 2 === 0;
      const confirm = (): Promise<unknown> => rig.orders.perform(rig.owner, placed.orderId, { action: 'confirm' });
      const expire = (): Promise<boolean> => rig.orders.expireOrder(rig.shop.storeId, placed.orderId);
      let confirmP: Promise<unknown>;
      let expireP: Promise<boolean>;
      if (confirmFirst) {
        confirmP = confirm();
        await queuedOnLock(1);
        expireP = expire();
      } else {
        expireP = expire();
        await queuedOnLock(1);
        confirmP = confirm();
      }
      await queuedOnLock(2);
      void confirmP.catch(() => undefined);
      void expireP.catch(() => undefined);
      await release();
      const winner = await settle(placed.orderId, variantId, confirmP, expireP);
      expect(winner, `round ${round}`).toBe(confirmFirst ? 'confirm' : 'expire');
      seen.add(winner);
    }
    expect([...seen].toSorted()).toEqual(['confirm', 'expire']);
  });

  it('is right when they simply start together, many rounds', async () => {
    for (let round = 0; round < 25; round += 1) {
      const variantId = await makeVariant(rig, { stock: 5 });
      const placed = await place(rig, { variantId, coupon: 'SAVE' });
      rig.advance(25 * HOUR_MS);
      const confirm = rig.orders.perform(rig.owner, placed.orderId, { action: 'confirm' });
      const expire = rig.orders.expireOrder(rig.shop.storeId, placed.orderId);
      void confirm.catch(() => undefined);
      await settle(placed.orderId, variantId, confirm, expire);
    }
  });

  it('lets two confirms at once succeed once and refuse the other, with no second event', async () => {
    const variantId = await makeVariant(rig, { stock: 5 });
    const placed = await place(rig, { variantId });
    const results = await Promise.allSettled([
      rig.orders.perform(rig.owner, placed.orderId, { action: 'confirm' }),
      rig.orders.perform(rig.owner, placed.orderId, { action: 'confirm' }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const refused = results.find((r) => r.status === 'rejected');
    expect(refused).toMatchObject({ reason: { code: 'orders.transition_refused' } });
    expect(await countOf(rig, 'outbox_events', "entity_id = $1 AND type = 'order.confirmed'", [placed.orderId])).toBe(1);
    expect(await countOf(rig, 'order_status_history', "order_id = $1 AND to_status = 'confirmed'", [placed.orderId])).toBe(1);
  });

  it('lets a reject and an expiry at once end the order once and give back once', async () => {
    const variantId = await makeVariant(rig, { stock: 5 });
    const placed = await place(rig, { variantId, coupon: 'SAVE' });
    rig.advance(HOUR_MS * 25);
    await Promise.allSettled([rig.orders.perform(rig.owner, placed.orderId, { action: 'reject' }), rig.orders.expireOrder(rig.shop.storeId, placed.orderId)]);
    expect(await stockOf(rig, variantId)).toBe(5);
    expect(rig.hold.releaseCalls.get(placed.orderId)).toBe(1);
    expect(await countOf(rig, 'order_status_history', 'order_id = $1 AND machine = $2', [placed.orderId, 'payment'])).toBe(1);
  });
});
