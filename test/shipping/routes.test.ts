// SHP-14: the shipment, waybill and shipping-setup routes over HTTP with the real use cases on Postgres: the shape of each answer, the
// scope each route asks (read_orders / write_orders for parcels, read_settings / write_settings for setup), a session, and no sight of
// another store. The generated suites ask the same routes with doubles; this asks what they do.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Principal, Scope } from '../../src/kernel/actor.ts';
import { KERNEL_MESSAGES, createMessageCatalog } from '../../src/kernel/http/messages.ts';
import { mergeMessages } from '../../src/kernel/http/merge-messages.ts';
import { CHECKOUT_MESSAGES } from '../../src/modules/checkout/http/messages.ts';
import { shippingRoutes } from '../../src/modules/checkout/http/shipping-routes.ts';
import { ORDERS_MESSAGES } from '../../src/modules/orders/http/messages.ts';
import { shipmentRoutes } from '../../src/modules/orders/http/shipment-routes.ts';
import { ACCOUNT_A, ACCOUNT_B, actorOf, createFixture, type Fixture } from '../support/http-fixture.ts';
import { createShippingRig, type ShippingRig } from './kit.ts';

let t: ShippingRig;
let fx: Fixture;
let owner: string;
let other: string;
let otherStore: string;

beforeAll(async () => {
  t = await createShippingRig();
  fx = await createFixture({
    bare: true,
    server: { messages: createMessageCatalog(mergeMessages(KERNEL_MESSAGES, ORDERS_MESSAGES, CHECKOUT_MESSAGES)) },
    extra: [shipmentRoutes({ orders: t.orders }), shippingRoutes({ checkout: t.rig.service })],
  });
  owner = fx.join(ACCOUNT_A, { ...t.staff, id: ACCOUNT_A.id });
  otherStore = (await t.rig.newShop()).storeId;
  other = fx.join(ACCOUNT_B, actorOf('owner', ACCOUNT_B.id, otherStore, t.staff.scopes));
});
afterAll(async () => {
  await fx.server.close();
  await t.close();
});

const BODY = z.union([z.record(z.string(), z.unknown()), z.array(z.unknown()).transform((items) => ({ items }))]);
async function call(token: string | undefined, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: object): Promise<{ status: number; body: Record<string, unknown> }> {
  const headers: Record<string, string> = token === undefined ? {} : { authorization: `Bearer ${token}` };
  const response = await fx.server.app.inject({ method, url, headers, ...(body === undefined ? {} : { payload: body }) });
  return { status: response.statusCode, body: response.body === '' ? {} : BODY.parse(JSON.parse(response.body)) };
}
const orderBase = (orderId: string, store = t.shop.storeId): string => `/v1/stores/${store}/sales/orders/${orderId}`;
const shipBase = (store = t.shop.storeId): string => `/v1/stores/${store}/shipping`;
const withScopes = (scopes: readonly Scope[]): string => {
  const principal: Principal = { kind: 'account', id: randomUUID() };
  return fx.join(principal, actorOf('staff', principal.id, t.shop.storeId, scopes));
};

async function confirmedOrder(quantity = 2): Promise<{ orderId: string; shipmentId: string; lineId: string }> {
  const v = await t.variant({ stock: 50 });
  const placed = await t.place({ lines: [{ variantId: v.variantId, quantity }] });
  await t.confirm(placed.orderId);
  const detail = await t.orders.getOrder(t.staff, placed.orderId);
  return { orderId: placed.orderId, shipmentId: detail.shipments[0]?.id ?? '', lineId: detail.lines[0]?.id ?? '' };
}

describe('SHP-14: the parcel routes', () => {
  it('splits, moves, joins and answers the whole order with its parcels', async () => {
    const o = await confirmedOrder(2);
    const split = await call(owner, 'POST', `${orderBase(o.orderId)}/shipments/${o.shipmentId}/split`, { parts: [{ orderLineId: o.lineId, quantity: 1 }] });
    expect(split.status).toBe(200);
    const parcels = z.array(z.object({ id: z.string(), status: z.string() })).parse(split.body.shipments);
    expect(parcels).toHaveLength(2);
    const second = parcels.find((p) => p.id !== o.shipmentId)?.id ?? '';
    const prepared = await call(owner, 'POST', `${orderBase(o.orderId)}/shipments/${o.shipmentId}/prepare`, {});
    expect(prepared.status).toBe(200);
    expect(prepared.body).toMatchObject({ fulfilmentStatus: 'preparing' });
    const shipped = await call(owner, 'POST', `${orderBase(o.orderId)}/shipments/${o.shipmentId}/ship`, { courierName: 'Aramex', trackingNumber: 'T-1' });
    expect(shipped.status).toBe(200);
    expect(z.array(z.object({ id: z.string(), status: z.string(), courier: z.unknown() })).parse(shipped.body.shipments).find((p) => p.id === o.shipmentId)?.status).toBe('out_for_delivery');
    const joined = await call(owner, 'POST', `${orderBase(o.orderId)}/shipments/${second}/merge`, { intoId: o.shipmentId });
    expect(joined.status).toBe(409);
    expect(joined.body).toMatchObject({ code: 'orders.shipment_locked' });
  });

  it('answers 409 with the message in both languages for a move the parcel\'s table refuses, and changes nothing', async () => {
    const o = await confirmedOrder();
    const before = await t.sql('SELECT status FROM shipments WHERE id = $1', [o.shipmentId]);
    const refused = await call(owner, 'POST', `${orderBase(o.orderId)}/shipments/${o.shipmentId}/deliver`, {});
    expect(refused.status).toBe(409);
    expect(typeof refused.body.message === 'string' && refused.body.message.length > 0).toBe(true);
    expect(await t.sql('SELECT status FROM shipments WHERE id = $1', [o.shipmentId])).toEqual(before);
  });

  it('answers 400 for a field it does not know, a bad split and a bad waybill body', async () => {
    const o = await confirmedOrder();
    const url = `${orderBase(o.orderId)}/shipments/${o.shipmentId}`;
    expect((await call(owner, 'POST', `${url}/prepare`, { status: 'delivered' })).status).toBe(400);
    expect((await call(owner, 'POST', `${url}/split`, { parts: [] })).status).toBe(400);
    expect((await call(owner, 'POST', `${url}/split`, { parts: [{ orderLineId: o.lineId, quantity: 0 }] })).status).toBe(400);
    expect((await call(owner, 'POST', `${url}/waybill`, {})).status).toBe(400);
    expect((await call(owner, 'POST', `${url}/merge`, {})).status).toBe(400);
  });

  it('says a carrier that is not switched on is unavailable, never a server error', async () => {
    const o = await confirmedOrder();
    const answer = await call(owner, 'POST', `${orderBase(o.orderId)}/shipments/${o.shipmentId}/waybill`, { carrierApp: 'no_such_carrier' });
    expect(answer.status).toBeGreaterThanOrEqual(400);
    expect(answer.status).toBeLessThan(500);
    expect(answer.body).toMatchObject({ code: 'orders.carrier_unavailable' });
  });

  it('is 404 for a parcel or an order that is not there, and for another store\'s', async () => {
    const o = await confirmedOrder();
    expect((await call(owner, 'POST', `${orderBase(o.orderId)}/shipments/${randomUUID()}/prepare`, {})).status).toBe(404);
    expect((await call(owner, 'POST', `${orderBase(randomUUID())}/shipments/${randomUUID()}/prepare`, {})).status).toBe(404);
    expect((await call(owner, 'POST', `${orderBase('not-an-id')}/shipments/x/prepare`, {})).status).toBe(404);
    // The other store's owner, on the other store's path, asks for this store's parcel: not found. On this store's path: not a member.
    expect((await call(other, 'POST', `${orderBase(o.orderId, otherStore)}/shipments/${o.shipmentId}/prepare`, {})).status).toBe(404);
    expect((await call(owner, 'POST', `${orderBase(o.orderId, otherStore)}/shipments/${o.shipmentId}/prepare`, {})).status).toBe(404);
    expect((await t.sql('SELECT status FROM shipments WHERE id = $1', [o.shipmentId]))[0]?.status).toBe('unfulfilled');
  });

  it('asks write_orders to move a parcel, and a session at all', async () => {
    const o = await confirmedOrder();
    const reader = withScopes(['read_orders']);
    const url = `${orderBase(o.orderId)}/shipments/${o.shipmentId}`;
    for (const path of ['prepare', 'ship', 'deliver', 'fail', 'retry', 'back', 'undeliver', 'collect-cash', 'uncollect-cash', 'split', 'merge', 'waybill', 'tracking/refresh']) {
      expect((await call(reader, 'POST', `${url}/${path}`, {})).status, path).toBe(403);
    }
    expect((await call(reader, 'DELETE', `${url}/waybill`)).status).toBe(403);
    expect((await call(undefined, 'POST', `${url}/prepare`, {})).status).toBe(401);
    expect((await t.sql('SELECT status FROM shipments WHERE id = $1', [o.shipmentId]))[0]?.status).toBe('unfulfilled');
  });
});

describe('SHP-14: the shipping setup routes', () => {
  it('writes a method with bands and reads it back, then removes it', async () => {
    const created = await call(owner, 'POST', `${shipBase()}/zones/${t.zoneId}/methods`, {
      nameAr: 'سريع', nameEn: 'Express', kind: 'weight', bands: [{ upTo: '1000', feeMinor: '1000' }, { upTo: null, feeMinor: '3000' }],
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ nameEn: 'Express', kind: 'weight', zoneId: t.zoneId });
    const methodId = String(created.body.id);
    const listed = await call(owner, 'GET', `${shipBase()}/zones/${t.zoneId}/methods`);
    expect(z.array(z.object({ id: z.string() })).parse(listed.body.items).map((m) => m.id)).toContain(methodId);
    const changed = await call(owner, 'PUT', `${shipBase()}/zones/${t.zoneId}/methods/${methodId}`, { nameAr: 'سريع', nameEn: 'Express+', kind: 'fixed', feeMinor: '1500' });
    expect(changed.body).toMatchObject({ nameEn: 'Express+', kind: 'fixed', feeMinor: '1500', bands: [] });
    expect((await call(owner, 'DELETE', `${shipBase()}/zones/${t.zoneId}/methods/${methodId}`)).status).toBe(204);
    expect((await call(owner, 'PUT', `${shipBase()}/zones/${t.zoneId}/methods/${methodId}`, { nameEn: 'x', kind: 'fixed', feeMinor: '1' })).status).toBe(404);
  });

  it('refuses bands that do not rise with the shop\'s own words, and a body with a field it does not know', async () => {
    const bad = await call(owner, 'POST', `${shipBase()}/zones/${t.zoneId}/methods`, { nameEn: 'Bad', kind: 'weight', bands: [{ upTo: '2000', feeMinor: '1' }, { upTo: '1000', feeMinor: '2' }] });
    expect(bad.status).toBe(400);
    expect(bad.body).toMatchObject({ code: 'checkout.bands_not_rising' });
    expect((await call(owner, 'POST', `${shipBase()}/zones/${t.zoneId}/methods`, { nameEn: 'x', kind: 'fixed', feeMinor: '1', surprise: 1 })).status).toBe(400);
    expect((await call(owner, 'POST', `${shipBase()}/zones/${randomUUID()}/methods`, { nameEn: 'x', kind: 'fixed', feeMinor: '1' })).status).toBe(404);
  });

  it('adds, lists and removes the areas of a zone', async () => {
    const added = await call(owner, 'POST', `${shipBase()}/zones/${t.zoneId}/areas`, { country: 'SA', city: 'Riyadh' });
    expect(added.status).toBe(201);
    expect(added.body).toMatchObject({ country: 'SA' });
    const listed = await call(owner, 'GET', `${shipBase()}/zones/${t.zoneId}/areas`);
    expect(z.array(z.object({ id: z.string() })).parse(listed.body.items).map((a) => a.id)).toContain(String(added.body.id));
    expect((await call(owner, 'DELETE', `${shipBase()}/zones/${t.zoneId}/areas/${String(added.body.id)}`)).status).toBe(204);
    expect((await call(owner, 'POST', `${shipBase()}/zones/${t.zoneId}/areas`, { country: 'SAU' })).status).toBe(400);
  });

  it('keeps a pickup location with its hours, and slots on it that can be switched off', async () => {
    const made = await call(owner, 'POST', `${shipBase()}/pickup`, { nameAr: 'الفرع', nameEn: 'Branch', address: 'Olaya', hours: [{ weekday: 1, opens: '09:00', closes: '17:00' }] });
    expect(made.status).toBe(201);
    const id = String(made.body.id);
    expect(made.body).toMatchObject({ hours: [{ weekday: 1, opens: '09:00', closes: '17:00' }] });
    expect((await call(owner, 'PUT', `${shipBase()}/pickup/${id}`, { nameEn: 'Branch 2', hours: [{ weekday: 1, opens: '17:00', closes: '09:00' }] })).body).toMatchObject({ code: 'checkout.hours_invalid' });
    const slots = await call(owner, 'POST', `${shipBase()}/slots`, { kind: 'pickup', locationId: id, date: '2031-03-03', starts: '10:00', ends: '11:00', capacity: 3 });
    expect(slots.status).toBe(201);
    const slotId = z.array(z.object({ id: z.string() })).parse(slots.body.items)[0]?.id ?? '';
    expect((await call(owner, 'PATCH', `${shipBase()}/slots/${slotId}`, { active: false })).status).toBe(204);
    expect((await call(owner, 'GET', `${shipBase()}/slots?from=2031-03-01`)).body.items).toEqual(expect.arrayContaining([expect.objectContaining({ id: slotId, active: false })]));
    expect((await call(owner, 'DELETE', `${shipBase()}/pickup/${id}`)).status).toBe(204);
  });

  it('asks read_settings to look and write_settings to change, and a session', async () => {
    const reader = withScopes(['read_settings']);
    expect((await call(reader, 'GET', `${shipBase()}/zones/${t.zoneId}/methods`)).status).toBe(200);
    expect((await call(reader, 'GET', `${shipBase()}/pickup`)).status).toBe(200);
    for (const [method, path] of [
      ['POST', `zones/${t.zoneId}/methods`], ['POST', `zones/${t.zoneId}/areas`], ['POST', 'pickup'], ['POST', 'slots'], ['PATCH', `slots/${randomUUID()}`], ['DELETE', `pickup/${randomUUID()}`],
    ] as const) {
      expect((await call(reader, method, `${shipBase()}/${path}`, {})).status, `${method} ${path}`).toBe(403);
    }
    const orders = withScopes(['read_orders', 'write_orders']);
    expect((await call(orders, 'GET', `${shipBase()}/pickup`)).status).toBe(403);
    expect((await call(undefined, 'GET', `${shipBase()}/pickup`)).status).toBe(401);
  });

  it('shows no store another store\'s zone, location or slot', async () => {
    const made = await call(owner, 'POST', `${shipBase()}/pickup`, { nameEn: 'Mine' });
    const mine = String(made.body.id);
    expect((await call(other, 'GET', `${shipBase(otherStore)}/pickup`)).body.items).toEqual([]);
    expect((await call(other, 'PUT', `${shipBase(otherStore)}/pickup/${mine}`, { nameEn: 'Stolen' })).status).toBe(404);
    expect((await call(other, 'DELETE', `${shipBase(otherStore)}/pickup/${mine}`)).status).toBe(404);
    expect((await call(other, 'GET', `${shipBase(otherStore)}/zones/${t.zoneId}/methods`)).status).toBe(404);
    expect((await call(owner, 'GET', `${shipBase(otherStore)}/pickup`)).status).toBe(404);
    expect((await call(owner, 'GET', `${shipBase()}/pickup`)).body.items).toEqual(expect.arrayContaining([expect.objectContaining({ id: mine, nameEn: 'Mine' })]));
  });
});
