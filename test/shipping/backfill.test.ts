// SHP-5: the orders that exist before shipments get the one shipment they always had, in the same state, and the orders are not
// touched. The backfill can run again and then writes nothing.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ActionInput } from '../../src/modules/orders/index.ts';
import { createShippingRig, type ShippingRig } from './kit.ts';

let t: ShippingRig;
beforeAll(async () => {
  t = await createShippingRig();
});
afterAll(async () => {
  await t.close();
});

async function orderIn(steps: readonly { action: Parameters<ShippingRig['orders']['perform']>[2]['action']; extra?: ActionInput }[], method: 'cod' | 'manual' = 'cod'): Promise<string> {
  const v = await t.variant();
  const placed = await t.place({ lines: [{ variantId: v.variantId, quantity: 1 }], method });
  for (const step of steps) await t.orders.perform(t.staff, placed.orderId, { action: step.action, ...step.extra });
  return placed.orderId;
}

describe('SHP-5: the backfill', () => {
  it('gives every existing order its shipment in the order\'s own state, touches no order, and writes nothing the second time', async () => {
    const ids = [
      await orderIn([]),
      await orderIn([{ action: 'confirm' }]),
      await orderIn([{ action: 'confirm' }, { action: 'prepare' }]),
      await orderIn([{ action: 'confirm' }, { action: 'ship' }]),
      await orderIn([{ action: 'confirm' }, { action: 'ship' }, { action: 'fail' }]),
      await orderIn([{ action: 'confirm' }, { action: 'ship' }, { action: 'deliver' }]),
      await orderIn([{ action: 'confirm' }, { action: 'ship' }, { action: 'deliver' }, { action: 'collect' }]),
      await orderIn([{ action: 'confirm' }, { action: 'ship' }, { action: 'fail' }, { action: 'back', extra: { refundedToCustomer: true } }]),
      await orderIn([{ action: 'confirm' }, { action: 'ship' }, { action: 'deliver' }, { action: 'collect' }, { action: 'return_after', extra: { refundedToCustomer: true, restock: true } }]),
      await orderIn([{ action: 'confirm' }, { action: 'cancel' }]),
      await orderIn([{ action: 'reject' }]),
      await orderIn([{ action: 'confirm' }, { action: 'ship' }, { action: 'deliver' }], 'manual'),
    ];
    const snapshot = (): Promise<readonly Record<string, unknown>[]> =>
      t.sql('SELECT id, status, fulfilment_status, payment_status, delivery_attempts, version, updated_at FROM orders WHERE store_id = $1 ORDER BY id', [t.shop.storeId]);
    const orderRows = await snapshot();
    const stateOf = (): Promise<readonly Record<string, unknown>[]> =>
      t.sql('SELECT order_id, status, attempts, cash_collected FROM shipments WHERE store_id = $1 ORDER BY order_id, number', [t.shop.storeId]);
    const live = await stateOf();

    // Back to the day before the migration: no shipments at all (the triggers are off for this one clean-up, as for a restore).
    const client = await t.rig.catalog.stores.td.admin.connect();
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL session_replication_role = 'replica'");
      await client.query('DELETE FROM shipment_events WHERE store_id = $1', [t.shop.storeId]);
      await client.query('DELETE FROM shipment_lines WHERE store_id = $1', [t.shop.storeId]);
      await client.query('DELETE FROM shipments WHERE store_id = $1', [t.shop.storeId]);
      expect((await client.query('SELECT shipments_backfill() AS n')).rows[0]?.n).toBeGreaterThanOrEqual(ids.length);
      await client.query('COMMIT');
    } finally {
      client.release();
    }

    expect(await snapshot()).toEqual(orderRows);
    const rebuilt = await stateOf();
    expect(rebuilt).toEqual(live);
    const mismatch = await t.sql(
      `SELECT o.id FROM orders o, orders_shipments_derive(o.store_id, o.id) d
        WHERE o.store_id = $1 AND o.status IN ('pending_confirmation', 'confirmed', 'completed') AND (o.fulfilment_status <> d.out_fulfilment OR o.delivery_attempts <> d.out_attempts)`,
      [t.shop.storeId],
    );
    expect(mismatch).toEqual([]);
    const lines = await t.sql<{ n: string }>('SELECT count(*)::text AS n FROM shipment_lines WHERE store_id = $1', [t.shop.storeId]);
    expect(lines[0]?.n).toBe(String(ids.length));

    const again = await t.sql<{ n: number }>('SELECT shipments_backfill() AS n');
    expect(again[0]?.n).toBe(0);
    expect(await stateOf()).toEqual(rebuilt);
    expect((await t.sql<{ n: string }>('SELECT count(*)::text AS n FROM shipment_lines WHERE store_id = $1', [t.shop.storeId]))[0]?.n).toBe(String(ids.length));
  });
});
