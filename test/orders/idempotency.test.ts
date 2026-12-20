// ORD-4: two requests with the same key at the same moment make ONE order and get the same
// answer. The row of the key is written first, so the second request waits for the first.
// The contenders are real concurrent transactions on separate connections.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '../../src/kernel/errors.ts';
import { DAY, HOUR_MS, closeRig, countOf, createOrdersRig, eventTypes, makeVariant, place, placeInput, stockOf, type OrdersRig } from './kit.ts';

let rig: OrdersRig;

beforeAll(async () => {
  rig = await createOrdersRig();
});
afterAll(async () => {
  await closeRig(rig);
});

describe('ORD-4: the same key at the same moment', () => {
  it('makes one order and two identical answers, over many rounds', async () => {
    for (let round = 0; round < 15; round += 1) {
      const variantId = await makeVariant(rig, { stock: 5 });
      const input = placeInput(rig, { variantId, quantity: 2 });
      const [a, b, c] = await Promise.all([rig.orders.placeOrder(input), rig.orders.placeOrder(input), rig.orders.placeOrder(input)]);
      expect(b, `round ${round}`).toEqual(a);
      expect(c).toEqual(a);
      expect(await countOf(rig, 'orders', 'id = $1', [a.orderId])).toBe(1);
      expect(await countOf(rig, 'order_lines', 'variant_id = $1', [variantId])).toBe(1);
      // The stock was taken once, the event written once.
      expect(await stockOf(rig, variantId)).toBe(3);
      expect(await eventTypes(rig, a.orderId)).toEqual(['order.created']);
    }
  });

  it('makes the second request WAIT for the first, then answer with the first order', async () => {
    const variantId = await makeVariant(rig, { stock: 5 });
    const input = placeInput(rig, { variantId });
    rig.hold.delayMs = 400;
    const finished: string[] = [];
    try {
      const first = rig.orders.placeOrder(input).then((r) => (finished.push('first'), r));
      await new Promise((resolve) => setTimeout(resolve, 100));
      const second = rig.orders.placeOrder(input).then((r) => (finished.push('second'), r));
      const [a, b] = await Promise.all([first, second]);
      expect(b).toEqual(a);
      expect(finished).toEqual(['first', 'second']);
    } finally {
      rig.hold.delayMs = 0;
    }
    expect(await stockOf(rig, variantId)).toBe(4);
  });

  it('answers a request that comes later with the stored answer, byte for byte', async () => {
    const variantId = await makeVariant(rig, { stock: 3 });
    const input = placeInput(rig, { variantId });
    const first = await rig.orders.placeOrder(input);
    expect(first.trackingToken).toMatch(/^[A-Za-z0-9_-]{22}$/u);
    const again = await rig.orders.placeOrder(input);
    expect(JSON.stringify(again)).toBe(JSON.stringify(first));
    expect(await stockOf(rig, variantId)).toBe(2);
  });

  it('refuses the same key with a different body, and changes nothing', async () => {
    const variantId = await makeVariant(rig, { stock: 9 });
    const input = placeInput(rig, { variantId, quantity: 1 });
    await rig.orders.placeOrder(input);
    const other = { ...input, request: { ...input.request, lines: [{ variantId, quantity: 2 }] } };
    await expect(rig.orders.placeOrder(other)).rejects.toMatchObject({ kind: 'unprocessable', code: 'orders.idempotency_mismatch' });
    // A different phone is a different body too.
    await expect(rig.orders.placeOrder({ ...input, customer: { ...input.customer, name: 'خالد' } })).rejects.toMatchObject({ code: 'orders.idempotency_mismatch' });
    expect(await stockOf(rig, variantId)).toBe(8);
  });

  it('treats the same body written in another form as the same body (the phone is normalised first)', async () => {
    const variantId = await makeVariant(rig, { stock: 9 });
    const input = placeInput(rig, { variantId, phone: '0551234501' });
    const first = await rig.orders.placeOrder(input);
    const again = await rig.orders.placeOrder({ ...input, customer: { ...input.customer, phone: '+966 55 123 4501' } });
    expect(again).toEqual(first);
  });

  it('keeps a failed attempt out of the books: the retry with the same key can succeed', async () => {
    const variantId = await makeVariant(rig, { stock: 1 });
    const input = placeInput(rig, { variantId, quantity: 2 });
    await expect(rig.orders.placeOrder(input)).rejects.toMatchObject({ code: 'orders.out_of_stock' });
    expect(await countOf(rig, 'order_idempotency', 'idem_key = $1', [input.idempotencyKey])).toBe(0);
    const smaller = { ...input, request: { ...input.request, lines: [{ variantId, quantity: 1 }] } };
    const placed = await rig.orders.placeOrder(smaller);
    expect(placed.status).toBe('pending_confirmation');
  });

  it('forgets a key after 24 hours', async () => {
    const variantId = await makeVariant(rig, { stock: 9 });
    const input = placeInput(rig, { variantId });
    const first = await rig.orders.placeOrder(input);
    rig.advance(23 * HOUR_MS);
    expect((await rig.orders.placeOrder(input)).orderId).toBe(first.orderId);
    rig.advance(2 * HOUR_MS);
    // The row has expired: the same key makes a new order, even with a different body.
    const later = await rig.orders.placeOrder({ ...input, request: { ...input.request, lines: [{ variantId, quantity: 2 }] } });
    expect(later.orderId).not.toBe(first.orderId);
    rig.advance(DAY);
  });

  it('is refused when it has no key or no checkout session', async () => {
    const variantId = await makeVariant(rig, { stock: 1 });
    const input = placeInput(rig, { variantId });
    for (const bad of [{ ...input, idempotencyKey: '' }, { ...input, checkoutSession: '' }, { ...input, idempotencyKey: 'k'.repeat(256) }]) {
      await expect(rig.orders.placeOrder(bad)).rejects.toBeInstanceOf(AppError);
      await expect(rig.orders.placeOrder(bad)).rejects.toMatchObject({ code: 'orders.key_invalid' });
    }
    expect(await stockOf(rig, variantId)).toBe(1);
  });

  it('stores one row per key, with the request hash and the answer', async () => {
    const variantId = await makeVariant(rig, { stock: 2 });
    const session = randomUUID();
    const placed = await place(rig, { variantId, session, key: 'row-check' });
    const r = await rig.admin.query<{ request_hash: string; order_id: string; response: { orderId: string }; expires_at: Date; created_at: Date }>(
      'SELECT request_hash, order_id, response, expires_at, created_at FROM order_idempotency WHERE checkout_session = $1 AND idem_key = $2',
      [session, 'row-check'],
    );
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]?.request_hash).toMatch(/^[0-9a-f]{64}$/u);
    expect(r.rows[0]?.order_id).toBe(placed.orderId);
    expect(r.rows[0]?.response.orderId).toBe(placed.orderId);
    expect((r.rows[0]?.expires_at.getTime() ?? 0) - (r.rows[0]?.created_at.getTime() ?? 0)).toBe(24 * HOUR_MS);
  });
});
