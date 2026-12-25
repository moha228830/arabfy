// What the database itself refuses about a hold (spec 18.3, migration 0067): a hold moves forward only, what it was
// asked for never changes, a paid hold has its order, and the role that does the work cannot remove one. A late capture
// is the one way back from expired.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MINUTE_MS, closeRig, createPaymentsRig, deliver, captured, failed, makeVariant, startCard, type PaymentsRig } from './kit.ts';

let rig: PaymentsRig;
beforeAll(async () => {
  rig = await createPaymentsRig();
});
afterAll(async () => {
  await closeRig(rig);
});

/** Runs a statement as the application role in the shop, the way the application does. */
async function asApp(statement: string, params: readonly unknown[]): Promise<void> {
  const client = await rig.admin.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL ROLE arabfy_app');
    await client.query("SELECT set_config('app.store_id', $1, true)", [rig.shop.storeId]);
    await client.query(statement, [...params]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

describe('payment_holds', () => {
  it('never moves back, and never changes what it was asked for', async () => {
    const variantId = await makeVariant(rig, { stock: 5 });
    const failedHold = await startCard(rig, { variantId });
    await deliver(rig, failed(failedHold));
    await expect(asApp("UPDATE payment_holds SET status = 'awaiting', settled_at = NULL WHERE id = $1", [failedHold.orderId])).rejects.toThrow(/hold_backwards/u);
    await expect(asApp("UPDATE payment_holds SET status = 'paid' WHERE id = $1", [failedHold.orderId])).rejects.toThrow(/hold_backwards/u);

    const live = await startCard(rig, { variantId });
    await expect(asApp('UPDATE payment_holds SET amount_minor = 1 WHERE id = $1', [live.orderId])).rejects.toThrow(/hold_fixed/u);
    await expect(asApp("UPDATE payment_holds SET snapshot = '{}'::jsonb WHERE id = $1", [live.orderId])).rejects.toThrow(/hold_fixed/u);
    await expect(asApp("UPDATE payment_holds SET provider_ref = 'other' WHERE id = $1", [live.orderId])).rejects.toThrow(/hold_fixed/u);
    await expect(asApp("UPDATE payment_holds SET status = 'refunded_late', settled_at = now() WHERE id = $1", [live.orderId])).rejects.toThrow(/hold_backwards/u);
  });

  it('is paid only with its order, and is not removed by the application role', async () => {
    const variantId = await makeVariant(rig, { stock: 5 });
    const started = await startCard(rig, { variantId });
    await expect(asApp("UPDATE payment_holds SET status = 'paid', settled_at = now() WHERE id = $1", [started.orderId])).rejects.toThrow(/hold_paid_without_order/u);
    await expect(asApp('DELETE FROM payment_holds WHERE id = $1', [started.orderId])).rejects.toThrow(/permission denied/u);
    await expect(asApp("UPDATE payment_holds SET status = 'awaiting', settled_at = now() WHERE id = $1", [started.orderId])).rejects.toThrow(/settled_check|violates/u);
  });

  it('lets an expired hold be paid or refunded, and nothing else', async () => {
    const variantId = await makeVariant(rig, { stock: 5 });
    const started = await startCard(rig, { variantId });
    rig.advance(31 * MINUTE_MS);
    await rig.payments.expireHold(rig.shop.storeId, started.orderId);
    await expect(asApp("UPDATE payment_holds SET status = 'failed' WHERE id = $1", [started.orderId])).rejects.toThrow(/hold_backwards/u);
    await deliver(rig, captured(started));
    const row = await rig.admin.query<{ status: string }>('SELECT status FROM payment_holds WHERE id = $1', [started.orderId]);
    expect(row.rows[0]?.status).toBe('paid');
  });

  it('is invisible to another store', async () => {
    const variantId = await makeVariant(rig, { stock: 5 });
    const started = await startCard(rig, { variantId });
    const client = await rig.admin.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL ROLE arabfy_app');
      await client.query("SELECT set_config('app.store_id', '99999999-9999-4999-8999-999999999999', true)");
      const seen = await client.query('SELECT 1 FROM payment_holds WHERE id = $1', [started.orderId]);
      expect(seen.rows).toEqual([]);
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
  });
});
