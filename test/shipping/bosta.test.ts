// oxlint-disable unicorn/consistent-function-scoping
// CAR-4 to CAR-6 for Bosta (spec 18.7.1), against a stand-in server that speaks Bosta's documented API: the key as the Authorization
// header, a delivery of type 10 with `cod` in pounds, the reference asked for before a delivery is made, the label as base64 PDF,
// and notifications with no signature, only the header the store's own secret was sent in.
import { describe, expect, it } from 'vitest';
import { BOSTA_SECRET_HEADER, bosta } from '../../src/apps/bosta/bosta.ts';
import { asObject } from '../payments/stubs/stub-http.ts';
import { bostaStub } from './stubs/bosta-stub.ts';
import { BOSTA_SECRET, STORE, bostaRuntime, parcelOf } from './stubs/carrier-kit.ts';

function setup(settings: Record<string, string> = {}) {
  const stub = bostaStub();
  const runtime = bostaRuntime(stub, { settings });
  return { stub, runtime, carrier: bosta.create(runtime) };
}

describe('CAR-4: Bosta makes one waybill for one reference', () => {
  it('asks Bosta for the reference before it makes a delivery, and answers the same waybill the second time', async () => {
    const { stub, carrier } = setup();
    const first = await carrier.createShipment(parcelOf('ref-1'));
    expect(first).toMatchObject({ courierName: 'Bosta' });
    expect(first.waybill).toBe(first.trackingNumber);
    const second = await carrier.createShipment(parcelOf('ref-1'));
    expect(second).toEqual(first);
    expect(stub.deliveries.size).toBe(1);
    const calls = stub.requests.map((r) => `${r.method} ${r.path.split('?')[0] ?? ''}`);
    expect(calls).toEqual(['GET /api/v2/deliveries', 'POST /api/v2/deliveries', 'GET /api/v2/deliveries']);
    expect(stub.requests[0]?.path).toContain('businessReference=ref-1');
  });
});

describe('CAR-5: Bosta’s money and address', () => {
  it('sends the cash in pounds as Bosta writes it, a delivery of type 10, the address by city and district, the reference, and the store’s own secret as a custom header', async () => {
    const { stub, carrier } = setup();
    await carrier.createShipment(parcelOf('ref-2'));
    const create = stub.requests.find((r) => r.method === 'POST');
    expect(create?.headers['authorization']).toBe(stub.apiKey);
    const body = asObject(create?.json);
    expect(body).toMatchObject({
      type: 10,
      cod: 125.5,
      businessReference: 'ref-2',
      businessLocationId: 'loc-0001',
      webhookUrl: `https://arabfy.test/v1/apps/${STORE}/bosta/notify`,
      webhookCustomHeaders: { [BOSTA_SECRET_HEADER]: BOSTA_SECRET },
    });
    expect(asObject(body['dropOffAddress'])).toMatchObject({ city: 'Cairo', districtName: 'الدقي' });
    expect(String(asObject(body['dropOffAddress'])['firstLine']).length).toBeGreaterThan(5);
    expect(asObject(body['receiver'])).toMatchObject({ firstName: 'سعد', lastName: 'العلي', phone: '+201000000001' });
    expect(asObject(body['specs'])).toMatchObject({ packageType: 'SMALL', packageDetails: { itemsCount: 2 } });
  });

  it.each([
    [12000n, 120],
    [5n, 0.05],
    [3_000_000n, 30000],
  ])('writes %s piastres as %s pounds', async (cash, pounds) => {
    const { stub, carrier } = setup();
    await carrier.createShipment(parcelOf(`ref-c-${cash.toString()}`, { cashMinor: cash }));
    expect(asObject(stub.requests.find((r) => r.method === 'POST')?.json)['cod']).toBe(pounds);
  });

  it('sends no cash for an order that is paid, and refuses more than Bosta takes before it calls anyone', async () => {
    const { stub, carrier } = setup();
    await carrier.createShipment(parcelOf('ref-paid', { cashMinor: 0n }));
    expect(asObject(stub.requests.find((r) => r.method === 'POST')?.json)['cod']).toBe(0);
    const before = stub.requests.length;
    await expect(carrier.createShipment(parcelOf('ref-big', { cashMinor: 3_000_100n }))).rejects.toThrow();
    await expect(carrier.createShipment(parcelOf('ref-usd', { currency: 'USD' }))).rejects.toThrow();
    expect(stub.requests.length).toBe(before);
  });

  it('fills a first line Bosta would refuse for being short with what the shopper wrote besides it', async () => {
    const { stub, carrier } = setup();
    await carrier.createShipment(parcelOf('ref-short', { recipient: { name: 'منى', phone: '+201000000002', city: 'Giza', line1: 'ش 5', line2: '', notes: '' } }));
    expect(String(asObject(asObject(stub.requests.find((r) => r.method === 'POST')?.json)['dropOffAddress'])['firstLine']).length).toBeGreaterThan(5);
  });
});

describe('CAR-6: Bosta’s notifications have no signature, so they prove nothing alone', () => {
  async function ready(fact: 'out_for_delivery' | 'delivered' = 'out_for_delivery') {
    const s = setup();
    const w = await s.carrier.createShipment(parcelOf('ref-n'));
    s.stub.say(w.waybill, fact);
    return { ...s, w };
  }

  it('refuses a notification without the store’s secret header, or with another, before it asks Bosta anything', async () => {
    const { stub, carrier, w } = await ready();
    const asked = stub.requests.length;
    await expect(carrier.parseTracking(stub.notification(w.waybill, 41, { headers: {} }))).rejects.toThrow();
    await expect(carrier.parseTracking(stub.notification(w.waybill, 41, { headers: { [BOSTA_SECRET_HEADER]: 'not-the-secret-at-all' } }))).rejects.toThrow();
    await expect(carrier.parseTracking({ body: new Uint8Array(), headers: { [BOSTA_SECRET_HEADER]: BOSTA_SECRET } })).resolves.toBeUndefined();
    expect(stub.requests.length).toBe(asked);
  });

  it('refuses every notification when the store has not set a secret', async () => {
    const stub = bostaStub();
    const carrier = bosta.create(bostaRuntime(stub, { secrets: { webhook_secret: '' } }));
    await expect(carrier.parseTracking({ body: new TextEncoder().encode('{"state":45}'), headers: { [BOSTA_SECRET_HEADER]: '' } })).rejects.toThrow();
  });

  it('reports nothing when the header is right but Bosta does not confirm the state (a forged body cannot deliver a parcel)', async () => {
    const { stub, carrier, w } = await ready('out_for_delivery');
    expect(await carrier.parseTracking(stub.notification(w.waybill, 45))).toBeUndefined();
    expect(await carrier.parseTracking(stub.notification('99999999', 45, { headers: { [BOSTA_SECRET_HEADER]: BOSTA_SECRET } }))).toBeUndefined();
  });

  it('reports the fact Bosta confirms, with the same event id for the same notification, and cash collected for a delivery that carried cash', async () => {
    const { stub, carrier, w } = await ready('out_for_delivery');
    const note = stub.notification(w.waybill, 41);
    const event = await carrier.parseTracking(note);
    expect(event).toMatchObject({ waybill: w.waybill, fact: 'out_for_delivery', eventId: stub.eventIdOf(w.waybill, 41, stub.lastTimeStamp()) });
    expect(await carrier.parseTracking(note)).toEqual(event);
    stub.setState(w.waybill, 45);
    const done = await carrier.parseTracking(stub.notification(w.waybill, 45));
    expect(done).toMatchObject({ fact: 'cash_collected' });
  });

  it('reports a delivery without cash as delivered, an exception as a failed try, and ignores the states that are no fact', async () => {
    const s = setup();
    const w = await s.carrier.createShipment(parcelOf('ref-paid-2', { cashMinor: 0n }));
    s.stub.setState(w.waybill, 45);
    expect(await s.carrier.parseTracking(s.stub.notification(w.waybill, 45))).toMatchObject({ fact: 'delivered' });
    s.stub.setState(w.waybill, 47);
    expect(await s.carrier.parseTracking(s.stub.notification(w.waybill, 47))).toMatchObject({ fact: 'failed' });
    s.stub.setState(w.waybill, 46);
    expect(await s.carrier.parseTracking(s.stub.notification(w.waybill, 46))).toMatchObject({ fact: 'returned' });
    for (const state of [10, 20, 48, 49, 60, 100, 101, 103, 105]) {
      s.stub.setState(w.waybill, state);
      const asked = s.stub.requests.length;
      expect(await s.carrier.parseTracking(s.stub.notification(w.waybill, state)), String(state)).toBeUndefined();
      expect(s.stub.requests.length).toBe(asked);
    }
  });
});

describe('Bosta: the label, the cancellation and the state', () => {
  it('hands the label over as a PDF read from the base64 Bosta answers, and none for a waybill it does not know', async () => {
    const { carrier } = setup();
    const w = await carrier.createShipment(parcelOf('ref-l'));
    expect(w.labelUrl).toBe('');
    const label = await carrier.label?.(STORE, w.waybill);
    expect(label?.contentType).toBe('application/pdf');
    expect(new TextDecoder().decode(label?.bytes)).toContain('%PDF');
    expect(await carrier.label?.(STORE, '404')).toBeUndefined();
  });

  it('cancels by terminating the delivery with the key that may, refuses one picked up, and says the same twice', async () => {
    const { stub, carrier } = setup();
    const w = await carrier.createShipment(parcelOf('ref-x'));
    expect(await carrier.cancel(STORE, w.waybill)).toEqual({ kind: 'cancelled' });
    expect(await carrier.cancel(STORE, w.waybill)).toEqual({ kind: 'cancelled' });
    expect(stub.requests.filter((r) => r.method === 'DELETE')).toHaveLength(1);
    const p = await carrier.createShipment(parcelOf('ref-y'));
    stub.say(p.waybill, 'picked_up');
    expect(await carrier.cancel(STORE, p.waybill)).toMatchObject({ kind: 'refused' });
    expect(await carrier.cancel(STORE, '404')).toMatchObject({ kind: 'refused' });
  });

  it('tells a key that cannot terminate from a delivery that cannot be terminated', async () => {
    const stub = bostaStub();
    const carrier = bosta.create(bostaRuntime(stub));
    const w = await carrier.createShipment(parcelOf('ref-z'));
    const original = stub.deliveries.get(w.waybill);
    expect(original).toBeDefined();
    const noRight = bosta.create({ ...bostaRuntime(stub), http: { request: async (r) => (r.method === 'DELETE' ? { status: 403, ok: false, json: undefined } : bostaRuntime(stub).http.request(r)) } });
    expect(await noRight.cancel(STORE, w.waybill)).toMatchObject({ kind: 'refused', reason: 'key_cannot_terminate' });
  });

  it('answers the fact of the state Bosta is in, and nothing before the first pickup', async () => {
    const { stub, carrier } = setup();
    const w = await carrier.createShipment(parcelOf('ref-s'));
    expect(await carrier.status(STORE, w.waybill)).toEqual([]);
    for (const [state, facts] of [[21, ['picked_up']], [24, ['picked_up']], [30, ['picked_up']], [41, ['out_for_delivery']], [45, ['delivered', 'cash_collected']], [46, ['returned']], [47, ['failed']], [48, []], [105, []]] as const) {
      stub.setState(w.waybill, state);
      expect(await carrier.status(STORE, w.waybill), String(state)).toEqual(facts);
    }
  });

  it('keeps the key out of a failure when Bosta is down, refuses the key or answers nonsense', async () => {
    const { stub, runtime } = setup();
    stub.failNext(1);
    const down = await bosta.create(runtime).createShipment(parcelOf('ref-d')).then(() => undefined, (e: unknown) => e);
    expect(down).toBeInstanceOf(Error);
    expect((down instanceof Error ? down.message : '')).not.toContain(stub.apiKey);
    const wrong = bosta.create(bostaRuntime(stub, { secrets: { api_key: 'wrong-wrong-wrong-wrong' } }));
    const refused = await wrong.createShipment(parcelOf('ref-e')).then(() => undefined, (e: unknown) => e);
    expect(refused).toBeInstanceOf(Error);
    expect((refused instanceof Error ? refused.message : '')).not.toContain('wrong-wrong');
  });

  it('verifies the key without making a delivery', async () => {
    const stub = bostaStub();
    expect(await bosta.verify(bostaRuntime(stub))).toEqual({ ok: true });
    expect(await bosta.verify(bostaRuntime(stub, { secrets: { api_key: 'wrong-wrong-wrong-wrong' } }))).toEqual({ ok: false, reason: 'rejected' });
    stub.failNext(1);
    expect(await bosta.verify(bostaRuntime(stub))).toEqual({ ok: false, reason: 'unreachable' });
    expect(stub.deliveries.size).toBe(0);
  });
});
