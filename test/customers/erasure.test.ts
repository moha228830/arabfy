// CUS-6: erasing a shopper removes what identifies the customer, and keeps what the books need.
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

describe('CUS-6: erasure', () => {
  it('wipes the customer and the addresses, keeps the orders, their numbers and their totals', async () => {
    const phone = '0511400001';
    const a = await kit.place(shop, { phone, name: 'نورة', email: 'noura@example.test', city: 'الرياض', line1: 'شارع الملك فهد، مبنى 4' });
    const b = await kit.place(shop, { phone, name: 'نورة', city: 'جدة', line1: 'حي الروضة، شارع 12' });
    const customerId = (await kit.admin.query<{ customer_id: string }>('SELECT customer_id FROM orders WHERE id = $1', [a.orderId])).rows[0]?.customer_id ?? '';
    await kit.customers.updateCustomer(shop.merchant.actor, customerId, { notes: 'يفضّل الاتصال مساءً', tags: ['VIP'], marketingConsent: 'yes' });
    const orderFacts = async () => (await kit.admin.query('SELECT id, number, total_minor, subtotal_minor, currency FROM orders WHERE id = ANY($1) ORDER BY id', [[a.orderId, b.orderId]])).rows;
    const before = await orderFacts();

    const result = await kit.orders.eraseShopper(shop.merchant.actor, { phone });
    expect(result.orders).toBe(2);

    const c = (await kit.admin.query<Record<string, unknown>>('SELECT * FROM customers WHERE id = $1', [customerId])).rows[0] ?? {};
    expect(c['name']).toBe('—');
    expect(c['phone']).toBe('+00000000');
    expect(c['email']).toBe('');
    expect(c['notes']).toBe('');
    expect(c['tags']).toEqual([]);
    expect(c['marketing_consent']).toBe('unknown');
    expect(c['erased_at']).not.toBeNull();
    expect((await kit.admin.query('SELECT count(*)::int AS n FROM customer_addresses WHERE customer_id = $1', [customerId])).rows[0]?.n).toBe(0);
    // The orders and their money are still there, and still point to the (now anonymous) customer.
    expect(await orderFacts()).toEqual(before);
    expect((await kit.admin.query('SELECT count(*)::int AS n FROM orders WHERE customer_id = $1', [customerId])).rows[0]?.n).toBe(2);
    // The customer cannot be found by the old phone, and a new order with it starts a fresh customer.
    const again = await kit.place(shop, { phone, name: 'نورة الجديدة' });
    const fresh = (await kit.admin.query<{ customer_id: string }>('SELECT customer_id FROM orders WHERE id = $1', [again.orderId])).rows[0]?.customer_id;
    expect(fresh).not.toBe(customerId);
  });

  it('wipes the personal data of every customer when a store is purged', async () => {
    const other = await kit.newShop();
    const placed = await kit.place(other, { phone: '0511400002', name: 'هند', city: 'الدمام', line1: 'شارع الظهران 100' });
    const id = (await kit.admin.query<{ customer_id: string }>('SELECT customer_id FROM orders WHERE id = $1', [placed.orderId])).rows[0]?.customer_id ?? '';
    await kit.admin.query('UPDATE stores SET data_purged_at = now() WHERE id = $1', [other.merchant.storeId]);
    const c = (await kit.admin.query<{ name: string; phone: string; erased_at: Date | null }>('SELECT name, phone, erased_at FROM customers WHERE id = $1', [id])).rows[0] ?? { name: '', phone: '', erased_at: null };
    expect(c.name).toBe('—');
    expect(c.phone).toBe('+00000000');
    expect(c.erased_at).not.toBeNull();
    expect((await kit.admin.query('SELECT count(*)::int AS n FROM customer_addresses WHERE customer_id = $1', [id])).rows[0]?.n).toBe(0);
  });
});
