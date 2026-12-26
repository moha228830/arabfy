// RTN-5: the return routes over HTTP with the real use cases on Postgres: the shape of each answer, the scope each route asks
// (read_orders to look, write_orders to ask, decide and receive), a session, and no sight of another store's order.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Principal, Scope } from '../../src/kernel/actor.ts';
import { KERNEL_MESSAGES, createMessageCatalog } from '../../src/kernel/http/messages.ts';
import { mergeMessages } from '../../src/kernel/http/merge-messages.ts';
import { ORDERS_MESSAGES } from '../../src/modules/orders/http/messages.ts';
import { shipmentRoutes } from '../../src/modules/orders/http/shipment-routes.ts';
import { ACCOUNT_A, ACCOUNT_B, actorOf, createFixture, type Fixture } from '../support/http-fixture.ts';
import { createShippingRig, deliveredOrder, type ShippingRig } from './kit.ts';

let t: ShippingRig;
let fx: Fixture;
let owner: string;
let otherOwner: string;
let otherStore: string;

beforeAll(async () => {
  t = await createShippingRig();
  fx = await createFixture({
    bare: true,
    server: { messages: createMessageCatalog(mergeMessages(KERNEL_MESSAGES, ORDERS_MESSAGES)) },
    extra: [shipmentRoutes({ orders: t.orders })],
  });
  owner = fx.join(ACCOUNT_A, { ...t.staff, id: ACCOUNT_A.id });
  otherStore = (await t.rig.newShop()).storeId;
  otherOwner = fx.join(ACCOUNT_B, actorOf('owner', ACCOUNT_B.id, otherStore, t.staff.scopes));
});
afterAll(async () => {
  await fx.server.close();
  await t.close();
});

const BODY = z.union([z.record(z.string(), z.unknown()), z.array(z.unknown()).transform((items) => ({ items }))]);
async function call(token: string | undefined, method: 'GET' | 'POST', url: string, body?: object, language?: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const headers: Record<string, string> = token === undefined ? {} : { authorization: `Bearer ${token}` };
  if (language !== undefined) headers['accept-language'] = language;
  const response = await fx.server.app.inject({ method, url, headers, ...(body === undefined ? {} : { payload: body }) });
  return { status: response.statusCode, body: response.body === '' ? {} : BODY.parse(JSON.parse(response.body)) };
}
const base = (orderId: string, store = t.shop.storeId): string => `/v1/stores/${store}/sales/orders/${orderId}/returns`;
const withScopes = (scopes: readonly Scope[]): string => {
  const principal: Principal = { kind: 'account', id: randomUUID() };
  return fx.join(principal, actorOf('staff', principal.id, t.shop.storeId, scopes));
};

describe('RTN-5: the return routes', () => {
  it('asks (201), lists, approves and receives, and the money goes back with the lines that came', async () => {
    const o = await deliveredOrder(t, { lines: [{ priceMinor: 2000n, quantity: 2 }] });
    const line = o.lineIds[0] ?? '';
    const asked = await call(owner, 'POST', base(o.orderId), { lines: [{ lineId: line, quantity: 1 }], reason: 'wrong size' });
    expect(asked.status).toBe(201);
    expect(asked.body).toMatchObject({ status: 'requested', reason: 'wrong size', lines: [{ orderLineId: line, quantity: 1 }] });
    const id = String(asked.body.id);
    expect((await call(owner, 'GET', base(o.orderId))).body.items).toEqual([expect.objectContaining({ id, status: 'requested' })]);
    const approved = await call(owner, 'POST', `${base(o.orderId)}/${id}/approve`, { note: 'ok' });
    expect(approved.body).toMatchObject({ status: 'approved', decisionNote: 'ok' });
    const received = await call(owner, 'POST', `${base(o.orderId)}/${id}/receive`, { lines: [{ lineId: line, receivedQuantity: 1, disposition: 'restock' }] });
    expect(received.status).toBe(200);
    expect(received.body).toMatchObject({ status: 'received', refundedMinor: '2000' });
  });

  it('refuses a return with a reason', async () => {
    const o = await deliveredOrder(t, { lines: [{ priceMinor: 1000n, quantity: 1 }] });
    const asked = await call(owner, 'POST', base(o.orderId), { lines: [{ lineId: o.lineIds[0] ?? '', quantity: 1 }] });
    const refused = await call(owner, 'POST', `${base(o.orderId)}/${String(asked.body.id)}/refuse`, { note: 'used' });
    expect(refused.body).toMatchObject({ status: 'refused', decisionNote: 'used' });
  });

  it('answers 409 in the asked language for a step the return\'s table refuses, 400 for a bad body, and changes nothing', async () => {
    const o = await deliveredOrder(t, { lines: [{ priceMinor: 1000n, quantity: 1 }] });
    const line = o.lineIds[0] ?? '';
    const asked = await call(owner, 'POST', base(o.orderId), { lines: [{ lineId: line, quantity: 1 }] });
    const id = String(asked.body.id);
    const early = await call(owner, 'POST', `${base(o.orderId)}/${id}/receive`, { lines: [{ lineId: line, receivedQuantity: 1, disposition: 'restock' }] }, 'en');
    expect(early.status).toBe(409);
    expect(early.body).toMatchObject({ code: 'returns.transition_refused' });
    expect(/[؀-ۿ]/.test(String(early.body.message))).toBe(false);
    expect(/[؀-ۿ]/.test(String((await call(owner, 'POST', `${base(o.orderId)}/${id}/receive`, { lines: [{ lineId: line, receivedQuantity: 1, disposition: 'restock' }] }, 'ar')).body.message))).toBe(true);
    expect((await call(owner, 'GET', base(o.orderId))).body.items).toEqual([expect.objectContaining({ id, status: 'requested' })]);
    expect((await call(owner, 'POST', base(o.orderId), { lines: [] })).status).toBe(400);
    expect((await call(owner, 'POST', base(o.orderId), { lines: [{ lineId: line, quantity: 1 }], surprise: 1 })).status).toBe(400);
    expect((await call(owner, 'POST', `${base(o.orderId)}/${id}/receive`, { lines: [{ lineId: line, receivedQuantity: 1, disposition: 'sell' }] })).status).toBe(400);
    const tooMany = await call(owner, 'POST', base(o.orderId), { lines: [{ lineId: line, quantity: 5 }] });
    expect(tooMany.status).toBe(409);
    expect(tooMany.body).toMatchObject({ code: 'returns.quantity_exceeds' });
  });

  it('is 404 for a return or an order that is not there, and for another store\'s order', async () => {
    const o = await deliveredOrder(t, { lines: [{ priceMinor: 1000n, quantity: 1 }] });
    expect((await call(owner, 'POST', `${base(o.orderId)}/${randomUUID()}/approve`, {})).status).toBe(404);
    expect((await call(owner, 'GET', base(randomUUID()))).status).toBe(404);
    expect((await call(owner, 'GET', base('not-an-id'))).status).toBe(404);
    expect((await call(otherOwner, 'GET', base(o.orderId, otherStore))).status).toBe(404);
    expect((await call(otherOwner, 'POST', base(o.orderId, otherStore), { lines: [{ lineId: o.lineIds[0] ?? '', quantity: 1 }] })).status).toBe(404);
    expect((await call(owner, 'GET', base(o.orderId, otherStore))).status).toBe(404);
    expect((await t.sql('SELECT 1 FROM returns WHERE order_id = $1', [o.orderId])).length).toBe(0);
  });

  it('asks read_orders to look and write_orders to change, and a session at all', async () => {
    const o = await deliveredOrder(t, { lines: [{ priceMinor: 1000n, quantity: 1 }] });
    const reader = withScopes(['read_orders']);
    const writer = withScopes(['write_orders']);
    expect((await call(reader, 'GET', base(o.orderId))).status).toBe(200);
    expect((await call(writer, 'GET', base(o.orderId))).status).toBe(403);
    for (const path of ['', `/${randomUUID()}/approve`, `/${randomUUID()}/refuse`, `/${randomUUID()}/receive`]) {
      expect((await call(reader, 'POST', base(o.orderId) + path, {})).status, path).toBe(403);
    }
    expect((await call(undefined, 'GET', base(o.orderId))).status).toBe(401);
    expect((await call(undefined, 'POST', base(o.orderId), {})).status).toBe(401);
    expect((await t.sql('SELECT 1 FROM returns WHERE order_id = $1', [o.orderId])).length).toBe(0);
  });
});
