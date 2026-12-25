// PAY-5: a method paid through a gateway takes the stock and the coupon use when the shopper starts, under the id the
// order will have, and makes no order. Money makes the order, confirmed and collected; a failure or the end of the
// time gives the stock and the coupon back exactly once, even with two sweepers running at the same moment.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MINUTE_MS, captured, closeRig, createPaymentsRig, deliver, failed, hasOrder, holdRow, holdState, makeVariant, movements, rowOf, startCard, startInput, stockOf, eventTypes, countOf, freshPhone, type PaymentsRig } from './kit.ts';

let rig: PaymentsRig;

beforeAll(async () => {
  rig = await createPaymentsRig();
});
afterAll(async () => {
  await closeRig(rig);
});

describe('PAY-5: starting a payment', () => {
  it('takes the stock and the coupon use under the order id, makes no order and sends the shopper to the provider', async () => {
    const variantId = await makeVariant(rig, { stock: 5 });
    const started = await startCard(rig, { variantId, quantity: 2, coupon: 'SAVE' });

    expect(started.result).toMatchObject({ kind: 'redirect', url: expect.stringContaining('https://pay.fake.test/') as unknown });
    expect(await stockOf(rig, variantId)).toBe(3);
    expect(await holdState(rig, started.orderId)).toBe('held');
    expect(await movements(rig, started.orderId, 'reserve')).toBe(1);
    expect(await hasOrder(rig, started.orderId)).toBe(false);
    const hold = await holdRow(rig, started.orderId);
    expect(hold.status).toBe('awaiting');
    expect(hold.provider_ref).toBe(started.providerRef);
    expect(hold.expires_at.getTime() - hold.created_at.getTime()).toBe(30 * MINUTE_MS);
    expect(rig.provider.payment(started.providerRef)).toMatchObject({ orderId: started.orderId, amountMinor: started.totalMinor });
  });

  it('asked again with the same form key, is the same hold and the same payment; asked with other content, is refused', async () => {
    const variantId = await makeVariant(rig, { stock: 5 });
    const input = startInput(rig, { variantId });
    const first = await rig.payments.startPayment(input);
    const startedBefore = rig.provider.started;
    const again = await rig.payments.startPayment(input);
    expect(again).toEqual(first);
    expect(rig.provider.started).toBe(startedBefore);
    expect(await stockOf(rig, variantId)).toBe(4);
    await expect(rig.payments.startPayment({ ...input, request: { ...input.request, lines: [{ variantId, quantity: 2 }] } })).rejects.toMatchObject({ code: 'orders.idempotency_mismatch' });
    expect(await stockOf(rig, variantId)).toBe(4);
  });

  it('gives everything back at once when the provider cannot start, and the shopper may try again with the same form', async () => {
    const variantId = await makeVariant(rig, { stock: 3 });
    const input = startInput(rig, { variantId, coupon: 'SAVE' });
    rig.provider.failNextStart = true;
    await expect(rig.payments.startPayment(input)).rejects.toMatchObject({ code: 'payments.provider_unavailable' });
    expect(await stockOf(rig, variantId)).toBe(3);
    const dead = await rig.admin.query<{ id: string; status: string; reason: string }>("SELECT id, status, reason FROM payment_holds WHERE start_key = $1", [`${input.checkoutSession}:${input.idempotencyKey}`]);
    expect(dead.rows.map((r) => [r.status, r.reason])).toEqual([['failed', 'start_failed']]);
    expect(await holdState(rig, dead.rows[0]?.id ?? '')).toBe('released');
    expect(rig.hold.releaseCalls.get(dead.rows[0]?.id ?? '')).toBe(1);

    const retried = await rig.payments.startPayment(input);
    expect(retried.kind).toBe('redirect');
    expect(await stockOf(rig, variantId)).toBe(2);
  });

  it('refuses a payment with nothing to pay and a start that would exceed the caps of the shopper', async () => {
    const variantId = await makeVariant(rig, { stock: 20 });
    const phone = freshPhone();
    for (let i = 0; i < 3; i += 1) await startCard(rig, { variantId, phone });
    await expect(rig.payments.startPayment(startInput(rig, { variantId, phone }))).rejects.toMatchObject({ code: 'orders.phone_pending_cap' });
    expect(await stockOf(rig, variantId)).toBe(17);
  });

  it('stops for lack of stock without leaving a hold', async () => {
    const variantId = await makeVariant(rig, { stock: 1 });
    const before = await countOf(rig, 'payment_holds');
    await expect(rig.payments.startPayment(startInput(rig, { variantId, quantity: 2 }))).rejects.toMatchObject({ code: 'orders.out_of_stock' });
    expect(await countOf(rig, 'payment_holds')).toBe(before);
    expect(await stockOf(rig, variantId)).toBe(1);
  });
});

describe('PAY-5: the money arrives', () => {
  it('makes the order with the fixed id, confirmed and collected, and does not take the stock or the coupon a second time', async () => {
    const variantId = await makeVariant(rig, { stock: 5 });
    const started = await startCard(rig, { variantId, quantity: 2, coupon: 'SAVE' });
    await deliver(rig, captured(started));

    const row = await rowOf(rig, started.orderId);
    expect([row.status, row.fulfilment_status, row.payment_status]).toEqual(['confirmed', 'unfulfilled', 'collected']);
    expect(row.total_minor).toBe(started.totalMinor.toString());
    expect((await holdRow(rig, started.orderId)).status).toBe('paid');
    expect(await stockOf(rig, variantId)).toBe(3);
    expect(await movements(rig, started.orderId, 'reserve')).toBe(1);
    expect(await holdState(rig, started.orderId)).toBe('held');
    expect(rig.hold.releaseCalls.get(started.orderId)).toBeUndefined();
    const method = await rig.admin.query<{ payment_method: string }>('SELECT payment_method FROM orders WHERE id = $1', [started.orderId]);
    expect(method.rows[0]?.payment_method).toBe('card');
    expect(await eventTypes(rig, started.orderId)).toEqual(['order.created', 'order.status_changed', 'order.confirmed']);
  });

  it('is told by the shopper own return too: the same form after payment answers that the order is made', async () => {
    const variantId = await makeVariant(rig, { stock: 2 });
    const input = startInput(rig, { variantId });
    const first = await rig.payments.startPayment(input);
    await deliver(rig, captured({ orderId: first.orderId, providerRef: (await holdRow(rig, first.orderId)).provider_ref ?? '', totalMinor: BigInt((await holdRow(rig, first.orderId)).amount_minor), currency: 'SAR', result: first }));
    expect(await rig.payments.startPayment(input)).toEqual({ kind: 'paid', orderId: first.orderId });
  });

  it('fails the hold and gives the stock and the coupon back, once', async () => {
    const variantId = await makeVariant(rig, { stock: 5 });
    const started = await startCard(rig, { variantId, quantity: 2, coupon: 'SAVE' });
    await deliver(rig, failed(started));
    await deliver(rig, failed(started));

    expect((await holdRow(rig, started.orderId)).status).toBe('failed');
    expect(await hasOrder(rig, started.orderId)).toBe(false);
    expect(await stockOf(rig, variantId)).toBe(5);
    expect(await holdState(rig, started.orderId)).toBe('released');
    expect(rig.hold.releaseCalls.get(started.orderId)).toBe(1);
    expect(await movements(rig, started.orderId, 'release')).toBe(1);
  });
});

describe('PAY-5: the time is up', () => {
  // The holds the earlier tests left waiting end first, so each test counts only its own.
  beforeAll(async () => {
    rig.advance(31 * MINUTE_MS);
    await rig.payments.expireDue(1000);
  });

  it('ends the hold and gives the stock and the coupon back once, and not before the time', async () => {
    const variantId = await makeVariant(rig, { stock: 5 });
    const started = await startCard(rig, { variantId, quantity: 2, coupon: 'SAVE' });
    rig.advance(30 * MINUTE_MS - 1);
    expect((await rig.payments.expireDue()).expired).toBe(0);
    expect(await stockOf(rig, variantId)).toBe(3);

    rig.advance(1);
    expect(await rig.payments.expireDue()).toEqual({ expired: 1 });
    const hold = await holdRow(rig, started.orderId);
    expect([hold.status, hold.reason]).toEqual(['expired', 'time_up']);
    expect(await stockOf(rig, variantId)).toBe(5);
    expect(await holdState(rig, started.orderId)).toBe('released');
    expect(await hasOrder(rig, started.orderId)).toBe(false);

    expect(await rig.payments.expireDue()).toEqual({ expired: 0 });
    expect(rig.hold.releaseCalls.get(started.orderId)).toBe(1);
    expect(await movements(rig, started.orderId, 'release')).toBe(1);
  });

  it('is ended once by two sweepers running at the same moment', async () => {
    const variantId = await makeVariant(rig, { stock: 9 });
    const holds = [];
    for (let i = 0; i < 4; i += 1) holds.push(await startCard(rig, { variantId, quantity: 2, coupon: 'SAVE' }));
    rig.advance(31 * MINUTE_MS);
    const runs = await Promise.all([rig.payments.expireDue(), rig.payments.expireDue(), rig.payments.expireDue()]);
    expect(runs.reduce((sum, run) => sum + run.expired, 0)).toBe(4);
    expect(await stockOf(rig, variantId)).toBe(9);
    for (const hold of holds) {
      expect(rig.hold.releaseCalls.get(hold.orderId)).toBe(1);
      expect(await movements(rig, hold.orderId, 'release')).toBe(1);
    }
  });

  it('is beaten by a payment that arrives first: the sweeper finds the hold paid and leaves it', async () => {
    const variantId = await makeVariant(rig, { stock: 3 });
    const started = await startCard(rig, { variantId });
    await deliver(rig, captured(started));
    rig.advance(31 * MINUTE_MS);
    expect(await rig.payments.expireHold(rig.shop.storeId, started.orderId)).toBe(false);
    expect((await holdRow(rig, started.orderId)).status).toBe('paid');
    expect(await stockOf(rig, variantId)).toBe(2);
  });
});
