// PAY-4: a partial refund by lines never exceeds a line's quantity, the money captured, or the whole (that is
// cancel, back or return), puts stock back per line when asked, and of two refunds of the remainder at once exactly
// one succeeds. The numbers: a manual order (no cash fee) of three units; delivery 500.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { actorWith, OWNER_ALL, pause, rowOf, stockOf } from '../orders/kit.ts';
import { auditOf, closeRig, collectedOrder, createOrdersRig, ledgerOf, type OrdersRig } from './ledger-kit.ts';

let rig: OrdersRig;
beforeAll(async () => {
  rig = await createOrdersRig();
});
afterAll(async () => {
  await closeRig(rig);
});

async function lineOf(orderId: string): Promise<{ id: string; unit: bigint; quantity: number; delivery: bigint; total: bigint }> {
  const order = await rig.orders.getOrder(rig.owner, orderId);
  const line = order.lines[0];
  if (line === undefined) throw new Error('no line');
  return { id: line.id, unit: BigInt(line.unitPriceMinor), quantity: line.quantity, delivery: BigInt(order.deliveryMinor), total: BigInt(order.totalMinor) };
}

describe('PAY-4: refunding by lines', () => {
  it('refunds a quantity of a line: the ledger gets a refund row with the refund id, the payment stays collected', async () => {
    const { orderId } = await collectedOrder(rig, { quantity: 3 });
    const line = await lineOf(orderId);
    const result = await rig.orders.refundOrder(rig.owner, orderId, { lines: [{ lineId: line.id, quantity: 1 }], reason: 'damaged' });
    expect(result.refund.amountMinor).toBe(line.unit.toString());
    expect(result.refundableMinor).toBe((line.total - line.unit).toString());
    const order = await rig.orders.getOrder(rig.owner, orderId);
    expect(order.paymentStatus).toBe('collected');
    const rows = await ledgerOf(rig, orderId);
    expect(rows.filter((r) => r.kind === 'refund')).toMatchObject([{ amount_minor: line.unit.toString(), refund_id: result.refund.id, provider: 'manual' }]);
    expect((await auditOf(rig, orderId)).map((a) => a.action).toSorted()).toEqual(['payment.capture', 'payment.refund']);
    const ledger = await rig.orders.paymentLedger(rig.owner, orderId);
    expect(ledger.entries.map((e) => e.kind).toSorted()).toEqual(['capture', 'refund']);
    expect(ledger.refundableMinor).toBe(result.refundableMinor);
    expect(ledger.refunds[0]?.lines).toEqual([{ lineId: line.id, quantity: 1, amountMinor: line.unit.toString(), restock: false }]);
  });

  it('refuses more than the line holds, over all refunds', async () => {
    const { orderId } = await collectedOrder(rig, { quantity: 3 });
    const line = await lineOf(orderId);
    await rig.orders.refundOrder(rig.owner, orderId, { lines: [{ lineId: line.id, quantity: 2 }] });
    await expect(rig.orders.refundOrder(rig.owner, orderId, { lines: [{ lineId: line.id, quantity: 2 }] })).rejects.toMatchObject({ code: 'payments.refund_quantity_exceeds' });
    await expect(rig.orders.refundOrder(rig.owner, orderId, { lines: [{ lineId: line.id, quantity: 0 }] })).rejects.toMatchObject({ kind: 'invalid' });
    await rig.orders.refundOrder(rig.owner, orderId, { lines: [{ lineId: line.id, quantity: 1 }] });
    expect((await ledgerOf(rig, orderId)).filter((r) => r.kind === 'refund')).toHaveLength(2);
  });

  it('refunds the shipping once, up to the delivery fee, and never more', async () => {
    const { orderId } = await collectedOrder(rig, { quantity: 3 });
    const line = await lineOf(orderId);
    await expect(rig.orders.refundOrder(rig.owner, orderId, { lines: [{ lineId: line.id, quantity: 1 }], shippingMinor: (line.delivery + 1n).toString() })).rejects.toMatchObject({ code: 'payments.refund_shipping_exceeds' });
    const first = await rig.orders.refundOrder(rig.owner, orderId, { lines: [{ lineId: line.id, quantity: 1 }], shippingMinor: '200' });
    expect(first.refund.amountMinor).toBe((line.unit + 200n).toString());
    await expect(rig.orders.refundOrder(rig.owner, orderId, { lines: [{ lineId: line.id, quantity: 1 }], shippingMinor: '301' })).rejects.toMatchObject({ code: 'payments.refund_shipping_exceeds' });
    await rig.orders.refundOrder(rig.owner, orderId, { lines: [{ lineId: line.id, quantity: 1 }], shippingMinor: '300' });
  });

  it('refuses a refund of everything: that is cancel, back or return', async () => {
    const { orderId } = await collectedOrder(rig, { quantity: 3 });
    const line = await lineOf(orderId);
    await expect(
      rig.orders.refundOrder(rig.owner, orderId, { lines: [{ lineId: line.id, quantity: line.quantity }], shippingMinor: line.delivery.toString() }),
    ).rejects.toMatchObject({ code: 'payments.refund_everything_by_action' });
    expect(await ledgerOf(rig, orderId)).toHaveLength(1);
    // The same number is refused by the database too, whoever asks (hand-written rows for a refund that has its id).
    const refundId = '11111111-1111-4111-8111-111111111111';
    await expect(
      rig.admin.query(
        `WITH r AS (INSERT INTO order_refunds (store_id, id, order_id, amount_minor, shipping_minor, actor_kind, actor_id, at)
                    SELECT store_id, $2, id, total_minor, 0, 'owner', 'hand', now() FROM orders WHERE id = $1 RETURNING store_id, order_id, amount_minor)
         INSERT INTO payment_transactions (store_id, id, order_id, kind, amount_minor, currency, provider, idempotency_key, refund_id, actor_kind, actor_id, at)
         SELECT o.store_id, gen_random_uuid(), o.id, 'refund', r.amount_minor, o.currency, o.payment_method, 'hand:all', $2, 'owner', 'hand', now() FROM r JOIN orders o ON o.id = r.order_id`,
        [orderId, refundId],
      ),
    ).rejects.toThrow(/payments\.refund_everything_by_action/u);
  });

  it('is only for a collected payment', async () => {
    const pending = await collectedOrder(rig, { quantity: 2 });
    await rig.orders.perform(rig.owner, pending.orderId, { action: 'fix_uncollect', reason: 'x' });
    const line = await lineOf(pending.orderId);
    await expect(rig.orders.refundOrder(rig.owner, pending.orderId, { lines: [{ lineId: line.id, quantity: 1 }] })).rejects.toMatchObject({ kind: 'conflict', code: 'payments.refund_not_collected' });
    const ended = await collectedOrder(rig, { quantity: 2 });
    await rig.orders.perform(rig.owner, ended.orderId, { action: 'cancel', refundedToCustomer: true });
    await expect(rig.orders.refundOrder(rig.owner, ended.orderId, { lines: [{ lineId: (await lineOf(ended.orderId)).id, quantity: 1 }] })).rejects.toMatchObject({ code: 'payments.refund_not_collected' });
  });

  it('needs the order scope, and a line of this order', async () => {
    const { orderId } = await collectedOrder(rig, { quantity: 2 });
    const reader = actorWith(rig.shop, ['read_orders']);
    await expect(rig.orders.refundOrder(reader, orderId, { lines: [{ lineId: (await lineOf(orderId)).id, quantity: 1 }] })).rejects.toMatchObject({ kind: 'forbidden' });
    await expect(rig.orders.refundOrder(actorWith(rig.shop, [...OWNER_ALL], 'owner'), orderId, { lines: [{ lineId: '22222222-2222-4222-8222-222222222222', quantity: 1 }] })).rejects.toMatchObject({ kind: 'invalid' });
    await expect(rig.orders.refundOrder(rig.owner, orderId, { lines: [] })).rejects.toMatchObject({ kind: 'invalid' });
  });

  it('the database holds the line rules itself: quantity over the line, a free amount, a foreign line', async () => {
    const { orderId } = await collectedOrder(rig, { quantity: 3 });
    const line = await lineOf(orderId);
    const other = await collectedOrder(rig, { quantity: 1 });
    const otherLine = await lineOf(other.orderId);
    const add = (lineId: string, quantity: number, amount: bigint): Promise<unknown> =>
      rig.admin.query(
        `WITH r AS (INSERT INTO order_refunds (store_id, id, order_id, amount_minor, shipping_minor, actor_kind, actor_id, at)
                    SELECT store_id, gen_random_uuid(), id, $4::bigint, 0, 'owner', 'hand', now() FROM orders WHERE id = $1 RETURNING store_id, id)
         INSERT INTO order_refund_lines (store_id, refund_id, line_id, quantity, amount_minor) SELECT store_id, id, $2, $3, $4::bigint FROM r`,
        [orderId, lineId, quantity, amount],
      );
    await expect(add(line.id, 4, line.unit * 4n)).rejects.toThrow(/payments\.refund_line_exceeds/u);
    await expect(add(line.id, 1, line.unit - 1n)).rejects.toThrow(/payments\.refund_line_amount/u);
    await expect(add(otherLine.id, 1, otherLine.unit)).rejects.toThrow(/payments\.refund_line_exceeds/u);
    expect((await rig.admin.query('SELECT 1 FROM order_refunds WHERE order_id = $1', [orderId])).rowCount).toBe(0);
  });

  it('a refund row without its ledger row, or a ledger row that is not its amount, fails at commit', async () => {
    const { orderId } = await collectedOrder(rig, { quantity: 3 });
    const line = await lineOf(orderId);
    const client = await rig.admin.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO order_refunds (store_id, id, order_id, amount_minor, shipping_minor, actor_kind, actor_id, at)
         SELECT store_id, '33333333-3333-4333-8333-333333333333', id, $2::bigint, 0, 'owner', 'hand', now() FROM orders WHERE id = $1`,
        [orderId, line.unit.toString()],
      );
      await client.query(
        `INSERT INTO order_refund_lines (store_id, refund_id, line_id, quantity, amount_minor) SELECT store_id, '33333333-3333-4333-8333-333333333333', $2, 1, $3::bigint FROM orders WHERE id = $1`,
        [orderId, line.id, line.unit.toString()],
      );
      await expect(client.query('COMMIT')).rejects.toThrow(/payments\.refund_mismatch/u);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});

describe('PAY-4: stock goes back per line, once', () => {
  it('puts back the quantity that was ticked, and a cancel after it gives back only the rest', async () => {
    const { orderId, variantId } = await collectedOrder(rig, { quantity: 3, stock: 10 });
    expect(await stockOf(rig, variantId)).toBe(7);
    const line = await lineOf(orderId);
    await rig.orders.refundOrder(rig.owner, orderId, { lines: [{ lineId: line.id, quantity: 1, restock: false }] });
    expect(await stockOf(rig, variantId)).toBe(7);
    const restocked = await rig.orders.refundOrder(rig.owner, orderId, { lines: [{ lineId: line.id, quantity: 1, restock: true }] });
    expect(await stockOf(rig, variantId)).toBe(8);
    const movement = await rig.admin.query<{ delta: number; reason: string; order_id: string | null; refund_id: string }>("SELECT delta, reason, order_id, refund_id FROM inventory_movements WHERE reason = 'restock' AND variant_id = $1", [variantId]);
    expect(movement.rows).toEqual([{ delta: 1, reason: 'restock', order_id: null, refund_id: restocked.refund.id }]);
    // Cancelling the rest returns the units the order still held (2 of 3 were never refunded or restocked), not the one already back.
    await rig.orders.perform(rig.owner, orderId, { action: 'cancel', refundedToCustomer: true });
    expect(await stockOf(rig, variantId)).toBe(10);
    // The order's whole refund: what was still refundable, never the total again.
    const refunds = (await ledgerOf(rig, orderId)).filter((r) => r.kind === 'refund').map((r) => BigInt(r.amount_minor));
    expect(refunds.reduce((a, b) => a + b, 0n)).toBe(BigInt((await rowOf(rig, orderId)).total_minor));
  });

  it('a variant that is no longer tracked is simply not restocked', async () => {
    const { orderId, variantId } = await collectedOrder(rig, { quantity: 2 });
    await rig.admin.query('DELETE FROM inventory_levels WHERE variant_id = $1', [variantId]);
    const line = await lineOf(orderId);
    await rig.orders.refundOrder(rig.owner, orderId, { lines: [{ lineId: line.id, quantity: 1, restock: true }] });
    expect((await rig.admin.query("SELECT 1 FROM inventory_movements WHERE reason = 'restock' AND variant_id = $1", [variantId])).rowCount).toBe(0);
  });
});

describe('PAY-4: the corrections and the ledger rules together', () => {
  it('uncollecting an order that has a refund is refused', async () => {
    const { orderId } = await collectedOrder(rig, { quantity: 3 });
    const line = await lineOf(orderId);
    await rig.orders.refundOrder(rig.owner, orderId, { lines: [{ lineId: line.id, quantity: 1 }] });
    await expect(rig.orders.perform(rig.owner, orderId, { action: 'fix_uncollect', reason: 'oops' })).rejects.toMatchObject({ kind: 'conflict', code: 'payments.refund_exists' });
    expect((await rig.orders.getOrder(rig.owner, orderId)).paymentStatus).toBe('collected');
  });

  it('a return after delivery refunds what is left, and the ledger adds up to the total', async () => {
    const { orderId } = await collectedOrder(rig, { quantity: 3, method: 'cod' });
    const line = await lineOf(orderId);
    await rig.orders.refundOrder(rig.owner, orderId, { lines: [{ lineId: line.id, quantity: 1 }] });
    await rig.orders.perform(rig.owner, orderId, { action: 'return_after', refundedToCustomer: true });
    const rows = await ledgerOf(rig, orderId);
    expect(rows.filter((r) => r.kind === 'refund').map((r) => BigInt(r.amount_minor)).reduce((a, b) => a + b, 0n)).toBe(line.total);
    expect((await rowOf(rig, orderId)).refund_minor).toBe(line.total.toString());
  });
});

describe('PAY-4: two refunds of the remainder at once', () => {
  it('exactly one succeeds, and the line is never refunded beyond what it holds', async () => {
    for (let round = 0; round < 3; round += 1) {
      const { orderId } = await collectedOrder(rig, { quantity: 3 });
      const line = await lineOf(orderId);
      const attempts = await Promise.allSettled([
        rig.orders.refundOrder(rig.owner, orderId, { lines: [{ lineId: line.id, quantity: 2 }] }),
        rig.orders.refundOrder(rig.owner, orderId, { lines: [{ lineId: line.id, quantity: 2 }] }),
      ]);
      expect(attempts.filter((a) => a.status === 'fulfilled')).toHaveLength(1);
      const failure = attempts.find((a) => a.status === 'rejected');
      expect(failure).toMatchObject({ reason: { code: 'payments.refund_quantity_exceeds' } });
      expect((await ledgerOf(rig, orderId)).filter((r) => r.kind === 'refund')).toHaveLength(1);
    }
  });

  it('the database alone lets one of two writers through: the second waits for the order lock and then finds the line spent', async () => {
    const { orderId } = await collectedOrder(rig, { quantity: 3 });
    const line = await lineOf(orderId);
    const amount = (line.unit * 2n).toString();
    const write = async (refundId: string): Promise<void> => {
      const client = await rig.admin.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          `INSERT INTO order_refunds (store_id, id, order_id, amount_minor, shipping_minor, actor_kind, actor_id, at) SELECT store_id, $2, id, $3::bigint, 0, 'owner', 'hand', now() FROM orders WHERE id = $1`,
          [orderId, refundId, amount],
        );
        await client.query(`INSERT INTO order_refund_lines (store_id, refund_id, line_id, quantity, amount_minor) SELECT store_id, $2, $3, 2, $4::bigint FROM orders WHERE id = $1`, [orderId, refundId, line.id, amount]);
        await pause(200);
        await client.query(
          `INSERT INTO payment_transactions (store_id, id, order_id, kind, amount_minor, currency, provider, idempotency_key, refund_id, actor_kind, actor_id, at)
             SELECT store_id, gen_random_uuid(), id, 'refund', $3::bigint, currency, payment_method, 'hand:' || $2::text, $2::uuid, 'owner', 'hand', now() FROM orders WHERE id = $1`,
          [orderId, refundId, amount],
        );
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    };
    const attempts = await Promise.allSettled([write('44444444-4444-4444-8444-444444444444'), write('55555555-5555-4555-8555-555555555555')]);
    expect(attempts.filter((a) => a.status === 'fulfilled')).toHaveLength(1);
    expect(attempts.find((a) => a.status === 'rejected')).toMatchObject({ reason: { message: expect.stringContaining('payments.refund_line_exceeds') } });
    expect((await ledgerOf(rig, orderId)).filter((x) => x.kind === 'refund')).toHaveLength(1);
  });

  it('a refund and a cancel at once: whichever comes second finds the order as the first left it', async () => {
    const { orderId } = await collectedOrder(rig, { quantity: 3 });
    const line = await lineOf(orderId);
    const attempts = await Promise.allSettled([
      rig.orders.refundOrder(rig.owner, orderId, { lines: [{ lineId: line.id, quantity: 1 }] }),
      rig.orders.perform(rig.owner, orderId, { action: 'cancel', refundedToCustomer: true }),
    ]);
    const rows = (await ledgerOf(rig, orderId)).filter((r) => r.kind === 'refund').map((r) => BigInt(r.amount_minor));
    const order = await rig.orders.getOrder(rig.owner, orderId);
    if (order.paymentStatus === 'refunded') expect(rows.reduce((a, b) => a + b, 0n)).toBe(line.total);
    else expect(attempts[1]?.status).toBe('rejected');
    expect(attempts.some((a) => a.status === 'fulfilled')).toBe(true);
  });
});
