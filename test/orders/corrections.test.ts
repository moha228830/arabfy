// ORD-24: within seven days a completed order can be corrected: undoing the collection returns it
// to `confirmed`, recording it again returns it to `completed`. At seven days the correction is
// refused. Corrections are the owner's, with a written reason, and are in the history.
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DAY, OWNER_ALL, actorWith, closeRig, completedOrder, createOrdersRig, drive, makeVariant, place, rowOf, triple, type OrdersRig } from './kit.ts';

let rig: OrdersRig;

beforeAll(async () => {
  rig = await createOrdersRig();
});
afterAll(async () => {
  await closeRig(rig);
});

describe('ORD-24: corrections within seven days', () => {
  it('uncollecting returns the order to confirmed, and collecting again to completed', async () => {
    const variantId = await makeVariant(rig, { stock: 3 });
    const orderId = await completedOrder(rig, variantId);
    const undone = await rig.orders.perform(rig.owner, orderId, { action: 'fix_uncollect', reason: 'wrong amount' });
    expect([undone.status, undone.fulfilmentStatus, undone.paymentStatus]).toEqual(['confirmed', 'delivered', 'pending']);
    const firstCompletion = (await rowOf(rig, orderId)).completed_at;
    expect(firstCompletion).not.toBeNull();
    rig.advance(DAY);
    const again = await rig.orders.perform(rig.owner, orderId, { action: 'collect' });
    expect([again.status, again.paymentStatus]).toEqual(['completed', 'collected']);
    // The seven days count from the new completion.
    expect((await rowOf(rig, orderId)).completed_at).toEqual(rig.now());
    const history = await rig.admin.query<{ action: string; reason: string }>('SELECT action, reason FROM order_status_history WHERE order_id = $1 ORDER BY id', [orderId]);
    expect(history.rows.map((h) => h.action)).toContain('fix_uncollect');
    expect(history.rows.find((h) => h.action === 'fix_uncollect')?.reason).toBe('wrong amount');
  });

  it('undoing the delivery puts the package back out for delivery', async () => {
    const variantId = await makeVariant(rig, { stock: 3 });
    const orderId = await completedOrder(rig, variantId, 'manual');
    const undone = await rig.orders.perform(rig.owner, orderId, { action: 'fix_undeliver', reason: 'not really delivered' });
    expect([undone.status, undone.fulfilmentStatus, undone.paymentStatus]).toEqual(['confirmed', 'out_for_delivery', 'collected']);
  });

  it('a cash on delivery order must have its collection undone before the delivery can be', async () => {
    const variantId = await makeVariant(rig, { stock: 3 });
    const orderId = await completedOrder(rig, variantId, 'cod');
    await rig.orders.perform(rig.owner, orderId, { action: 'fix_uncollect', reason: 'x' });
    const undone = await rig.orders.perform(rig.owner, orderId, { action: 'fix_undeliver', reason: 'y' });
    expect([undone.status, undone.fulfilmentStatus, undone.paymentStatus]).toEqual(['confirmed', 'out_for_delivery', 'pending']);
  });

  it('is refused at exactly seven days, and allowed one millisecond before', async () => {
    const variantId = await makeVariant(rig, { stock: 3 });
    const orderId = await completedOrder(rig, variantId);
    rig.advance(7 * DAY - 1);
    const view = await rig.orders.getOrder(rig.owner, orderId);
    expect(view.correctionsClosed).toBe(false);
    rig.advance(1);
    expect((await rig.orders.getOrder(rig.owner, orderId)).correctionsClosed).toBe(true);
    for (const action of ['fix_uncollect', 'fix_undeliver'] as const) {
      await expect(rig.orders.perform(rig.owner, orderId, { action, reason: 'late' })).rejects.toMatchObject({ kind: 'conflict', code: 'orders.transition_refused' });
    }
    expect(await triple(rig, orderId)).toBe('completed/delivered/collected/1');
  });

  it('the database refuses a late correction too, however it is written, and accepts it a day before', async () => {
    const raw = (orderId: string, at: Date) =>
      rig.catalog.stores.td.db.withStore(rig.shop.storeId, async (tx) => {
        await sql`SELECT set_config('app.order_action', 'fix_uncollect', true), set_config('app.order_actor_kind', 'owner', true), set_config('app.order_actor_id', 'x', true), set_config('app.store_at', ${at.toISOString()}, true)`.execute(tx);
        await sql`UPDATE orders SET status = 'confirmed', payment_status = 'pending' WHERE id = ${orderId}`.execute(tx);
        // The ledger follows the status (PAY-3): taking the collection back is a correction of what was captured.
        await sql`
          INSERT INTO payment_transactions (store_id, id, order_id, kind, amount_minor, currency, provider, idempotency_key, actor_kind, actor_id, at)
          SELECT store_id, gen_random_uuid(), id, 'correction', total_minor, currency, payment_method, 'raw:' || id::text, 'owner', 'x', now() FROM orders WHERE id = ${orderId}`.execute(tx);
      });
    const variantId = await makeVariant(rig, { stock: 3 });
    const late = await completedOrder(rig, variantId);
    const early = await completedOrder(rig, variantId);
    const base = rig.now().getTime();
    await expect(raw(late, new Date(base + 7 * DAY))).rejects.toMatchObject({ message: expect.stringContaining('orders.transition_refused') });
    expect(await triple(rig, late)).toBe('completed/delivered/collected/1');
    await raw(early, new Date(base + 7 * DAY - 1));
    expect(await triple(rig, early)).toBe('confirmed/delivered/pending/1');
  });

  it('a correction needs a written reason, and only the owner may make it', async () => {
    const variantId = await makeVariant(rig, { stock: 3 });
    const orderId = await completedOrder(rig, variantId);
    await expect(rig.orders.perform(rig.owner, orderId, { action: 'fix_uncollect' })).rejects.toMatchObject({ kind: 'invalid', code: 'orders.reason_required' });
    await expect(rig.orders.perform(rig.owner, orderId, { action: 'fix_uncollect', reason: '   ' })).rejects.toMatchObject({ code: 'orders.reason_required' });
    const staff = actorWith(rig.shop, [...OWNER_ALL]);
    await expect(rig.orders.perform(staff, orderId, { action: 'fix_uncollect', reason: 'try' })).rejects.toMatchObject({ kind: 'forbidden', code: 'orders.owner_only' });
    expect(await triple(rig, orderId)).toBe('completed/delivered/collected/1');
  });

  it('an order that is not yet completed can be corrected too: collection undone while it is out for delivery', async () => {
    const variantId = await makeVariant(rig, { stock: 3 });
    const placed = await place(rig, { variantId, method: 'manual' });
    await drive(rig, placed.orderId, [{ action: 'confirm' }, { action: 'collect' }, { action: 'ship' }]);
    const undone = await rig.orders.perform(rig.owner, placed.orderId, { action: 'fix_uncollect', reason: 'bounced' });
    expect([undone.status, undone.paymentStatus]).toEqual(['confirmed', 'pending']);
  });
});
