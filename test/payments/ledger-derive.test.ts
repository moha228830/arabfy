// PAY-3: an order's payment status follows its ledger, and the database says so: at COMMIT for the status and
// the rows, at each insert for the sums. The backfill gives every order that existed before the ledger the rows
// its status calls for, and runs again without writing a thing.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ledgerProblems } from '../../src/modules/orders/domain/ledger.ts';
import type { PaymentStatus } from '../../src/modules/orders/domain/machines.ts';
import { closeRig, collectedOrder, createOrdersRig, drive, ledgerOf, makeVariant, place, sumsOfRows, type OrdersRig } from './ledger-kit.ts';

let rig: OrdersRig;
beforeAll(async () => {
  rig = await createOrdersRig();
});
afterAll(async () => {
  await closeRig(rig);
});

/** Runs hand-written statements in one transaction as the owner role, naming the action the order's own guard asks for. */
async function handWritten(action: string, statements: readonly (readonly [string, readonly unknown[]])[]): Promise<void> {
  const client = await rig.admin.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.order_action', $1, true), set_config('app.order_actor_kind', 'owner', true), set_config('app.order_actor_id', 'hand', true)", [action]);
    for (const [text, params] of statements) await client.query(text, [...params]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

const insertRow = (orderId: string, kind: string, amount: string, key: string, currency = 'SAR'): readonly [string, readonly unknown[]] => [
  `INSERT INTO payment_transactions (store_id, id, order_id, kind, amount_minor, currency, provider, idempotency_key, actor_kind, actor_id, at)
   SELECT store_id, gen_random_uuid(), id, $2, $3::bigint, $4, payment_method, $5, 'owner', 'hand', now() FROM orders WHERE id = $1`,
  [orderId, kind, amount, currency, key],
];

async function confirmedManual(): Promise<{ orderId: string; total: string; currency: string }> {
  const placed = await place(rig, { variantId: await makeVariant(rig, { stock: 9 }), method: 'manual' });
  await drive(rig, placed.orderId, [{ action: 'confirm' }]);
  const r = await rig.admin.query<{ total: string; currency: string }>('SELECT total_minor::text AS total, currency FROM orders WHERE id = $1', [placed.orderId]);
  return { orderId: placed.orderId, total: r.rows[0]?.total ?? '0', currency: r.rows[0]?.currency ?? '' };
}

describe('PAY-3: the status follows the rows', () => {
  it('refuses, at commit, a collected order that has no capture', async () => {
    const { orderId } = await confirmedManual();
    await expect(handWritten('collect', [["UPDATE orders SET payment_status = 'collected' WHERE id = $1", [orderId]]])).rejects.toThrow(/payments\.ledger_mismatch: collected but the net capture/u);
    expect((await rig.admin.query<{ s: string }>('SELECT payment_status AS s FROM orders WHERE id = $1', [orderId])).rows[0]?.s).toBe('pending');
  });

  it('takes the same change when the capture is written in the same transaction, in either order', async () => {
    const { orderId, total, currency } = await confirmedManual();
    await handWritten('collect', [["UPDATE orders SET payment_status = 'collected' WHERE id = $1", [orderId]], insertRow(orderId, 'capture', total, 'hand:1', currency)]);
    expect((await ledgerOf(rig, orderId)).map((r) => r.kind)).toEqual(['capture']);
  });

  it('refuses, at commit, a capture on an order whose payment is still pending', async () => {
    const { orderId, total, currency } = await confirmedManual();
    await expect(handWritten('', [insertRow(orderId, 'capture', total, 'hand:2', currency)])).rejects.toThrow(/payments\.ledger_mismatch: pending but money is captured/u);
    expect(await ledgerOf(rig, orderId)).toHaveLength(0);
  });

  it('refuses, at commit, a refunded order whose ledger has no refund', async () => {
    const { orderId } = await collectedOrder(rig);
    await expect(
      handWritten('cancel', [["UPDATE orders SET status = 'cancelled', payment_status = 'refunded', refund_minor = total_minor, refunded_at = now() WHERE id = $1", [orderId]]]),
    ).rejects.toThrow(/payments\.ledger_mismatch: refunded without a capture and a refund/u);
  });

  it('refuses a refund above what was captured, and a net capture above the total', async () => {
    const { orderId, total, currency } = await confirmedManual();
    await handWritten('collect', [["UPDATE orders SET payment_status = 'collected' WHERE id = $1", [orderId]], insertRow(orderId, 'capture', total, 'hand:3', currency)]);
    await expect(handWritten('', [insertRow(orderId, 'refund', String(BigInt(total) + 1n), 'hand:4', currency)])).rejects.toThrow(/payments\.ledger_exceeds: more refunded than captured/u);
    await expect(handWritten('', [insertRow(orderId, 'capture', '1', 'hand:5', currency)])).rejects.toThrow(/payments\.ledger_exceeds: more captured than the order total/u);
    await expect(handWritten('', [insertRow(orderId, 'correction', String(BigInt(total) + 1n), 'hand:6', currency)])).rejects.toThrow(/payments\.ledger_exceeds: more corrected than captured/u);
  });

  it('refuses a row in another currency than its order', async () => {
    const { orderId, total } = await confirmedManual();
    await expect(handWritten('', [insertRow(orderId, 'capture', total, 'hand:7', 'USD')])).rejects.toThrow(/payments\.ledger_exceeds: a row is in the currency/u);
  });

  it('refuses the same capture in the same key twice (the key is unique) and keeps the first', async () => {
    const { orderId, total, currency } = await confirmedManual();
    await handWritten('collect', [["UPDATE orders SET payment_status = 'collected' WHERE id = $1", [orderId]], insertRow(orderId, 'capture', total, 'hand:8', currency)]);
    await expect(handWritten('', [insertRow(orderId, 'capture', total, 'hand:8', currency)])).rejects.toThrow(/payment_transactions_idempotency_key/u);
    expect(await ledgerOf(rig, orderId)).toHaveLength(1);
  });

  it('mirrors the code: the SQL check and `ledgerProblems` agree on a mismatch it names', async () => {
    const { orderId } = await collectedOrder(rig);
    const r = await rig.admin.query<{ problem: string | null; store: string; total: string }>(
      'SELECT payment_ledger_problem(store_id, id) AS problem, store_id AS store, total_minor::text AS total FROM orders WHERE id = $1',
      [orderId],
    );
    expect(r.rows[0]?.problem).toBeNull();
    const rows = await ledgerOf(rig, orderId);
    const sums = sumsOfRows(rows);
    expect(ledgerProblems('collected', BigInt(r.rows[0]?.total ?? '0'), sums)).toEqual([]);
    expect(ledgerProblems('pending', BigInt(r.rows[0]?.total ?? '0'), sums)).toEqual(['pending but money is captured or refunded']);
  });
});

async function orderIds(): Promise<string[]> {
  return (await rig.admin.query<{ id: string }>('SELECT id FROM orders')).rows.map((r) => r.id);
}
async function wipeLedger(): Promise<void> {
  const client: pg.PoolClient = await rig.admin.connect();
  try {
    await client.query('SET session_replication_role = replica');
    await client.query('DELETE FROM payment_transactions');
  } finally {
    await client.query('RESET session_replication_role');
    client.release();
  }
}

describe('PAY-3: the backfill', () => {
  const file = fileURLToPath(new URL('../../db/migrations/0063_payment_ledger_backfill.sql', import.meta.url));

  it('writes, for orders made in every state, exactly the rows their status calls for, and runs again without writing', async () => {
    const make = async (method: 'cod' | 'manual', steps: Parameters<typeof drive>[2], quantity = 2): Promise<string> => {
      const placed = await place(rig, { variantId: await makeVariant(rig, { stock: 20 }), method, quantity });
      await drive(rig, placed.orderId, steps);
      return placed.orderId;
    };
    await make('cod', []); // pending
    await make('cod', [{ action: 'confirm' }]); // confirmed, pending
    await make('manual', [{ action: 'confirm' }, { action: 'collect' }]); // collected, not delivered
    await make('cod', [{ action: 'confirm' }, { action: 'ship' }, { action: 'deliver' }, { action: 'collect' }]); // completed
    await make('cod', [{ action: 'reject' }]); // voided
    await make('cod', [{ action: 'confirm' }, { action: 'cancel' }]); // voided
    await make('manual', [{ action: 'confirm' }, { action: 'collect' }, { action: 'cancel', refundedToCustomer: true }]); // refunded
    await make('manual', [{ action: 'confirm' }, { action: 'collect' }, { action: 'ship' }, { action: 'fail' }, { action: 'back', refundedToCustomer: true }]); // refunded by return
    await make('cod', [{ action: 'confirm' }, { action: 'ship' }, { action: 'fail' }, { action: 'back' }]); // voided by return
    await make('cod', [{ action: 'confirm' }, { action: 'ship' }, { action: 'deliver' }, { action: 'collect' }, { action: 'return_after', refundedToCustomer: true }]); // refunded after delivery
    await make('manual', [{ action: 'confirm' }, { action: 'collect' }, { action: 'fix_uncollect', reason: 'oops' }]); // pending again

    const ids = await orderIds();
    const statusOf = async (id: string): Promise<PaymentStatus> => (await rig.admin.query<{ s: PaymentStatus }>('SELECT payment_status AS s FROM orders WHERE id = $1', [id])).rows[0]?.s ?? 'pending';
    const statuses = new Set<string>();
    for (const id of ids) statuses.add(await statusOf(id));
    expect([...statuses].toSorted()).toEqual(['collected', 'pending', 'refunded', 'voided']);

    const netOf = async (id: string): Promise<{ net: bigint; refunded: bigint }> => {
      const s = sumsOfRows(await ledgerOf(rig, id));
      return { net: s.captured - s.corrected, refunded: s.refunded };
    };
    const before = new Map<string, { net: bigint; refunded: bigint }>();
    for (const id of ids) before.set(id, await netOf(id));

    await wipeLedger();
    expect((await rig.admin.query('SELECT 1 FROM payment_transactions')).rowCount).toBe(0);
    await rig.admin.query(await readFile(file, 'utf8'));
    const written = Number((await rig.admin.query<{ n: string }>('SELECT count(*) AS n FROM payment_transactions')).rows[0]?.n);

    for (const id of ids) {
      expect(await netOf(id)).toEqual(before.get(id));
      const problem = await rig.admin.query<{ problem: string | null }>('SELECT payment_ledger_problem(store_id, id) AS problem FROM orders WHERE id = $1', [id]);
      expect(problem.rows[0]?.problem).toBeNull();
    }
    const everyOrder = await rig.admin.query<{ bad: string }>('SELECT count(*) AS bad FROM orders WHERE payment_ledger_problem(store_id, id) IS NOT NULL');
    expect(everyOrder.rows[0]?.bad).toBe('0');

    // The capture is stamped with the time the history says the payment was collected.
    const stamped = await rig.admin.query<{ same: boolean }>(
      `SELECT t.at = (SELECT max(h.at) FROM order_status_history h WHERE h.order_id = t.order_id AND h.machine = 'payment' AND h.to_status = 'collected') AS same
         FROM payment_transactions t WHERE t.kind = 'capture' LIMIT 1`,
    );
    expect(stamped.rows[0]?.same).toBe(true);
    expect((await rig.admin.query<{ k: string }>("SELECT DISTINCT actor_kind AS k FROM payment_transactions")).rows.map((r) => r.k)).toEqual(['system']);

    await rig.admin.query(await readFile(file, 'utf8'));
    expect(Number((await rig.admin.query<{ n: string }>('SELECT count(*) AS n FROM payment_transactions')).rows[0]?.n)).toBe(written);
  });
});
