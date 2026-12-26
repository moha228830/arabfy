// CUS-7: the customers routes over HTTP: who may call them, that another store's data is a 404, and what they answer.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { bodyAs, createCustomersKit, sales, token, type CustomersKit, type Shop } from './kit.ts';

let kit: CustomersKit;
let shop: Shop;
let other: Shop;
let customerId = '';
let orderId = '';

beforeAll(async () => {
  kit = await createCustomersKit();
  shop = await kit.newShop();
  other = await kit.newShop();
  const placed = await kit.place(shop, { phone: '0511500001', name: 'ريم' });
  orderId = placed.orderId;
  customerId = (await kit.admin.query<{ customer_id: string }>('SELECT customer_id FROM orders WHERE id = $1', [orderId])).rows[0]?.customer_id ?? '';
});
afterAll(async () => {
  await kit.close();
});

describe('CUS-7: the routes', () => {
  it('lists, reads, edits, and shows the customer on the order with its risk', async () => {
    const list = await kit.panel(token(shop), 'GET', `${sales(shop)}/customers?search=0511500001`);
    expect(list.status).toBe(200);
    expect(bodyAs(z.object({ items: z.array(z.object({ id: z.string() })) }), list.body).items.map((c: { id: string }) => c.id)).toEqual([customerId]);
    const one = await kit.panel(token(shop), 'GET', `${sales(shop)}/customers/${customerId}`);
    expect(one.status).toBe(200);
    expect(one.body).toMatchObject({ id: customerId, phone: '+966511500001', name: 'ريم', ordersCount: 1 });
    const patched = await kit.panel(token(shop), 'PATCH', `${sales(shop)}/customers/${customerId}`, { notes: 'عميلة مميزة', tags: ['vip'], marketingConsent: 'yes', consentSource: 'merchant' });
    expect(patched.status).toBe(200);
    expect(patched.body).toMatchObject({ notes: 'عميلة مميزة', tags: ['vip'], marketingConsent: 'yes', consentSource: 'merchant' });
    const card = await kit.panel(token(shop), 'GET', `${sales(shop)}/orders/${orderId}/customer`);
    expect(card.status).toBe(200);
    expect(card.body).toMatchObject({ customer: { id: customerId }, risk: { level: 'neutral' } });
  });

  it('answers bad input with a 4xx in the merchant\'s words, never a 500', async () => {
    expect((await kit.panel(token(shop), 'PATCH', `${sales(shop)}/customers/${customerId}`, { marketingConsent: 'maybe' })).status).toBe(400);
    expect((await kit.panel(token(shop), 'PATCH', `${sales(shop)}/customers/${customerId}`, { colour: 'red' })).status).toBe(400);
    expect((await kit.panel(token(shop), 'GET', `${sales(shop)}/customers/not-an-id`)).status).toBe(404);
    expect((await kit.panel(token(shop), 'POST', `${sales(shop)}/segments`, { name: 'x', rules: { ordersMin: -3 } })).status).toBe(400);
  });

  it('shows nothing of another store: a customer, an order, a segment are all 404', async () => {
    const seg = await kit.panel(token(other), 'POST', `${sales(other)}/segments`, { name: 'theirs', rules: {} });
    const segmentId = bodyAs(z.object({ id: z.string() }), seg.body).id;
    expect((await kit.panel(token(other), 'GET', `${sales(other)}/customers/${customerId}`)).status).toBe(404);
    expect((await kit.panel(token(other), 'PATCH', `${sales(other)}/customers/${customerId}`, { notes: 'x' })).status).toBe(404);
    expect((await kit.panel(token(other), 'GET', `${sales(other)}/orders/${orderId}/customer`)).status).toBe(404);
    expect((await kit.panel(token(shop), 'PUT', `${sales(shop)}/segments/${segmentId}`, { name: 'grab', rules: {} })).status).toBe(404);
    expect((await kit.panel(token(shop), 'DELETE', `${sales(shop)}/segments/${segmentId}`)).status).toBe(404);
    // The other owner's token on this store's path: not a member.
    expect((await kit.panel(token(other), 'GET', `${sales(shop)}/customers`)).status).toBe(404);
    expect((await kit.panel(token(other), 'GET', `${sales(other)}/customers`)).body).toMatchObject({ items: [] });
  });

  it('needs a session, and a staff member needs the orders group to write', async () => {
    expect((await kit.panel(undefined, 'GET', `${sales(shop)}/customers`)).status).toBe(401);
    const staffer = await kit.http.newMerchant();
    await kit.admin.query(`INSERT INTO store_members (store_id, account_id, role, staff_groups, created_at) VALUES ($1, $2, 'staff', ARRAY['catalog'], now())`, [shop.merchant.storeId, staffer.owner.accountId]);
    expect((await kit.panel(staffer.owner.sessionToken, 'GET', `${sales(shop)}/customers`)).status).toBe(403);
    await kit.admin.query(`UPDATE store_members SET staff_groups = ARRAY['orders'] WHERE store_id = $1 AND account_id = $2`, [shop.merchant.storeId, staffer.owner.accountId]);
    expect((await kit.panel(staffer.owner.sessionToken, 'GET', `${sales(shop)}/customers`)).status).toBe(200);
    expect((await kit.panel(staffer.owner.sessionToken, 'PATCH', `${sales(shop)}/customers/${customerId}`, { notes: 'ok' })).status).toBe(200);
    expect((await kit.panel(staffer.owner.sessionToken, 'POST', `${sales(shop)}/segments`, { name: 'staff', rules: {} })).status).toBe(201);
  });
});
