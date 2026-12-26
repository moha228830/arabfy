// ORD-5: a move the table does not list is refused with 409 and nothing changes. This test is
// generated: it seeds every state the CHECK constraints allow (not only the reachable ones),
// for both payment methods, each count of delivery attempts and a completed order on both sides
// of its week of corrections, then tries EVERY action on each.
//   - Through the use case: the action must give exactly what the table's `applyTransition` says,
//     or a 409 `orders.transition_refused` that leaves the row (and its version) untouched.
//   - Through the database alone (a raw UPDATE with the action named): the trigger must accept
//     exactly the table's result, and refuse the result of any other action, or any action not listed.
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyTransition, FULFILMENT_STATUSES, ORDER_STATUSES, PAYMENT_STATUSES, transitionFor, ACTIONS, type OrderAction, type OrderState } from '../../src/modules/orders/domain/machines.ts';
import { PAYMENT_METHOD_IDS } from '../../src/modules/orders/domain/payment-methods.ts';
import { MERCHANT_ACTIONS } from '../../src/modules/orders/application/actions.ts';
import { DAY, closeRig, createOrdersRig, makeVariant, place, rowOf, type OrdersRig } from './kit.ts';

let rig: OrdersRig;
let orderId: string;
let rawOrderId: string;

beforeAll(async () => {
  rig = await createOrdersRig();
  const variantId = await makeVariant(rig, { stock: 10 });
  orderId = (await place(rig, { variantId })).orderId;
  rawOrderId = (await place(rig, { variantId })).orderId;
});
afterAll(async () => {
  await closeRig(rig);
});

/** Puts an order into a state with the triggers off, as the migration test of a database would; the CHECK constraints still judge it. Returns false for a state they refuse. */
async function seed(id: string, s: OrderState, now: Date): Promise<boolean> {
  const client = await rig.admin.connect();
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL session_replication_role = 'replica'");
    // The order is rewound many times: its return outcome (ORD-28) goes with each rewind.
    await client.query('DELETE FROM order_returns WHERE order_id = $1', [id]);
    // So is its ledger (PAY-3): the rows are written again to say what the seeded payment status says.
    await client.query('DELETE FROM payment_transactions WHERE order_id = $1', [id]);
    const refunded = s.payment === 'refunded';
    const completedAt = s.status === 'completed' ? new Date(now.getTime() - (s.late ? 8 : 1) * DAY) : null;
    try {
      await client.query(
        `UPDATE orders SET status = $2, fulfilment_status = $3, payment_status = $4, payment_method = $5, delivery_attempts = $6, completed_at = $7,
                refund_minor = CASE WHEN $8::boolean THEN total_minor END, refunded_at = CASE WHEN $8::boolean THEN $9::timestamptz END, restocked = false, version = 1
          WHERE id = $1`,
        [id, s.status, s.fulfilment, s.payment, s.method, s.attempts, completedAt, refunded, now],
      );
    } catch (e: unknown) {
      if (typeof e === 'object' && e !== null && 'code' in e && e.code === '23514') {
        await client.query('ROLLBACK');
        return false;
      }
      throw e;
    }
    await client.query(
      `INSERT INTO payment_transactions (store_id, id, order_id, kind, amount_minor, currency, provider, idempotency_key, actor_kind, actor_id, at)
       SELECT store_id, gen_random_uuid(), id, k.kind, total_minor, currency, payment_method, 'seed:' || k.kind || ':' || id::text, 'system', 'seed', $2::timestamptz
         FROM orders, (VALUES ('capture', 1), ('refund', 2)) AS k (kind, rank)
        WHERE id = $1 AND total_minor > 0 AND (($3 IN ('collected', 'refunded') AND k.kind = 'capture') OR ($3 = 'refunded' AND k.kind = 'refund'))`,
      [id, now, s.payment],
    );
    // The order's parcel follows the order (spec 18.7): the same delivery status, attempts and cash, or cancelled when the order ended before delivery.
    await client.query(
      `UPDATE shipments SET status = CASE WHEN $2 IN ('rejected', 'expired', 'cancelled') THEN 'cancelled' ELSE $3 END, attempts = CASE WHEN $2 IN ('rejected', 'expired', 'cancelled') THEN 0 ELSE $4::smallint END,
              cash_collected = $5::boolean WHERE order_id = $1`,
      [id, s.status, s.fulfilment, s.attempts, s.method === 'cod' && s.fulfilment === 'delivered' && (s.payment === 'collected' || s.status === 'returned') && !['rejected', 'expired', 'cancelled'].includes(s.status)],
    );
    await client.query('COMMIT');
    return true;
  } catch (e: unknown) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}

function everyState(): OrderState[] {
  const states: OrderState[] = [];
  for (const status of ORDER_STATUSES)
    for (const fulfilment of FULFILMENT_STATUSES)
      for (const payment of PAYMENT_STATUSES)
        for (const method of PAYMENT_METHOD_IDS)
          for (const attempts of [0, 1, 2, 3])
            for (const late of status === 'completed' ? [false, true] : [false]) states.push({ status, fulfilment, payment, method, attempts, late });
  return states;
}

const label = (s: OrderState): string => `${s.status}/${s.fulfilment}/${s.payment}/${s.method}/${String(s.attempts)}${s.late ? '/late' : ''}`;

function raw(id: string, action: string, to: OrderState, total: string, at: Date): Promise<string> {
  return (async () => {
    const client = await rig.admin.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.order_action', $1, true), set_config('app.order_actor_kind', 'owner', true), set_config('app.order_actor_id', 'x', true), set_config('app.store_at', $2, true)", [action, at.toISOString()]);
      const refund = to.payment === 'refunded';
      const r = await client.query<{ s: string }>(
        `UPDATE orders SET status = $2, fulfilment_status = $3, payment_status = $4, delivery_attempts = $5,
                refund_minor = CASE WHEN $6::boolean THEN $7::bigint END, refunded_at = CASE WHEN $6::boolean THEN $8::timestamptz END
          WHERE id = $1 RETURNING status || '/' || fulfilment_status || '/' || payment_status || '/' || delivery_attempts AS s`,
        [id, to.status, to.fulfilment, to.payment, to.attempts, refund, total, at],
      );
      return r.rows[0]?.s ?? '';
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  })();
}

const shown = (s: OrderState): string => `${s.status}/${s.fulfilment}/${s.payment}/${String(s.attempts)}`;

describe('ORD-5: every action from every legal state, through the use case', () => {
  it('gives the table\'s result, or a 409 that changes nothing', async () => {
    const seeded: OrderState[] = [];
    let allowed = 0;
    let refused = 0;
    for (const state of everyState()) {
      for (const action of MERCHANT_ACTIONS) {
        if (!(await seed(orderId, state, rig.now()))) break;
        if (action === MERCHANT_ACTIONS[0]) seeded.push(state);
        const before = await rowOf(rig, orderId);
        const transition = transitionFor(state, action);
        const attempt = rig.orders.perform(rig.owner, orderId, { action, reason: 'generated', refundedToCustomer: true, restock: true });
        if (transition === undefined) {
          await expect(attempt, `${label(state)} + ${action}`).rejects.toMatchObject({ kind: 'conflict', code: 'orders.transition_refused' });
          expect(await rowOf(rig, orderId), `${label(state)} + ${action} changed something`).toEqual(before);
          refused += 1;
        } else {
          const done = await attempt;
          const expected = applyTransition(state, transition);
          expect(`${done.status}/${done.fulfilmentStatus}/${done.paymentStatus}/${String(done.deliveryAttempts)}`, `${label(state)} + ${action}`).toBe(shown(expected));
          allowed += 1;
        }
      }
    }
    // The generator is not vacuous: many states, both outcomes.
    expect(seeded.length).toBeGreaterThan(100);
    expect(allowed).toBeGreaterThan(100);
    expect(refused).toBeGreaterThan(seeded.length * 5);
  }, 600_000);
});

describe('ORD-5: every action from every legal state, through the database alone', () => {
  it('accepts exactly the table\'s result and refuses every other result or action', async () => {
    const total = (await rowOf(rig, rawOrderId)).total_minor;
    let accepted = 0;
    let refusedCount = 0;
    for (const state of everyState()) {
      if (!(await seed(rawOrderId, state, rig.now()))) continue;
      const results = new Map<OrderAction, OrderState>();
      for (const action of ACTIONS) {
        const t = transitionFor(state, action);
        if (t !== undefined) results.set(action, applyTransition(state, t));
      }
      for (const action of ACTIONS) {
        const own = results.get(action);
        if (own !== undefined) {
          expect(await raw(rawOrderId, action, own, total, rig.now()), `${label(state)} + ${action}`).toBe(shown(own));
          accepted += 1;
        }
        // The result of another action is not this action's result.
        const other = [...results.entries()].find(([a, r]) => a !== action && shown(r) !== (own === undefined ? '' : shown(own)));
        if (other !== undefined) {
          await expect(raw(rawOrderId, action, other[1], total, rig.now()), `${label(state)} + ${action} -> ${shown(other[1])}`).rejects.toMatchObject({ code: '23514' });
          refusedCount += 1;
        }
      }
    }
    expect(accepted).toBeGreaterThan(100);
    expect(refusedCount).toBeGreaterThan(500);
  }, 600_000);

  it('refuses an unknown action and no action at all, from any state, and a change that names nobody', async () => {
    await seed(rawOrderId, { status: 'pending_confirmation', fulfilment: 'unfulfilled', payment: 'pending', method: 'cod', attempts: 0, late: false }, rig.now());
    const total = (await rowOf(rig, rawOrderId)).total_minor;
    const confirmed: OrderState = { status: 'confirmed', fulfilment: 'unfulfilled', payment: 'pending', method: 'cod', attempts: 0, late: false };
    // 'teleport' is no action of the table: it is refused whatever result it asks for.
    await expect(raw(rawOrderId, 'teleport', confirmed, total, rig.now())).rejects.toMatchObject({ code: '23514' });
    await expect(raw(rawOrderId, '', confirmed, total, rig.now())).rejects.toMatchObject({ code: '23514' });
    const noWho = rig.catalog.stores.td.db.withStore(rig.shop.storeId, async (tx) => {
      await sql`SELECT set_config('app.order_action', 'confirm', true)`.execute(tx);
      await sql`UPDATE orders SET status = 'confirmed' WHERE id = ${rawOrderId}`.execute(tx);
    });
    await expect(noWho).rejects.toMatchObject({ message: expect.stringContaining('orders.actor_missing') });
  });
});
