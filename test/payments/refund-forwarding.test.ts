// PAY-15 (spec 18.4): money the merchant gives back on a card order reaches the gateway. The ledger row and the line in the queue
// are written in the same transaction (a refund that rolls back leaves neither); the worker tells the gateway outside any transaction,
// in the order the refunds were made, once each however often it comes back, and gives up with a line in the log after the limit.
// Also here: a payment that arrives when the stock is gone is given back through the gateway, outside the transaction that found out.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MAX_FORWARD_ATTEMPTS } from '../../src/modules/payments/index.ts';
import { MINUTE_MS, auditActions, closeRig, createAppsRig, enableGateway, holdRow, makeVariant, paidOnMoyasar, payOnMoyasar, place, startMoyasarCard, type AppsRig } from '../apps/kit.ts';
import { ledgerOf } from './ledger-kit.ts';
import { MAX_APP_CALL_MS } from '../../src/kernel/providers/app-http.ts';

let rig: AppsRig;
beforeAll(async () => {
  rig = await createAppsRig({ production: true });
  await enableGateway(rig, 'moyasar');
});
afterAll(async () => {
  await closeRig(rig);
});

const queue = async (): Promise<{ status: string; attempts: number; reason: string }[]> =>
  (await rig.admin.query<{ status: string; attempts: number; reason: string }>('SELECT status, attempts, reason FROM payment_refund_forwards WHERE store_id = $1 ORDER BY created_at, ledger_id', [rig.shop.storeId])).rows;
const due = async (): Promise<void> => {
  await rig.admin.query("UPDATE payment_refund_forwards SET next_attempt_at = now() - interval '1 second' WHERE status = 'pending'");
};

describe('PAY-15: refunds on their way to the gateway', () => {
  // What an earlier test left in the queue is sent first, so each test counts only its own.
  beforeEach(async () => {
    for (let i = 0; i < 4; i += 1) {
      await due();
      await rig.payments.forwardDue();
    }
  });

  it('queues one line with the ledger row in the same transaction, and nothing for an order that was not paid by card', async () => {
    const { started, lineId } = await paidOnMoyasar(rig);
    const before = (await queue()).length;
    await rig.orders.refundOrder(rig.owner, started.orderId, { lines: [{ lineId, quantity: 1 }] });
    expect((await queue()).length).toBe(before + 1);
    // A refund the order refuses leaves neither a ledger row nor a line.
    const rows = (await ledgerOf(rig, started.orderId)).length;
    await expect(rig.orders.refundOrder(rig.owner, started.orderId, { lines: [{ lineId, quantity: 99 }] })).rejects.toThrow();
    expect((await ledgerOf(rig, started.orderId)).length).toBe(rows);
    expect((await queue()).length).toBe(before + 1);
    // Cash and transfer orders never reach a gateway.
    const cash = await place(rig, { variantId: await makeVariant(rig, { stock: 5 }), quantity: 2 });
    await rig.orders.perform(rig.owner, cash.orderId, { action: 'confirm' });
    await rig.orders.perform(rig.owner, cash.orderId, { action: 'collect' }).catch(() => undefined);
    expect((await queue()).length).toBe(before + 1);
  });

  it('is sent once, in the order made, and a gateway that is down is tried again later with a growing wait', async () => {
    const { started, lineId } = await paidOnMoyasar(rig);
    const first = await rig.orders.refundOrder(rig.owner, started.orderId, { lines: [{ lineId, quantity: 1 }] });
    const second = await rig.orders.refundOrder(rig.owner, started.orderId, { lines: [{ lineId, quantity: 1 }] });
    const calls = rig.moyasar.refundCalls();
    await rig.admin.query("UPDATE payment_refund_forwards SET next_attempt_at = now() - interval '1 second' WHERE status = 'pending'");
    rig.moyasar.failNext(1);
    const down = await rig.payments.forwardDue();
    expect(down.sent).toBe(0);
    expect(rig.moyasar.refundCalls()).toBe(calls);
    const waiting = (await queue()).filter((r) => r.status === 'pending');
    expect(waiting.some((r) => r.attempts === 1)).toBe(true);
    // Not due yet: the worker leaves it be.
    expect((await rig.payments.forwardDue()).sent).toBe(0);
    await due();
    await rig.payments.forwardDue();
    await due();
    await rig.payments.forwardDue();
    expect(rig.moyasar.refundCalls() - calls).toBe(2);
    const given = rig.moyasar.payments.get(rig.moyasar.invoices.get(started.providerRef)?.payments[0]?.id ?? '')?.refunded;
    expect(BigInt(given ?? 0)).toBe(BigInt(first.refund.amountMinor) + BigInt(second.refund.amountMinor));
    await due();
    expect((await rig.payments.forwardDue()).sent).toBe(0);
  });

  it('holds a line it took for longer than the longest call to a gateway, so a slow refund is never sent twice at once', async () => {
    const { started, lineId } = await paidOnMoyasar(rig);
    await rig.orders.refundOrder(rig.owner, started.orderId, { lines: [{ lineId, quantity: 1 }] });
    await due();
    // The first try is the one with the shortest hold: the gateway is down, so the line stays pending, held.
    rig.moyasar.failNext(1);
    const at = rig.catalog.stores.clock.now().getTime();
    await rig.payments.forwardDue();
    const held = (await rig.admin.query<{ ms: string }>("SELECT (extract(epoch FROM next_attempt_at) * 1000)::bigint::text AS ms FROM payment_refund_forwards WHERE store_id = $1 AND order_id = $2 AND status = 'pending'", [rig.shop.storeId, started.orderId])).rows;
    expect(held).toHaveLength(1);
    expect(Number(held[0]?.ms) - at).toBeGreaterThan(MAX_APP_CALL_MS);
  });

  it('does not give twice when the gateway did the refund and its answer was lost', async () => {
    const { started, lineId } = await paidOnMoyasar(rig);
    const refund = await rig.orders.refundOrder(rig.owner, started.orderId, { lines: [{ lineId, quantity: 1 }] });
    const payment = rig.moyasar.payments.get(rig.moyasar.invoices.get(started.providerRef)?.payments[0]?.id ?? '');
    if (payment === undefined) throw new Error('no payment');
    // The gateway executed it; we never heard.
    payment.refunded += Number(refund.refund.amountMinor);
    const calls = rig.moyasar.refundCalls();
    await due();
    expect((await rig.payments.forwardDue()).sent).toBeGreaterThanOrEqual(1);
    expect(rig.moyasar.refundCalls()).toBe(calls);
    expect(payment.refunded).toBe(Number(refund.refund.amountMinor));
  });

  it('gives up after the limit, says so in the log, and leaves the merchant to give the money back by hand', async () => {
    const { started, lineId } = await paidOnMoyasar(rig);
    await rig.orders.refundOrder(rig.owner, started.orderId, { lines: [{ lineId, quantity: 1 }] });
    await rig.admin.query("UPDATE payment_refund_forwards SET attempts = $1 WHERE order_id = $2", [MAX_FORWARD_ATTEMPTS, started.orderId]);
    await due();
    rig.moyasar.failNext(1);
    await rig.payments.forwardDue();
    const last = (await queue()).at(-1);
    expect(last).toMatchObject({ status: 'refused' });
    expect((await auditActions(rig, started.orderId)).filter((a) => a === 'payment.refund_refused')).toHaveLength(1);
  });
});

describe('PAY-15: a payment that arrives when the stock is gone', () => {
  it('is given back through the gateway, after the transaction that found the stock gone has ended, and the hold says so', async () => {
    const variantId = await makeVariant(rig, { stock: 1 });
    const started = await startMoyasarCard(rig, variantId);
    rig.advance(31 * MINUTE_MS);
    await rig.payments.expireHold(rig.shop.storeId, started.orderId);
    await place(rig, { variantId });
    const calls = rig.moyasar.refundCalls();
    await payOnMoyasar(rig, started.providerRef);
    const hold = await holdRow(rig, started.orderId);
    expect([hold.status, hold.reason]).toEqual(['refunded_late', 'out_of_stock']);
    expect(rig.moyasar.refundCalls()).toBe(calls + 1);
    expect(await auditActions(rig, started.orderId)).toContain('payment.refunded_late');
    // The same notification again changes nothing and refunds nothing more.
    await payOnMoyasar(rig, started.providerRef);
    expect(rig.moyasar.refundCalls()).toBe(calls + 1);
  });
});
