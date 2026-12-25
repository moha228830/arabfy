// CUS-5: the backfill links orders that were placed before customers existed. It can run again and again.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCustomersKit, type CustomersKit, type Shop } from './kit.ts';

let kit: CustomersKit;
let shop: Shop;
beforeAll(async () => {
  kit = await createCustomersKit();
  shop = await kit.newShop();
});
afterAll(async () => {
  await kit.close();
});

/** Puts the store back the way it was before this milestone: no customer, no link. */
async function unlinkEverything(): Promise<void> {
  const c = await kit.admin.connect();
  try {
    await c.query('BEGIN');
    await c.query("SELECT set_config('app.store_id', $1, true)", [shop.merchant.storeId]);
    await c.query('ALTER TABLE orders DISABLE TRIGGER USER');
    await c.query('UPDATE orders SET customer_id = NULL WHERE store_id = $1', [shop.merchant.storeId]);
    await c.query('ALTER TABLE orders ENABLE TRIGGER USER');
    await c.query('DELETE FROM customer_addresses WHERE store_id = $1', [shop.merchant.storeId]);
    await c.query('DELETE FROM customers WHERE store_id = $1', [shop.merchant.storeId]);
    await c.query('COMMIT');
  } catch (error) {
    await c.query('ROLLBACK');
    throw error;
  } finally {
    c.release();
  }
}

describe('CUS-5: the backfill', () => {
  it('links the orders to customers, rebuilds the addresses, changes nothing else, and does nothing the second time', async () => {
    const a1 = await kit.place(shop, { phone: '0511300001', name: 'ليلى', line1: 'شارع الملك فهد، مبنى 4' });
    const a2 = await kit.place(shop, { phone: '+966 51 130 0001', name: 'ليلى', line1: 'شارع الملك فهد، مبنى 4' });
    const b = await kit.place(shop, { phone: '0511300002', name: 'خالد', city: 'جدة', line1: 'حي الروضة، شارع 12' });
    await kit.drive(shop, b.orderId, [{ action: 'confirm' }]);
    const snapshot = async () => (await kit.admin.query('SELECT id, status, version, updated_at, total_minor FROM orders WHERE store_id = $1 ORDER BY id', [shop.merchant.storeId])).rows;
    const before = await snapshot();

    await unlinkEverything();
    expect((await kit.admin.query('SELECT count(*)::int AS n FROM orders WHERE store_id = $1 AND customer_id IS NULL', [shop.merchant.storeId])).rows[0]?.n).toBe(3);

    const first = await kit.admin.query<{ n: number }>('SELECT customers_backfill() AS n');
    expect(first.rows[0]?.n).toBeGreaterThanOrEqual(3);
    const linked = await kit.admin.query<{ order_id: string; customer_id: string; name: string; phone: string }>(
      'SELECT o.id AS order_id, o.customer_id, c.name, c.phone FROM orders o JOIN customers c ON c.store_id = o.store_id AND c.id = o.customer_id WHERE o.store_id = $1',
      [shop.merchant.storeId],
    );
    expect(linked.rows).toHaveLength(3);
    const byOrder = new Map(linked.rows.map((r) => [r.order_id, r]));
    expect(byOrder.get(a1.orderId)?.customer_id).toBe(byOrder.get(a2.orderId)?.customer_id);
    expect(byOrder.get(a1.orderId)?.customer_id).not.toBe(byOrder.get(b.orderId)?.customer_id);
    expect(byOrder.get(a1.orderId)?.phone).toBe('+966511300001');
    expect(byOrder.get(b.orderId)?.name).toBe('خالد');
    const addresses = await kit.admin.query('SELECT count(*)::int AS n FROM customer_addresses WHERE store_id = $1', [shop.merchant.storeId]);
    expect(addresses.rows[0]?.n).toBe(2);
    expect(await snapshot()).toEqual(before);

    const customersNow = (await kit.admin.query('SELECT id, updated_at FROM customers WHERE store_id = $1 ORDER BY id', [shop.merchant.storeId])).rows;
    const second = await kit.admin.query<{ n: number }>('SELECT customers_backfill() AS n');
    expect(second.rows[0]?.n).toBe(0);
    expect((await kit.admin.query('SELECT id, updated_at FROM customers WHERE store_id = $1 ORDER BY id', [shop.merchant.storeId])).rows).toEqual(customersNow);
    expect(await snapshot()).toEqual(before);
  });

  it('gives the orders of an erased shopper one anonymised customer, not a customer with a real phone', async () => {
    const o = await kit.place(shop, { phone: '0511300003', name: 'سلمى' });
    await kit.orders.eraseShopper(shop.merchant.actor, { phone: '0511300003' });
    await unlinkEverything();
    await kit.admin.query('SELECT customers_backfill()');
    const r = await kit.admin.query<{ phone: string; name: string; erased_at: Date | null }>(
      'SELECT c.phone, c.name, c.erased_at FROM orders o JOIN customers c ON c.store_id = o.store_id AND c.id = o.customer_id WHERE o.id = $1',
      [o.orderId],
    );
    expect(r.rows[0]?.phone).toBe('+00000000');
    expect(r.rows[0]?.name).toBe('—');
    expect(r.rows[0]?.erased_at).not.toBeNull();
  });
});
