// PAY-7: a notification heard twice, or for a hold that has ended, changes nothing; money that arrives after the time was
// up makes the order when the stock is still there and goes back through the provider, with a line in the activity log,
// when it is not.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  MINUTE_MS,
  auditActions,
  captured,
  closeRig,
  countOf,
  createPaymentsRig,
  deliver,
  eventId,
  eventTypes,
  failed,
  hasOrder,
  holdRow,
  makeVariant,
  movements,
  otherShop,
  place,
  rowOf,
  startCard,
  stockOf,
  type PaymentsRig,
} from './kit.ts';

let rig: PaymentsRig;

beforeAll(async () => {
  rig = await createPaymentsRig();
});
afterAll(async () => {
  await closeRig(rig);
});

async function orderState(orderId: string): Promise<string> {
  const row = await rowOf(rig, orderId);
  return `${row.status}/${row.payment_status}/v${String(row.version)}`;
}

describe('PAY-7: a repeat changes nothing', () => {
  it('the same notification twice makes one order', async () => {
    const variantId = await makeVariant(rig, { stock: 4 });
    const started = await startCard(rig, { variantId, quantity: 2 });
    const event = captured(started);
    await deliver(rig, event);
    const after = await orderState(started.orderId);
    const events = await eventTypes(rig, started.orderId);

    await deliver(rig, event);
    await Promise.all([deliver(rig, event), deliver(rig, event)]);

    expect(await orderState(started.orderId)).toBe(after);
    expect(await eventTypes(rig, started.orderId)).toEqual(events);
    expect(await countOf(rig, 'orders', 'id = $1', [started.orderId])).toBe(1);
    expect(await stockOf(rig, variantId)).toBe(2);
    // The ledger has the one capture, under the gateway's reference and the event's key, for the whole total.
    const ledger = await rig.admin.query<{ kind: string; amount: string; ref: string | null; key: string }>(
      'SELECT kind, amount_minor::text AS amount, provider_ref AS ref, idempotency_key AS key FROM payment_transactions WHERE order_id = $1',
      [started.orderId],
    );
    expect(ledger.rows).toEqual([{ kind: 'capture', amount: started.totalMinor.toString(), ref: started.providerRef, key: event.eventId }]);
  });

  it('a second capture with another event id, a failure or a late expiry after the payment, changes nothing', async () => {
    const variantId = await makeVariant(rig, { stock: 4 });
    const started = await startCard(rig, { variantId });
    await deliver(rig, captured(started));
    const after = await orderState(started.orderId);

    await deliver(rig, captured(started, eventId()));
    await deliver(rig, failed(started));
    rig.advance(31 * MINUTE_MS);
    await rig.payments.expireDue();

    expect(await orderState(started.orderId)).toBe(after);
    expect((await holdRow(rig, started.orderId)).status).toBe('paid');
    expect(await stockOf(rig, variantId)).toBe(3);
    expect(rig.hold.releaseCalls.get(started.orderId)).toBeUndefined();
  });

  it('a capture after the hold failed makes no order and gives nothing back twice', async () => {
    const variantId = await makeVariant(rig, { stock: 4 });
    const started = await startCard(rig, { variantId });
    await deliver(rig, failed(started));
    await deliver(rig, captured(started));
    expect((await holdRow(rig, started.orderId)).status).toBe('failed');
    expect(await hasOrder(rig, started.orderId)).toBe(false);
    expect(await stockOf(rig, variantId)).toBe(4);
    expect(await movements(rig, started.orderId, 'release')).toBe(1);
  });

  it('a failure after the time is up leaves the expired hold as the sweeper left it', async () => {
    const variantId = await makeVariant(rig, { stock: 4 });
    const started = await startCard(rig, { variantId });
    rig.advance(31 * MINUTE_MS);
    await rig.payments.expireHold(rig.shop.storeId, started.orderId);
    await deliver(rig, failed(started));
    const hold = await holdRow(rig, started.orderId);
    expect([hold.status, hold.reason]).toEqual(['expired', 'time_up']);
    expect(await movements(rig, started.orderId, 'release')).toBe(1);
  });
});

describe('PAY-7: money that arrives after the time was up', () => {
  it('makes the order when the stock is still there, takes it again once, and gives it back once if the order is cancelled', async () => {
    const variantId = await makeVariant(rig, { stock: 3 });
    const started = await startCard(rig, { variantId, quantity: 2 });
    rig.advance(31 * MINUTE_MS);
    await rig.payments.expireHold(rig.shop.storeId, started.orderId);
    expect(await stockOf(rig, variantId)).toBe(3);

    const event = captured(started);
    await deliver(rig, event);
    await deliver(rig, event);

    const row = await rowOf(rig, started.orderId);
    expect([row.status, row.payment_status]).toEqual(['confirmed', 'collected']);
    expect((await holdRow(rig, started.orderId)).status).toBe('paid');
    expect(await stockOf(rig, variantId)).toBe(1);
    expect(await movements(rig, started.orderId, 'reserve_late')).toBe(1);
    expect(rig.provider.refunds.size).toBe(0);

    await rig.orders.perform(rig.owner, started.orderId, { action: 'cancel', refundedToCustomer: true });
    expect(await stockOf(rig, variantId)).toBe(3);
    expect(await movements(rig, started.orderId, 'release_late')).toBe(1);
    await rig.orders.perform(rig.owner, started.orderId, { action: 'cancel', refundedToCustomer: true }).catch(() => undefined);
    expect(await stockOf(rig, variantId)).toBe(3);
  });

  it('a late order refunded by a line with its stock, then cancelled, gives back the rest only, from the late reservation', async () => {
    const variantId = await makeVariant(rig, { stock: 3 });
    const started = await startCard(rig, { variantId, quantity: 2 });
    rig.advance(31 * MINUTE_MS);
    await rig.payments.expireHold(rig.shop.storeId, started.orderId);
    await deliver(rig, captured(started));
    expect(await stockOf(rig, variantId)).toBe(1);

    const line = (await rig.orders.getOrder(rig.owner, started.orderId)).lines[0];
    if (line === undefined) throw new Error('no line');
    await rig.orders.refundOrder(rig.owner, started.orderId, { lines: [{ lineId: line.id, quantity: 1, restock: true }] });
    expect(await stockOf(rig, variantId)).toBe(2);
    await rig.orders.perform(rig.owner, started.orderId, { action: 'cancel', refundedToCustomer: true });
    expect(await stockOf(rig, variantId)).toBe(3);
  });

  it('counts the coupon of a late order again: the shopper paid its price, so the next shopper meets the limit', async () => {
    const variantId = await makeVariant(rig, { stock: 3 });
    const started = await startCard(rig, { variantId });
    rig.advance(31 * MINUTE_MS);
    await rig.payments.expireHold(rig.shop.storeId, started.orderId);
    // What the real hold left behind when the time ran out: the order's use of the coupon, given back.
    const couponId = randomUUID();
    await rig.admin.query("INSERT INTO coupons (store_id, id, code, kind, amount, max_uses) VALUES ($1, $2, $3, 'fixed', 100, 1)", [rig.shop.storeId, couponId, `LATE${couponId.slice(0, 6)}`]);
    await rig.admin.query('INSERT INTO coupon_redemptions (store_id, order_id, coupon_id, discount_amount, held_at, released_at) VALUES ($1, $2, $3, 100, now(), now())', [rig.shop.storeId, started.orderId, couponId]);

    await deliver(rig, captured(started));

    const held = await rig.admin.query<{ released: Date | null }>('SELECT released_at AS released FROM coupon_redemptions WHERE order_id = $1', [started.orderId]);
    expect(held.rows).toEqual([{ released: null }]);
  });

  it('treats a capture that comes after the time but before the sweeper the same way', async () => {
    const variantId = await makeVariant(rig, { stock: 3 });
    const started = await startCard(rig, { variantId });
    rig.advance(31 * MINUTE_MS);
    await deliver(rig, captured(started));
    expect((await rowOf(rig, started.orderId)).payment_status).toBe('collected');
    expect((await holdRow(rig, started.orderId)).status).toBe('paid');
    expect(await stockOf(rig, variantId)).toBe(2);
    expect(await movements(rig, started.orderId, 'reserve_late')).toBe(1);
  });

  it('pays the money back through the provider and records it when the stock is gone, once', async () => {
    const variantId = await makeVariant(rig, { stock: 1 });
    const started = await startCard(rig, { variantId });
    rig.advance(31 * MINUTE_MS);
    await rig.payments.expireHold(rig.shop.storeId, started.orderId);
    await place(rig, { variantId });
    expect(await stockOf(rig, variantId)).toBe(0);

    const event = captured(started);
    await deliver(rig, event);
    await deliver(rig, event);

    const hold = await holdRow(rig, started.orderId);
    expect([hold.status, hold.reason]).toEqual(['refunded_late', 'out_of_stock']);
    expect(await hasOrder(rig, started.orderId)).toBe(false);
    expect([...rig.provider.refunds.values()].filter((r) => r.orderId === started.orderId)).toEqual([
      expect.objectContaining({ providerRef: started.providerRef, amountMinor: started.totalMinor, currency: started.currency }) as unknown,
    ]);
    expect(await auditActions(rig, started.orderId)).toEqual(['payment.refunded_late']);
    expect(await stockOf(rig, variantId)).toBe(0);
    expect(await movements(rig, started.orderId, 'reserve_late')).toBe(0);
  });

  it('keeps the hold open and says so when the provider refuses the refund, and finishes it when the notification comes again', async () => {
    const variantId = await makeVariant(rig, { stock: 1 });
    const started = await startCard(rig, { variantId });
    rig.advance(31 * MINUTE_MS);
    await rig.payments.expireHold(rig.shop.storeId, started.orderId);
    await place(rig, { variantId });

    rig.provider.refuseRefunds = true;
    const event = captured(started);
    await deliver(rig, event);
    expect((await holdRow(rig, started.orderId)).status).toBe('expired');
    expect(await auditActions(rig, started.orderId)).toEqual(['payment.refund_pending']);

    rig.provider.refuseRefunds = false;
    await deliver(rig, event);
    expect((await holdRow(rig, started.orderId)).status).toBe('refunded_late');
  });
});

describe('PAY-7: what is not a payment of the hold is not taken for one', () => {
  it('a notification with a bad signature is refused and changes nothing', async () => {
    const variantId = await makeVariant(rig, { stock: 2 });
    const started = await startCard(rig, { variantId });
    const forged = rig.provider.forged(captured(started));
    await expect(rig.payments.receiveNotification({ storeId: rig.shop.storeId, method: 'card', ...forged })).rejects.toMatchObject({ code: 'payments.notification_rejected' });
    expect((await holdRow(rig, started.orderId)).status).toBe('awaiting');
    expect(await hasOrder(rig, started.orderId)).toBe(false);
  });

  it('a capture of another amount, in another currency or under another reference makes no order and leaves a line for a person', async () => {
    const variantId = await makeVariant(rig, { stock: 2 });
    const started = await startCard(rig, { variantId });
    await deliver(rig, { ...captured(started), amountMinor: (started.totalMinor - 1n).toString() });
    await deliver(rig, { ...captured(started), currency: 'USD' });
    await deliver(rig, { ...captured(started), providerRef: 'fakepay_other' });
    expect((await holdRow(rig, started.orderId)).status).toBe('awaiting');
    expect(await hasOrder(rig, started.orderId)).toBe(false);
    expect(await auditActions(rig, started.orderId)).toEqual(['payment.capture_mismatch', 'payment.capture_mismatch', 'payment.capture_mismatch']);

    await deliver(rig, captured(started));
    expect((await holdRow(rig, started.orderId)).status).toBe('paid');
  });

  it('a notification for another store, or for an order that has no hold, changes nothing', async () => {
    const variantId = await makeVariant(rig, { stock: 2 });
    const started = await startCard(rig, { variantId });
    const other = await otherShop(rig);
    await deliver(rig, captured(started), other.storeId);
    await deliver(rig, { ...captured(started), orderId: '11111111-1111-4111-8111-111111111111' });
    await deliver(rig, { ...captured(started), orderId: 'not-an-id' });
    expect((await holdRow(rig, started.orderId)).status).toBe('awaiting');
    await expect(rig.payments.receiveNotification({ storeId: 'nope', method: 'card', body: new Uint8Array(), headers: {} })).rejects.toMatchObject({ kind: 'not_found' });
  });
});
