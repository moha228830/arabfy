// ORD-17: one hundred orders at the same moment in one store get unique, consecutive numbers with
// no gap. The number is a counter row per store, locked last in the transaction, so an order that
// fails gives its number back; the database refuses a number that is not the counter's.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { closeRig, createOrdersRig, makeShop, makeVariant, place, stockOf, type OrdersRig } from './kit.ts';

let rig: OrdersRig;

beforeAll(async () => {
  rig = await createOrdersRig();
});
afterAll(async () => {
  await closeRig(rig);
});

function consecutive(numbers: readonly number[]): boolean {
  const sorted = numbers.toSorted((a, b) => a - b);
  return sorted.every((n, i) => i === 0 || n === (sorted[i - 1] ?? 0) + 1);
}

describe('ORD-17: the order number', () => {
  it('gives one hundred simultaneous orders unique, consecutive numbers with no gap', async () => {
    const variantId = await makeVariant(rig);
    const placed = await Promise.all(Array.from({ length: 100 }, () => place(rig, { variantId })));
    const numbers = placed.map((p) => p.number);
    expect(new Set(numbers).size).toBe(100);
    expect(Math.min(...numbers)).toBe(1001);
    expect(Math.max(...numbers)).toBe(1100);
    expect(consecutive(numbers)).toBe(true);
    const stored = await rig.admin.query<{ number: string }>('SELECT number FROM orders WHERE store_id = $1 ORDER BY number', [rig.shop.storeId]);
    expect(stored.rows.map((r) => Number(r.number))).toEqual(Array.from({ length: 100 }, (_, i) => 1001 + i));
  });

  it('leaves no gap when some of the orders fail half way', async () => {
    const variantId = await makeVariant(rig, { stock: 30 });
    const scarce = await makeVariant(rig, { stock: 0 });
    const results = await Promise.allSettled(
      Array.from({ length: 60 }, (_, i) => (i % 3 === 0 ? place(rig, { variantId: scarce }) : place(rig, { variantId }))),
    );
    const fine = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value.number] : []));
    expect(fine).toHaveLength(40 - 10);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(20 + 10);
    expect(consecutive(fine)).toBe(true);
    expect(Math.min(...fine)).toBe(1101);
    expect(await stockOf(rig, variantId)).toBe(0);
  });

  it('counts each store on its own', async () => {
    const other = await makeShop(rig.catalog);
    const variantId = await makeVariant(rig, { shop: other });
    const [first, second] = [await place(rig, { variantId, storeId: other.storeId }), await place(rig, { variantId, storeId: other.storeId })];
    expect([first.number, second.number]).toEqual([1001, 1002]);
  });

  it('is refused by the database when an order takes a number that is not the counter\'s', async () => {
    const variantId = await makeVariant(rig, { stock: 1 });
    const placed = await place(rig, { variantId });
    const row = await rig.admin.query<{ id: string }>("SELECT id FROM orders WHERE id = $1", [placed.orderId]);
    expect(row.rows).toHaveLength(1);
    const forged = rig.catalog.stores.td.db.withStore(rig.shop.storeId, async (tx) => {
      await sql`SELECT set_config('app.order_actor_kind', 'shopper', true), set_config('app.order_actor_id', 'x', true)`.execute(tx);
      await sql`
        INSERT INTO orders (store_id, id, number, channel, status, fulfilment_status, payment_status, payment_method, currency, subtotal_minor, discount_minor, delivery_minor,
                            cod_fee_minor, total_minor, phone, contact_name, language, placed_ip, tracking_token, confirm_deadline, created_at, updated_at)
        SELECT store_id, gen_random_uuid(), 5000, channel, 'pending_confirmation', 'unfulfilled', 'pending', payment_method, currency, subtotal_minor, discount_minor, delivery_minor,
               cod_fee_minor, total_minor, phone, contact_name, language, placed_ip, 'forged-token', confirm_deadline, created_at, updated_at FROM orders WHERE id = ${placed.orderId}`.execute(tx);
    });
    await expect(forged).rejects.toMatchObject({ message: expect.stringContaining('orders.number_invalid') });
  });

  it('cannot be used twice, by the same store, even by hand', async () => {
    // A copy of an order, written by hand: the order is chosen by its number, never by the table's own order, which a new
    // index may change.
    const copy = (pick: 'ASC' | 'DESC') =>
      rig.admin.query(
        `INSERT INTO orders (store_id, id, number, channel, status, fulfilment_status, payment_status, payment_method, currency, subtotal_minor, discount_minor, delivery_minor,
                             cod_fee_minor, total_minor, phone, contact_name, language, placed_ip, tracking_token, confirm_deadline, created_at, updated_at)
         SELECT store_id, gen_random_uuid(), number, channel, 'pending_confirmation', 'unfulfilled', 'pending', payment_method, currency, subtotal_minor, discount_minor, delivery_minor,
                cod_fee_minor, total_minor, phone, contact_name, language, placed_ip, 'other-token-' || number, confirm_deadline, created_at, updated_at
           FROM orders WHERE store_id = $1 ORDER BY number ${pick} LIMIT 1`,
        [rig.shop.storeId],
      );
    // An older number is not the counter's.
    await expect(copy('ASC')).rejects.toMatchObject({ message: expect.stringContaining('orders.number_invalid') });
    // The newest number is the counter's, and the store already has it.
    await expect(copy('DESC')).rejects.toMatchObject({ constraint: 'orders_number_key' });
  });
});
