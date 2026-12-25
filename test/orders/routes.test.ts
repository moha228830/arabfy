// The merchant's order routes under /v1, asked over HTTP with the real use cases on Postgres
// (the generated suites ask the same routes with doubles): the shape of each answer, 409 for a
// refused move with its message in both languages, 400 for a bad body, 404 for a foreign id, and
// the scope each route demands.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { KERNEL_MESSAGES, createMessageCatalog } from '../../src/kernel/http/messages.ts';
import { mergeMessages } from '../../src/kernel/http/merge-messages.ts';
import { ORDERS_MESSAGES } from '../../src/modules/orders/http/messages.ts';
import { ordersRoutes } from '../../src/modules/orders/http/orders-routes.ts';
import { ACCOUNT_A, ACCOUNT_B, actorOf, createFixture, type Fixture } from '../support/http-fixture.ts';
import { OWNER_ALL, closeRig, createOrdersRig, freshPhone, makeVariant, otherShop, place, rowOf, type OrdersRig } from './kit.ts';

let rig: OrdersRig;
let fx: Fixture;
let ownerToken: string;
let variantId: string;

beforeAll(async () => {
  rig = await createOrdersRig();
  fx = await createFixture({
    bare: true,
    server: { messages: createMessageCatalog(mergeMessages(KERNEL_MESSAGES, ORDERS_MESSAGES)) },
    extra: [ordersRoutes({ orders: rig.orders })],
  });
  ownerToken = fx.join(ACCOUNT_A, { ...rig.owner, id: ACCOUNT_A.id });
  variantId = await makeVariant(rig, { stock: 200 });
});
afterAll(async () => {
  await fx.server.close();
  await closeRig(rig);
});

// A list comes back as a JSON array: it is read as { items }.
const BODY = z.union([z.record(z.string(), z.unknown()), z.array(z.unknown()).transform((items) => ({ items }))]);

const base = (): string => `/v1/stores/${rig.shop.storeId}/sales`;

async function call(token: string | undefined, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: object, language?: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const headers: Record<string, string> = {};
  if (token !== undefined) headers.authorization = `Bearer ${token}`;
  if (language !== undefined) headers['accept-language'] = language;
  const response = await fx.server.app.inject({ method, url, headers, ...(body === undefined ? {} : { payload: body }) });
  const text = response.body;
  return { status: response.statusCode, body: text === '' ? {} : BODY.parse(JSON.parse(text)) };
}

describe('the order routes', () => {
  it('list, read and move an order through its actions, with the shape of the use case', async () => {
    const placed = await place(rig, { variantId });
    const listed = await call(ownerToken, 'GET', `${base()}/orders?number=${placed.number}`);
    expect(listed.status).toBe(200);
    expect(listed.body).toMatchObject({ items: [{ id: placed.orderId }], limit: 50 });
    expect(listed.body).not.toHaveProperty('next');
    const one = await call(ownerToken, 'GET', `${base()}/orders/${placed.orderId}`);
    expect(one.body).toMatchObject({ id: placed.orderId, status: 'pending_confirmation', allowedActions: ['confirm', 'reject'] });
    for (const [path, body, status] of [
      ['confirm', {}, 'confirmed'],
      ['prepare', {}, 'confirmed'],
      ['ship', { courierName: 'Aramex', trackingNumber: 'A1' }, 'confirmed'],
      ['deliver', {}, 'confirmed'],
      ['collect', {}, 'completed'],
    ] as const) {
      const done = await call(ownerToken, 'POST', `${base()}/orders/${placed.orderId}/${path}`, body);
      expect(done.status, path).toBe(200);
      expect(done.body.status, path).toBe(status);
    }
    const history = await call(ownerToken, 'GET', `${base()}/orders/${placed.orderId}/history`);
    expect(z.array(z.unknown()).parse(history.body.items).length).toBeGreaterThan(4);
    expect((await call(ownerToken, 'GET', `${base()}/orders/${placed.orderId}/sheet`)).body).toMatchObject({ notAnInvoice: { en: 'Not a tax invoice' } });
    expect((await call(ownerToken, 'GET', `${base()}/orders/${placed.orderId}/whatsapp?kind=update`)).body).toMatchObject({ url: expect.stringContaining('https://wa.me/') });
    expect((await call(ownerToken, 'GET', `${base()}/orders/to-collect`)).status).toBe(200);
  });

  it('answers 409 with the message in the asked language, and changes nothing', async () => {
    const placed = await place(rig, { variantId });
    const before = await rowOf(rig, placed.orderId);
    const ar = await call(ownerToken, 'POST', `${base()}/orders/${placed.orderId}/deliver`, {});
    expect(ar.status).toBe(409);
    expect(ar.body).toMatchObject({ code: 'orders.transition_refused' });
    expect(typeof ar.body.message === 'string' && /[؀-ۿ]/.test(ar.body.message)).toBe(true);
    const en = await call(ownerToken, 'POST', `${base()}/orders/${placed.orderId}/deliver`, {}, 'en');
    expect(typeof en.body.message === 'string' && /[؀-ۿ]/.test(en.body.message)).toBe(false);
    expect(await rowOf(rig, placed.orderId)).toEqual(before);
  });

  it('answers 400 for a body with a field it does not know, and for the missing reason or tick', async () => {
    const placed = await place(rig, { variantId });
    expect((await call(ownerToken, 'POST', `${base()}/orders/${placed.orderId}/confirm`, { status: 'completed' })).status).toBe(400);
    expect((await call(ownerToken, 'POST', `${base()}/orders/${placed.orderId}/uncollect`, {})).status).toBe(400);
    expect((await call(ownerToken, 'GET', `${base()}/orders?limit=abc`)).status).toBe(400);
    expect((await call(ownerToken, 'GET', `${base()}/orders?limit=1000`)).body).toMatchObject({ code: 'orders.page_invalid' });
    expect((await call(ownerToken, 'GET', `${base()}/orders/${placed.orderId}/whatsapp?kind=other`)).status).toBe(400);
  });

  it('answers 404 for an id that is not an order, and for another store\'s order', async () => {
    expect((await call(ownerToken, 'GET', `${base()}/orders/${randomUUID()}`)).status).toBe(404);
    expect((await call(ownerToken, 'GET', `${base()}/orders/not-an-id`)).status).toBe(404);
    const theirs = await otherShop(rig);
    const foreign = await place(rig, { variantId: await makeVariant(rig, { shop: theirs }), storeId: theirs.storeId });
    expect((await call(ownerToken, 'GET', `${base()}/orders/${foreign.orderId}`)).status).toBe(404);
    expect((await call(ownerToken, 'POST', `${base()}/orders/${foreign.orderId}/confirm`, {})).status).toBe(404);
    // And the other store's path is 404 for a member of no such store.
    expect((await call(ownerToken, 'GET', `/v1/stores/${theirs.storeId}/sales/orders`)).status).toBe(404);
  });

  it('keeps the blocklist: add (201), list, refuse an order, remove (204), accept again', async () => {
    const phone = freshPhone();
    const added = await call(ownerToken, 'POST', `${base()}/blocklist`, { phone, reason: 'fake' });
    expect(added.status).toBe(201);
    expect((await call(ownerToken, 'GET', `${base()}/blocklist`)).body.items).toEqual(expect.arrayContaining([expect.objectContaining({ id: added.body.id })]));
    await expect(place(rig, { variantId, phone })).rejects.toMatchObject({ code: 'orders.phone_blocked' });
    expect((await call(ownerToken, 'DELETE', `${base()}/blocklist/${String(added.body.id)}`)).status).toBe(204);
    expect((await call(ownerToken, 'DELETE', `${base()}/blocklist/${String(added.body.id)}`)).status).toBe(404);
    await expect(place(rig, { variantId, phone })).resolves.toBeDefined();
    expect((await call(ownerToken, 'POST', `${base()}/blocklist`, { phone: 'abc' })).body).toMatchObject({ code: 'orders.phone_invalid' });
  });

  it('reads and writes the settings with their limits', async () => {
    expect((await call(ownerToken, 'GET', `${base()}/settings`)).body).toMatchObject({ confirmTimeoutHours: 24 });
    expect((await call(ownerToken, 'PUT', `${base()}/settings`, { confirmTimeoutHours: 48 })).body).toMatchObject({ confirmTimeoutHours: 48 });
    expect((await call(ownerToken, 'PUT', `${base()}/settings`, { confirmTimeoutHours: 5 })).body).toMatchObject({ code: 'orders.timeout_invalid' });
    expect((await call(ownerToken, 'PUT', `${base()}/settings`, { surprise: 1 })).status).toBe(400);
    await call(ownerToken, 'PUT', `${base()}/settings`, { confirmTimeoutHours: 24 });
  });

  it('demands the scope of each route, and a session', async () => {
    const reader = fx.join(ACCOUNT_B, actorOf('staff', ACCOUNT_B.id, rig.shop.storeId, ['read_orders']));
    const placed = await place(rig, { variantId });
    expect((await call(reader, 'GET', `${base()}/orders/${placed.orderId}`)).status).toBe(200);
    for (const [method, path] of [
      ['POST', `orders/${placed.orderId}/confirm`],
      ['GET', 'blocklist'],
      ['POST', 'blocklist'],
      ['GET', 'settings'],
      ['PUT', 'settings'],
    ] as const) {
      expect((await call(reader, method, `${base()}/${path}`, method === 'GET' ? undefined : {})).status, `${method} ${path}`).toBe(403);
    }
    expect((await call(undefined, 'GET', `${base()}/orders`)).status).toBe(401);
    expect((await rowOf(rig, placed.orderId)).status).toBe('pending_confirmation');
    expect(OWNER_ALL.has('write_orders')).toBe(true);
  });

  it('keeps the correction to the owner', async () => {
    const staff = fx.join(ACCOUNT_B, actorOf('staff', ACCOUNT_B.id, rig.shop.storeId, OWNER_ALL));
    const done = await place(rig, { variantId });
    for (const step of ['confirm', 'ship', 'deliver', 'collect']) await call(ownerToken, 'POST', `${base()}/orders/${done.orderId}/${step}`, {});
    const refused = await call(staff, 'POST', `${base()}/orders/${done.orderId}/uncollect`, { reason: 'x' });
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ code: 'orders.owner_only' });
    expect((await call(ownerToken, 'POST', `${base()}/orders/${done.orderId}/uncollect`, { reason: 'x' })).status).toBe(200);
  });

  it('erases a shopper for the owner alone, audited, and refuses staff whatever scopes they hold (SEC-10)', async () => {
    const phone = freshPhone();
    const placed = await place(rig, { variantId, phone, name: 'منى الخالدي' });
    const staff = fx.join(ACCOUNT_B, actorOf('staff', ACCOUNT_B.id, rig.shop.storeId, OWNER_ALL));
    const refused = await call(staff, 'POST', `${base()}/shoppers/erase`, { phone });
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ code: 'orders.owner_only' });
    expect((await call(undefined, 'POST', `${base()}/shoppers/erase`, { phone })).status).toBe(401);
    expect((await call(ownerToken, 'POST', `${base()}/shoppers/erase`, { phone: 'abc' })).body).toMatchObject({ code: 'orders.phone_invalid' });
    expect((await call(ownerToken, 'POST', `${base()}/shoppers/erase`, { phone, surprise: 1 })).status).toBe(400);
    const named = await rig.admin.query<{ contact_name: string }>('SELECT contact_name FROM orders WHERE id = $1', [placed.orderId]);
    expect(named.rows[0]?.contact_name).toBe('منى الخالدي');

    const done = await call(ownerToken, 'POST', `${base()}/shoppers/erase`, { phone });
    expect(done.status).toBe(200);
    expect(done.body).toEqual({ orders: 1 });
    const erased = await rig.admin.query<{ contact_name: string }>('SELECT contact_name FROM orders WHERE id = $1', [placed.orderId]);
    expect(erased.rows[0]?.contact_name).toBe('—');
    const audit = await rig.admin.query('SELECT 1 FROM audit_log WHERE store_id = $1 AND action = $2', [rig.shop.storeId, 'customer.erased']);
    expect(audit.rows.length).toBeGreaterThan(0);
  });
});
