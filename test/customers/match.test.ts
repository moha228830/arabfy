// CUS-1: one customer per phone number per store, however the number is written, made by the database
// when an order is inserted, and never twice for a number.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { count, createCustomersKit, type CustomersKit, type Shop } from './kit.ts';

let kit: CustomersKit;
let shop: Shop;

beforeAll(async () => {
  kit = await createCustomersKit();
  shop = await kit.newShop();
});
afterAll(async () => {
  await kit.close();
});

async function customerOf(orderId: string): Promise<string | null> {
  const r = await kit.admin.query<{ customer_id: string | null }>('SELECT customer_id FROM orders WHERE id = $1', [orderId]);
  return r.rows[0]?.customer_id ?? null;
}

describe('CUS-1: one customer per phone per store', () => {
  it('makes one customer of the same number written four ways', async () => {
    const orders = [];
    for (const phone of ['0501112233', '+966501112233', '٠٥٠١١١٢٢٣٣', '966 50 111 2233']) {
      const placed = await kit.place(shop, { phone });
      // Confirmed, so the number never has more orders waiting than the shop allows (3).
      await kit.drive(shop, placed.orderId, [{ action: 'confirm' }]);
      orders.push(placed);
    }
    const ids = await Promise.all(orders.map((o) => customerOf(o.orderId)));
    expect(new Set(ids).size).toBe(1);
    expect(ids[0]).not.toBeNull();
    expect(await count(kit, 'customers', 'store_id = $1 AND phone = $2', [shop.merchant.storeId, '+966501112233'])).toBe(1);
  });

  it('makes another customer of the same number in another store', async () => {
    const other = await kit.newShop();
    const mine = await kit.place(shop, { phone: '0502223344' });
    const theirs = await kit.place(other, { phone: '0502223344' });
    const [a, b] = [await customerOf(mine.orderId), await customerOf(theirs.orderId)];
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    expect(a).not.toBe(b);
    expect(await count(kit, 'customers', 'phone = $1', ['+966502223344'])).toBe(2);
  });

  it('makes one customer of orders that arrive together', async () => {
    const phone = '0503334455';
    const placed = await Promise.all([1, 2, 3].map(() => kit.place(shop, { phone })));
    const ids = await Promise.all(placed.map((o) => customerOf(o.orderId)));
    expect(new Set(ids).size).toBe(1);
    expect(await count(kit, 'customers', 'store_id = $1 AND phone = $2', [shop.merchant.storeId, '+966503334455'])).toBe(1);
  });

  it('refuses a second live customer of one number in the database itself', async () => {
    await kit.place(shop, { phone: '0504445566' });
    await expect(
      kit.admin.query("INSERT INTO customers (store_id, phone) VALUES ($1, '+966504445566')", [shop.merchant.storeId]),
    ).rejects.toMatchObject({ constraint: 'customers_phone_key' });
  });

  it('keeps the freshest name, and a blank e-mail never wipes the one it has', async () => {
    const first = await kit.place(shop, { phone: '0505556677', name: 'أحمد', email: 'ahmad@example.com' });
    const second = await kit.place(shop, { phone: '0505556677', name: 'أحمد علي' });
    const r = await kit.admin.query<{ name: string; email: string }>('SELECT name, email FROM customers WHERE id = $1', [await customerOf(first.orderId)]);
    expect(r.rows[0]).toEqual({ name: 'أحمد علي', email: 'ahmad@example.com' });
    expect(await customerOf(second.orderId)).toBe(await customerOf(first.orderId));
  });

  it('gives every order a customer, because the link is made by the order\'s own insert', async () => {
    const placed = await kit.place(shop, { phone: '0506667788' });
    const r = await kit.admin.query<{ customer_id: string | null }>('SELECT customer_id FROM orders WHERE id = $1', [placed.orderId]);
    expect(r.rows[0]?.customer_id).not.toBeNull();
  });

  it('does not let a link change once it is made', async () => {
    const a = await kit.place(shop, { phone: '0507778899' });
    const b = await kit.place(shop, { phone: '0508889900' });
    const other = await customerOf(b.orderId);
    await expect(kit.admin.query('UPDATE orders SET customer_id = $2 WHERE id = $1', [a.orderId, other])).rejects.toMatchObject({ code: '23514' });
  });
});
