// CAR-13: the carrier routes over HTTP with the real use cases on Postgres: the carriers' cash owed and the payments the merchant
// records (read_orders to look, write_orders to record), the label of a waybill as a file, a session for each, and no sight of another
// store's parcels or payments.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { Principal, Scope } from '../../src/kernel/actor.ts';
import { KERNEL_MESSAGES, createMessageCatalog } from '../../src/kernel/http/messages.ts';
import { mergeMessages } from '../../src/kernel/http/merge-messages.ts';
import { ORDERS_MESSAGES } from '../../src/modules/orders/http/messages.ts';
import { shipmentRoutes } from '../../src/modules/orders/http/shipment-routes.ts';
import { ACCOUNT_A, ACCOUNT_B, actorOf, createFixture, type Fixture } from '../support/http-fixture.ts';
import { createCarrierRig, type CarrierRig } from './stubs/carrier-rig.ts';

const BODY = z.union([z.record(z.string(), z.unknown()), z.array(z.unknown()).transform((items) => ({ items }))]);

interface Harness {
  readonly t: CarrierRig;
  readonly fx: Fixture;
  readonly owner: string;
  readonly other: string;
  readonly otherStore: string;
  call(token: string | undefined, method: 'GET' | 'POST', url: string, body?: object): Promise<{ status: number; body: Record<string, unknown>; type: string; raw: Buffer }>;
  withScopes(scopes: readonly Scope[]): string;
}

async function harness(currency?: 'EGP'): Promise<Harness> {
  const t = await createCarrierRig(currency);
  const fx = await createFixture({ bare: true, server: { messages: createMessageCatalog(mergeMessages(KERNEL_MESSAGES, ORDERS_MESSAGES)) }, extra: [shipmentRoutes({ orders: t.carrierOrders })] });
  const owner = fx.join(ACCOUNT_A, { ...t.staff, id: ACCOUNT_A.id });
  const otherStore = (await t.rig.newShop()).storeId;
  const other = fx.join(ACCOUNT_B, actorOf('owner', ACCOUNT_B.id, otherStore, t.staff.scopes));
  return {
    t,
    fx,
    owner,
    other,
    otherStore,
    async call(token, method, url, body) {
      const headers: Record<string, string> = token === undefined ? {} : { authorization: `Bearer ${token}` };
      const response = await fx.server.app.inject({ method, url, headers, ...(body === undefined ? {} : { payload: body }) });
      const type = String(response.headers['content-type'] ?? '');
      const json = type.includes('json') && response.body !== '' ? BODY.parse(JSON.parse(response.body)) : {};
      return { status: response.statusCode, body: json, type, raw: response.rawPayload };
    },
    withScopes(scopes) {
      const principal: Principal = { kind: 'account', id: randomUUID() };
      return fx.join(principal, actorOf('staff', principal.id, t.shop.storeId, scopes));
    },
  };
}
const close = async (h: Harness): Promise<void> => {
  await h.fx.server.close();
  await h.t.close();
};

describe('CAR-13: the settlement routes', () => {
  let h: Harness;
  let url: string;
  beforeAll(async () => {
    h = await harness();
    await h.t.enableOto();
    url = `/v1/stores/${h.t.shop.storeId}/sales/carrier-settlements`;
  });
  afterAll(async () => {
    await close(h);
  });

  async function collectedParcel(): Promise<{ shipmentId: string; cash: string }> {
    const v = await h.t.variant({ priceMinor: 5000n });
    const placed = await h.t.place({ lines: [{ variantId: v.variantId, quantity: 1 }], method: 'cod' });
    await h.t.confirm(placed.orderId);
    const shipmentId = (await h.t.carrierOrders.getOrder(h.t.staff, placed.orderId)).shipments[0]?.id ?? '';
    const waybill = (await h.t.carrierOrders.createWaybill(h.t.staff, placed.orderId, shipmentId, 'oto')).shipments[0]?.waybill ?? '';
    h.t.oto.say(waybill, 'delivered');
    await h.t.carrierOrders.refreshTracking(h.t.staff, placed.orderId, shipmentId);
    await h.t.carrierOrders.perform(h.t.staff, placed.orderId, { action: 'collect' });
    return { shipmentId, cash: (await h.t.carrierOrders.getOrder(h.t.staff, placed.orderId)).shipments[0]?.dueMinor ?? '0' };
  }

  it('lists what each carrier owes and records a payment, answering 201 with it', async () => {
    const p = await collectedParcel();
    const before = await h.call(h.owner, 'GET', url);
    expect(before.status).toBe(200);
    const carriers = z.array(z.object({ carrierApp: z.string(), owedMinor: z.string(), parcels: z.array(z.object({ shipmentId: z.string() })) })).parse(before.body.carriers);
    expect(carriers.find((c) => c.carrierApp === 'oto')?.parcels.map((x) => x.shipmentId)).toContain(p.shipmentId);
    const made = await h.call(h.owner, 'POST', url, { carrierApp: 'oto', amountMinor: p.cash, settledOn: '2026-01-15', reference: 'PAY-9', shipmentIds: [p.shipmentId] });
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({ carrierApp: 'oto', amountMinor: p.cash, reference: 'PAY-9', parcelCount: 1 });
    const after = await h.call(h.owner, 'GET', url);
    expect(z.array(z.object({ reference: z.string() })).parse(after.body.settlements).map((s) => s.reference)).toContain('PAY-9');
  });

  it('answers a refusal with its code and a message in both languages, and a malformed body with 400', async () => {
    const p = await collectedParcel();
    const tooMuch = await h.call(h.owner, 'POST', url, { carrierApp: 'oto', amountMinor: String(BigInt(p.cash) + 1n), settledOn: '2026-01-15', shipmentIds: [p.shipmentId] });
    expect(tooMuch.status).toBe(409);
    expect(tooMuch.body).toMatchObject({ code: 'orders.settlement_exceeds' });
    expect(JSON.stringify(tooMuch.body)).toMatch(/[\u0600-\u06FF]/u);
    expect((await h.call(h.owner, 'POST', url, { carrierApp: 'oto' })).status).toBe(400);
    expect((await h.call(h.owner, 'POST', url, { carrierApp: 'oto', amountMinor: 5, settledOn: '2026-01-15', shipmentIds: [] })).status).toBe(400);
  });

  it('asks a session, read_orders to look and write_orders to record', async () => {
    const p = await collectedParcel();
    const input = { carrierApp: 'oto', amountMinor: p.cash, settledOn: '2026-01-15', shipmentIds: [p.shipmentId] };
    expect((await h.call(undefined, 'GET', url)).status).toBe(401);
    expect((await h.call(undefined, 'POST', url, input)).status).toBe(401);
    const reader = h.withScopes(['read_orders']);
    const nobody = h.withScopes([]);
    expect((await h.call(reader, 'GET', url)).status).toBe(200);
    expect((await h.call(reader, 'POST', url, input)).status).toBe(403);
    expect((await h.call(nobody, 'GET', url)).status).toBe(403);
    expect((await h.call(nobody, 'POST', url, input)).status).toBe(403);
    expect((await h.call(h.withScopes(['write_orders']), 'POST', url, input)).status).toBe(201);
  });

  it('shows another store nothing of this store\'s cash or payments, and refuses its parcels', async () => {
    const p = await collectedParcel();
    const theirs = `/v1/stores/${h.otherStore}/sales/carrier-settlements`;
    const seen = await h.call(h.other, 'GET', theirs);
    expect(seen.status).toBe(200);
    expect(seen.body.carriers).toEqual([]);
    expect(seen.body.settlements).toEqual([]);
    const input = { carrierApp: 'oto', amountMinor: p.cash, settledOn: '2026-01-15', shipmentIds: [p.shipmentId] };
    expect((await h.call(h.other, 'POST', theirs, input)).status).toBe(409);
    expect((await h.call(h.owner, 'GET', theirs)).status).toBe(404);
    expect((await h.call(h.other, 'GET', url)).status).toBe(404);
  });
});

describe('CAR-13: the label route', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await harness('EGP');
    await h.t.enableBosta();
  });
  afterAll(async () => {
    await close(h);
  });

  async function waybilled(): Promise<{ orderId: string; shipmentId: string }> {
    const v = await h.t.variant({ priceMinor: 5000n });
    const placed = await h.t.place({ lines: [{ variantId: v.variantId, quantity: 1 }], method: 'cod', phone: `+2010${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}` });
    await h.t.confirm(placed.orderId);
    const shipmentId = (await h.t.carrierOrders.getOrder(h.t.staff, placed.orderId)).shipments[0]?.id ?? '';
    return { orderId: placed.orderId, shipmentId };
  }
  const labelUrl = (o: { orderId: string; shipmentId: string }, store = h.t.shop.storeId): string => `/v1/stores/${store}/sales/orders/${o.orderId}/shipments/${o.shipmentId}/label`;

  it('hands over the PDF of a Bosta waybill, private and not stored, and refuses without a waybill, a session or the scope', async () => {
    const o = await waybilled();
    expect((await h.call(h.owner, 'GET', labelUrl(o))).status).toBe(409);
    await h.t.carrierOrders.createWaybill(h.t.staff, o.orderId, o.shipmentId, 'bosta');
    const got = await h.call(h.owner, 'GET', labelUrl(o));
    expect(got.status).toBe(200);
    expect(got.type).toContain('application/pdf');
    expect(got.raw.subarray(0, 4).toString('latin1')).toBe('%PDF');
    const headers = (await h.fx.server.app.inject({ method: 'GET', url: labelUrl(o), headers: { authorization: `Bearer ${h.owner}` } })).headers;
    expect(String(headers['cache-control'])).toContain('no-store');
    expect((await h.call(undefined, 'GET', labelUrl(o))).status).toBe(401);
    expect((await h.call(h.withScopes([]), 'GET', labelUrl(o))).status).toBe(403);
    expect((await h.call(h.withScopes(['read_orders']), 'GET', labelUrl(o))).status).toBe(200);
  });

  it('is 404 for another store\'s parcel', async () => {
    const o = await waybilled();
    await h.t.carrierOrders.createWaybill(h.t.staff, o.orderId, o.shipmentId, 'bosta');
    expect((await h.call(h.other, 'GET', labelUrl(o, h.otherStore))).status).toBe(404);
    expect((await h.call(h.owner, 'GET', labelUrl(o, h.otherStore))).status).toBe(404);
  });
});
