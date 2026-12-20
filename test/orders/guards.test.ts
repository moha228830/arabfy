// ORD-11: cancelling an order that is out for delivery is refused. ORD-12: an order that is expired,
// rejected or cancelled (or returned) takes no more movement of delivery or payment. Every refusal
// is a 409 that changes nothing: not the statuses, not the stock, not the history.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeRig, countOf, createOrdersRig, drive, makeVariant, place, rowOf, stockOf, type OrdersRig } from './kit.ts';
import type { OrderAction } from '../../src/modules/orders/index.ts';

let rig: OrdersRig;

beforeAll(async () => {
  rig = await createOrdersRig();
});
afterAll(async () => {
  await closeRig(rig);
});

async function snapshot(orderId: string): Promise<string> {
  const row = await rowOf(rig, orderId);
  const history = await countOf(rig, 'order_status_history', 'order_id = $1', [orderId]);
  const events = await countOf(rig, 'outbox_events', 'entity_id = $1', [orderId]);
  return JSON.stringify({ row, history, events });
}

describe('ORD-11: an order that is out for delivery cannot be cancelled', () => {
  it.each([
    ['out for delivery', ['confirm', 'ship']],
    ['delivery failed', ['confirm', 'ship', 'fail']],
    ['delivered', ['confirm', 'ship', 'deliver']],
  ] as const)('refuses a cancel when it is %s, and changes nothing', async (_name, steps) => {
    const variantId = await makeVariant(rig, { stock: 3 });
    const placed = await place(rig, { variantId });
    await drive(rig, placed.orderId, steps.map((action) => ({ action })));
    const before = await snapshot(placed.orderId);
    await expect(rig.orders.perform(rig.owner, placed.orderId, { action: 'cancel' })).rejects.toMatchObject({ kind: 'conflict', code: 'orders.transition_refused' });
    expect(await snapshot(placed.orderId)).toBe(before);
    expect(await stockOf(rig, variantId)).toBe(2);
  });

  it('allows it before the order leaves: confirmed, or being prepared', async () => {
    for (const steps of [['confirm'], ['confirm', 'prepare']] as const) {
      const variantId = await makeVariant(rig, { stock: 3 });
      const placed = await place(rig, { variantId });
      await drive(rig, placed.orderId, steps.map((action) => ({ action })));
      await rig.orders.perform(rig.owner, placed.orderId, { action: 'cancel', reason: 'asked by the customer' });
      expect((await rowOf(rig, placed.orderId)).status).toBe('cancelled');
      expect(await stockOf(rig, variantId)).toBe(3);
    }
  });

  it('does not allow cancelling an order that still waits for confirmation (it is rejected instead)', async () => {
    const variantId = await makeVariant(rig, { stock: 3 });
    const placed = await place(rig, { variantId });
    await expect(rig.orders.perform(rig.owner, placed.orderId, { action: 'cancel' })).rejects.toMatchObject({ code: 'orders.transition_refused' });
    await expect(rig.orders.perform(rig.owner, placed.orderId, { action: 'reject' })).resolves.toMatchObject({ status: 'rejected' });
  });
});

const MOVEMENT: readonly OrderAction[] = ['confirm', 'prepare', 'ship', 'deliver', 'fail', 'retry', 'back', 'collect', 'cancel', 'reject', 'fix_uncollect', 'fix_undeliver', 'return_after'];

async function ended(kind: 'rejected' | 'expired' | 'cancelled' | 'returned'): Promise<{ orderId: string; variantId: string }> {
  const variantId = await makeVariant(rig, { stock: 3 });
  const placed = await place(rig, { variantId, method: kind === 'cancelled' ? 'manual' : 'cod' });
  if (kind === 'rejected') await drive(rig, placed.orderId, [{ action: 'reject' }]);
  if (kind === 'expired') {
    rig.advance(25 * 60 * 60 * 1000);
    await rig.orders.expireOrder(rig.shop.storeId, placed.orderId);
  }
  if (kind === 'cancelled') await drive(rig, placed.orderId, [{ action: 'confirm' }, { action: 'collect' }, { action: 'cancel', refundedToCustomer: true }]);
  if (kind === 'returned') await drive(rig, placed.orderId, [{ action: 'confirm' }, { action: 'ship' }, { action: 'fail' }, { action: 'back' }]);
  expect((await rowOf(rig, placed.orderId)).status).toBe(kind);
  return { orderId: placed.orderId, variantId };
}

describe('ORD-12: an order that has ended takes no movement', () => {
  it.each(['rejected', 'expired', 'cancelled', 'returned'] as const)('refuses every delivery, payment and correction action on a %s order, and changes nothing', async (kind) => {
    const { orderId, variantId } = await ended(kind);
    const before = await snapshot(orderId);
    const stock = await stockOf(rig, variantId);
    for (const action of MOVEMENT) {
      await expect(rig.orders.perform(rig.owner, orderId, { action, refundedToCustomer: true, restock: true, reason: 'x' }), `${kind} ${action}`).rejects.toMatchObject({
        kind: 'conflict',
        code: 'orders.transition_refused',
      });
    }
    expect(await snapshot(orderId)).toBe(before);
    expect(await stockOf(rig, variantId)).toBe(stock);
  });

  it('shows the panel no action at all for an order that has ended', async () => {
    for (const kind of ['rejected', 'cancelled'] as const) {
      const { orderId } = await ended(kind);
      expect((await rig.orders.getOrder(rig.owner, orderId)).allowedActions).toEqual([]);
    }
  });

  it('is held by the database too: a raw update that names a real action from an ended state is refused', async () => {
    const { orderId } = await ended('rejected');
    for (const [action, set] of [['ship', "fulfilment_status = 'out_for_delivery', delivery_attempts = 1"], ['collect', "payment_status = 'collected'"], ['confirm', "status = 'confirmed'"]] as const) {
      const attempt = rig.catalog.stores.td.db.withStore(rig.shop.storeId, async (tx) => {
        const { sql } = await import('kysely');
        await sql`SELECT set_config('app.order_action', ${action}, true), set_config('app.order_actor_kind', 'owner', true), set_config('app.order_actor_id', 'x', true)`.execute(tx);
        await sql.raw(`UPDATE orders SET ${set} WHERE id = '${orderId}'`).execute(tx);
      });
      await expect(attempt, action).rejects.toMatchObject({ code: '23514' });
    }
    expect((await rowOf(rig, orderId)).status).toBe('rejected');
  });
});
