// CUS-2: a customer's page: the addresses (each once), the orders, and the counts and money read from the orders.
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

async function customerIdOf(orderId: string): Promise<string> {
  const r = await kit.admin.query<{ customer_id: string }>('SELECT customer_id FROM orders WHERE id = $1', [orderId]);
  const id = r.rows[0]?.customer_id;
  if (id === undefined) throw new Error('no customer');
  return id;
}

describe('CUS-2: the customer page', () => {
  it('lists each address once however it is written, and the orders newest first', async () => {
    const phone = '0511000001';
    const a = await kit.place(shop, { phone, city: 'الرياض', line1: 'شارع الملك فهد، مبنى 4' });
    kit.http.h.clock.advance(60_000);
    const b = await kit.place(shop, { phone, city: ' الرياض ', line1: 'شارع  الملك فهد، مبنى 4' });
    kit.http.h.clock.advance(60_000);
    const c = await kit.place(shop, { phone, city: 'جدة', line1: 'حي الروضة، شارع 12', line2: 'الدور الثاني' });
    const detail = await kit.customers.getCustomer(shop.merchant.actor, await customerIdOf(a.orderId));
    expect(detail.addresses.map((x) => x.city)).toEqual(['جدة', 'الرياض']);
    expect(detail.orders.map((o) => o.number)).toEqual([c.number, b.number, a.number]);
    expect(detail.orders.every((o) => o.currency === 'SAR')).toBe(true);
  });

  it('counts orders, adds the money of the ones that stand, and tells the last order\'s time', async () => {
    const phone = '0511000002';
    const first = await kit.place(shop, { phone });
    kit.http.h.clock.advance(3_600_000);
    const second = await kit.place(shop, { phone, quantity: 2 });
    kit.http.h.clock.advance(3_600_000);
    const third = await kit.place(shop, { phone });
    await kit.drive(shop, third.orderId, [{ action: 'confirm' }, { action: 'cancel' }]);
    const id = await customerIdOf(first.orderId);
    const summary = (await kit.customers.listCustomers(shop.merchant.actor, { search: '511000002' })).items[0];
    expect(summary?.id).toBe(id);
    expect(summary?.ordersCount).toBe(3);
    // The cancelled order is not money the customer spent: the first and the second stand.
    expect(summary?.spentMinor).toBe((BigInt(first.totalMinor) + BigInt(second.totalMinor)).toString());
    expect(summary?.lastOrderAt?.toISOString()).toBe(kit.http.h.clock.now().toISOString());
  });

  it('is not stored: the figures follow the orders when one changes', async () => {
    const placed = await kit.place(shop, { phone: '0511000003' });
    const id = await customerIdOf(placed.orderId);
    expect((await kit.customers.getCustomer(shop.merchant.actor, id)).spentMinor).toBe(placed.totalMinor);
    await kit.drive(shop, placed.orderId, [{ action: 'confirm' }, { action: 'cancel' }]);
    expect((await kit.customers.getCustomer(shop.merchant.actor, id)).spentMinor).toBe('0');
  });

  it('pages the list by date and id without a repeat', async () => {
    for (let i = 0; i < 5; i += 1) await kit.place(shop, { phone: `052100000${String(i)}` });
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await kit.customers.listCustomers(shop.merchant.actor, { limit: 2, cursor });
      seen.push(...page.items.map((c) => c.id));
      cursor = page.next;
    } while (cursor !== undefined);
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen.length).toBeGreaterThanOrEqual(5);
  });

  it('finds a customer by a part of the phone in any digit script, the name or the e-mail', async () => {
    await kit.place(shop, { phone: '0531234567', name: 'منى الحربي', email: 'mona.harbi@example.com' });
    const by = async (search: string): Promise<number> => (await kit.customers.listCustomers(shop.merchant.actor, { search })).items.length;
    expect(await by('1234567')).toBe(1);
    expect(await by('١٢٣٤٥٦٧')).toBe(1);
    expect(await by('الحربي')).toBe(1);
    expect(await by('MONA.HARBI')).toBe(1);
    expect(await by('no-such-person')).toBe(0);
    // A wildcard a person typed means itself.
    expect(await by('%')).toBe(0);
  });
});
