// The orders update guard, one trigger per rule (ORD-5; migration 0231): every rule is there, they fire in the order
// the single function had, and each one refuses on its own what it refused before.
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeRig, completedOrder, countOf, createOrdersRig, drive, makeVariant, place, rowOf, triple, type OrdersRig } from './kit.ts';

let rig: OrdersRig;
let variantId: string;

beforeAll(async () => {
  rig = await createOrdersRig();
  variantId = await makeVariant(rig);
});
afterAll(async () => {
  await closeRig(rig);
});

const placed = async (): Promise<string> => (await place(rig, { variantId })).orderId;

/** A raw UPDATE as the application's role, saying what the use cases say. */
function update(orderId: string, set: string, action = '', actor = 'x'): Promise<void> {
  return rig.catalog.stores.td.db.withStore(rig.shop.storeId, async (tx) => {
    await sql`SELECT set_config('app.order_action', ${action}, true), set_config('app.order_actor_kind', ${actor === '' ? '' : 'owner'}, true), set_config('app.order_actor_id', ${actor}, true)`.execute(tx);
    await sql.raw(`UPDATE orders SET ${set} WHERE id = '${orderId}'`).execute(tx);
  });
}

async function refuses(orderId: string, message: string, set: string, action = '', actor = 'x'): Promise<void> {
  const before = await rowOf(rig, orderId);
  await expect(update(orderId, set, action, actor)).rejects.toMatchObject({ code: '23514', message: expect.stringContaining(message) });
  expect(await rowOf(rig, orderId)).toEqual(before);
}

describe('the triggers', () => {
  it('are one per rule, fire in this order, and the single function is gone', async () => {
    // tgtype bits: 2 is BEFORE, 16 is UPDATE. Postgres fires the same kind in the order of the names.
    const triggers = await rig.admin.query<{ trigger: string; fn: string }>(
      `SELECT t.tgname AS trigger, p.proname AS fn FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
        WHERE t.tgrelid = 'public.orders'::regclass AND NOT t.tgisinternal AND t.tgtype & 18 = 18 ORDER BY t.tgname COLLATE "C"`,
    );
    expect(triggers.rows.map((r) => `${r.trigger}:${r.fn}`)).toEqual([
      'orders_aa_offer_rewards_guard:orders_offer_rewards_guard',
      'orders_guard_delivery_snapshot:orders_guard_delivery_snapshot',
      'orders_guard_erasure:orders_erasure_guard',
      'orders_guard_pickup_snapshot:orders_guard_pickup_snapshot',
      'orders_guard_snapshot:orders_guard_snapshot',
      'orders_guard_update:orders_rule_stamp',
      'orders_rule_10_immutable:orders_rule_immutable',
      'orders_rule_20_lone_change:orders_rule_lone_change',
      'orders_rule_30_actor:orders_rule_actor',
      'orders_rule_40_transition:orders_rule_transition',
      'orders_rule_50_refund:orders_rule_refund',
      'orders_rule_60_restock:orders_rule_restock',
      'orders_rule_80_history:orders_rule_history',
      'orders_rule_90_phone_returns:orders_rule_phone_returns',
    ]);
    expect((await rig.admin.query("SELECT 1 FROM pg_proc WHERE proname = 'orders_guard_update'")).rowCount).toBe(0);
  });
});

describe('each rule', () => {
  it('immutable: what an order was made with does not change, and is said before anything else', async () => {
    const id = await placed();
    await refuses(id, 'orders.immutable', 'total_minor = total_minor + 1');
    await refuses(id, 'orders.immutable', "currency = 'USD', status = 'completed'", 'confirm', '');
  });

  it('lone_change: a refund, a restock or a time does not change by itself', async () => {
    const id = await placed();
    for (const set of ['refund_minor = total_minor', 'restocked = true', 'confirmed_at = now()', 'completed_at = now()']) {
      await refuses(id, 'orders.transition_refused: that is part of a move', set);
    }
  });

  it('actor: a move says who made it', async () => {
    await refuses(await placed(), 'orders.actor_missing', "status = 'confirmed'", 'confirm', '');
  });

  it('transition: the action must exist from here, and lead where the row says', async () => {
    const id = await placed();
    await refuses(id, 'orders.transition_refused: ship is not allowed from', "fulfilment_status = 'out_for_delivery'", 'ship');
    await refuses(id, 'orders.transition_refused: sync is not allowed from', "fulfilment_status = 'out_for_delivery'", 'sync');
    await refuses(id, 'orders.transition_mismatch', "status = 'rejected'", 'confirm');
  });

  it('refund: a move that does not refund writes no refund', async () => {
    await refuses(await placed(), 'orders.refund_unexpected', "status = 'confirmed', refund_minor = total_minor, refunded_at = now()", 'confirm');
  });

  it('refund: a move that refunds says so with the amount', async () => {
    const id = (await place(rig, { variantId, method: 'manual' })).orderId;
    await drive(rig, id, [{ action: 'confirm' }, { action: 'collect' }]);
    await refuses(id, 'orders.refund_required', "status = 'cancelled', payment_status = 'refunded'", 'cancel');
  });

  it('restock: only a move that offers it chooses to restock', async () => {
    await refuses(await placed(), 'orders.restock_unexpected', "status = 'confirmed', restocked = true", 'confirm');
  });

  it('stamp: the database writes the version and the times, whatever the caller sends', async () => {
    const id = await placed();
    const { version } = await rowOf(rig, id);
    await update(id, "version = 99, status = 'confirmed', confirmed_at = '2000-01-01'", 'confirm');
    const row = await rowOf(rig, id);
    expect(row.version).toBe(version + 1);
    expect(row.confirmed_at?.getUTCFullYear()).not.toBe(2000);
    await update(id, 'version = 99');
    expect((await rowOf(rig, id)).version).toBe(version + 2);
  });

  it('history: each status that changed is a row, and a change that moves nothing is none', async () => {
    const id = await placed();
    const rows = (): Promise<number> => countOf(rig, 'order_status_history', 'order_id = $1', [id]);
    const start = await rows();
    await update(id, 'version = version');
    expect(await rows()).toBe(start);
    await update(id, "status = 'confirmed'", 'confirm');
    expect(await rows()).toBe(start + 1);
  });

  it('phone_returns: a returned order counts against its phone, once', async () => {
    const id = await placed();
    await drive(rig, id, [{ action: 'confirm' }, { action: 'ship' }, { action: 'fail' }, { action: 'back' }]);
    expect(await triple(rig, id)).toMatch(/^returned\//u);
    const phone = await rig.admin.query<{ returns: number }>('SELECT r.returns FROM order_phone_returns r JOIN orders o ON o.store_id = r.store_id AND o.phone = r.phone WHERE o.id = $1', [id]);
    expect(phone.rows[0]?.returns).toBe(1);
  });

  it('none of them lets an application connection pass as the erasure', async () => {
    const id = await completedOrder(rig, variantId);
    await expect(
      rig.catalog.stores.td.db.withStore(rig.shop.storeId, async (tx) => {
        await sql`SELECT set_config('app.order_erasure', 'on', true)`.execute(tx);
        await sql`UPDATE orders SET total_minor = 1 WHERE id = ${id}`.execute(tx);
      }),
    ).rejects.toMatchObject({ code: '23514', message: expect.stringContaining('only the erasure function') });
  });
});
