// PAY-2: the ledger refuses changes and removals from the database itself, and every move of money writes
// one row and one audit line in the transaction of the move.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPostgresOrders } from '../../src/modules/orders/infra/postgres-orders.ts';
import { createOrdersService } from '../../src/modules/orders/index.ts';
import { auditOf, closeRig, collectedOrder, createOrdersRig, drive, ledgerOf, makeVariant, place, type OrdersRig } from './ledger-kit.ts';
import { rowOf, triple } from '../orders/kit.ts';

let rig: OrdersRig;
beforeAll(async () => {
  rig = await createOrdersRig();
});
afterAll(async () => {
  await closeRig(rig);
});

describe('PAY-2: the ledger is added to and never changed', () => {
  it('refuses UPDATE, DELETE and TRUNCATE even from the owner role', async () => {
    const { orderId } = await collectedOrder(rig);
    await expect(rig.admin.query('UPDATE payment_transactions SET amount_minor = amount_minor + 1 WHERE order_id = $1', [orderId])).rejects.toThrow(/payments\.ledger_immutable/u);
    await expect(rig.admin.query('DELETE FROM payment_transactions WHERE order_id = $1', [orderId])).rejects.toThrow(/payments\.ledger_immutable/u);
    await expect(rig.admin.query('TRUNCATE payment_transactions')).rejects.toThrow(/payments\.ledger_immutable/u);
    expect((await ledgerOf(rig, orderId)).length).toBe(1);
  });

  it('collect writes one capture of the total, with an audit line, in the move', async () => {
    const { orderId } = await collectedOrder(rig);
    const total = (await rowOf(rig, orderId)).total_minor;
    const rows = await ledgerOf(rig, orderId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'capture', amount_minor: total, provider: 'manual', actor_kind: 'owner', refund_id: null });
    expect(rows[0]?.idempotency_key).toBe(`collect:${orderId}:0`);
    const audit = await auditOf(rig, orderId);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ action: 'payment.capture', actor_kind: 'owner' });
    expect(audit[0]?.details).toMatchObject({ kind: 'capture', amountMinor: total });
  });

  it('a gateway capture is keyed by the gateway, and the same one again writes nothing and moves nothing', async () => {
    const variantId = await makeVariant(rig, { stock: 5 });
    const placed = await place(rig, { variantId, method: 'manual' });
    await drive(rig, placed.orderId, [{ action: 'confirm' }]);
    const payment = { providerRef: 'pay_123', idempotencyKey: 'evt_1' };
    await rig.orders.perform(rig.owner, placed.orderId, { action: 'collect', payment });
    const version = (await rowOf(rig, placed.orderId)).version;
    const again = await rig.orders.perform(rig.owner, placed.orderId, { action: 'collect', payment });
    expect(again.paymentStatus).toBe('collected');
    expect((await rowOf(rig, placed.orderId)).version).toBe(version);
    const rows = await ledgerOf(rig, placed.orderId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ idempotency_key: 'evt_1', provider_ref: 'pay_123' });
    expect(await auditOf(rig, placed.orderId)).toHaveLength(1);
  });

  it('the key of one order cannot be used to collect another', async () => {
    const a = await place(rig, { variantId: await makeVariant(rig, { stock: 5 }), method: 'manual' });
    const b = await place(rig, { variantId: await makeVariant(rig, { stock: 5 }), method: 'manual' });
    await drive(rig, a.orderId, [{ action: 'confirm' }]);
    await drive(rig, b.orderId, [{ action: 'confirm' }]);
    const payment = { providerRef: 'pay_9', idempotencyKey: 'evt_shared' };
    await rig.orders.perform(rig.owner, a.orderId, { action: 'collect', payment });
    await expect(rig.orders.perform(rig.owner, b.orderId, { action: 'collect', payment })).rejects.toMatchObject({ kind: 'conflict', code: 'payments.idempotency_reused' });
    expect(await triple(rig, b.orderId)).toBe('confirmed/unfulfilled/pending/0');
    expect(await ledgerOf(rig, b.orderId)).toHaveLength(0);
  });

  it('uncollect writes a correction of the net, and collecting again is a new capture with a new key', async () => {
    const { orderId } = await collectedOrder(rig);
    const total = (await rowOf(rig, orderId)).total_minor;
    await rig.orders.perform(rig.owner, orderId, { action: 'fix_uncollect', reason: 'wrong order' });
    await rig.orders.perform(rig.owner, orderId, { action: 'collect' });
    const rows = await ledgerOf(rig, orderId);
    expect(rows.map((r) => r.kind).toSorted()).toEqual(['capture', 'capture', 'correction']);
    expect(rows.find((r) => r.kind === 'correction')?.amount_minor).toBe(total);
    expect(new Set(rows.map((r) => r.idempotency_key)).size).toBe(3);
    // The test clock stands still, so rows of one instant have no order of their own: the set is what counts.
    expect((await auditOf(rig, orderId)).map((a) => a.action).toSorted()).toEqual(['payment.capture', 'payment.capture', 'payment.correction']);
  });

  it('cancel of a collected order writes one refund of all of it, and still records the order refund', async () => {
    const { orderId } = await collectedOrder(rig);
    const total = (await rowOf(rig, orderId)).total_minor;
    await rig.orders.perform(rig.owner, orderId, { action: 'cancel', refundedToCustomer: true });
    const rows = await ledgerOf(rig, orderId);
    expect(rows.filter((r) => r.kind === 'refund')).toHaveLength(1);
    expect(rows.find((r) => r.kind === 'refund')).toMatchObject({ amount_minor: total, refund_id: null });
    expect((await rowOf(rig, orderId)).refund_minor).toBe(total);
    expect((await auditOf(rig, orderId)).map((a) => a.action).toSorted()).toEqual(['payment.capture', 'payment.refund']);
  });

  it('a cash order collected on delivery, then returned after delivery, is refunded once', async () => {
    const { orderId } = await collectedOrder(rig, { method: 'cod' });
    await rig.orders.perform(rig.owner, orderId, { action: 'return_after', refundedToCustomer: true, restock: true });
    expect((await ledgerOf(rig, orderId)).map((r) => r.kind).toSorted()).toEqual(['capture', 'refund']);
  });

  it('a move with no money writes nothing: confirming, shipping, voiding', async () => {
    const placed = await place(rig, { variantId: await makeVariant(rig, { stock: 5 }), method: 'cod' });
    await drive(rig, placed.orderId, [{ action: 'confirm' }, { action: 'cancel' }]);
    expect(await ledgerOf(rig, placed.orderId)).toHaveLength(0);
    expect(await auditOf(rig, placed.orderId)).toHaveLength(0);
  });

  it('a move that is rolled back leaves no row and no audit line', async () => {
    // The same repository, but the announcement of the status change fails: the move is already written when it does.
    const repository = createPostgresOrders(rig.catalog.stores.td.db, { on: () => ({ priceAndHold: () => Promise.reject(new Error('unused')), releaseHold: () => Promise.resolve(), retakeCoupon: () => Promise.resolve() }) }, rig.catalog.stores.clock);
    const failing = createOrdersService({
      repository: { ...repository, inStore: (storeId, context, fn) => repository.inStore(storeId, context, (tx) => fn({ ...tx, announce: () => Promise.reject(new Error('announce failed')) })) },
      clock: rig.catalog.stores.clock,
    });
    const { orderId } = await collectedOrder(rig, { method: 'cod' });
    await rig.orders.perform(rig.owner, orderId, { action: 'fix_uncollect', reason: 'x' });
    await expect(failing.perform(rig.owner, orderId, { action: 'collect' })).rejects.toThrow('announce failed');
    expect(await triple(rig, orderId)).toBe('confirmed/delivered/pending/1');
    expect((await ledgerOf(rig, orderId)).map((r) => r.kind).toSorted()).toEqual(['capture', 'correction']);
    expect((await auditOf(rig, orderId)).map((a) => a.action).toSorted()).toEqual(['payment.capture', 'payment.correction']);
  });
});
