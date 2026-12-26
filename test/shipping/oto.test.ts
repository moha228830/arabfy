// oxlint-disable unicorn/consistent-function-scoping
// CAR-4, CAR-5, CAR-7 and CAR-8 for OTO (spec 18.7.1), against a stand-in server that speaks OTO's documented API: a refresh token
// exchanged for an access token, createOrder with createShipment, an asynchronous shipment answered by /print, orderStatus,
// cancelShipment, and the `orderStatus` webhook signed with HMAC-SHA256 over `orderId:status:timestamp`.
import { describe, expect, it } from 'vitest';
import { oto } from '../../src/apps/oto/oto.ts';
import { asObject } from '../payments/stubs/stub-http.ts';
import { OTO_DELIVERY_OPTION, STORE, otoRuntime, saudiParcel } from './stubs/carrier-kit.ts';
import { otoStub } from './stubs/oto-stub.ts';

const NOW = new Date('2030-01-01T00:00:00.000Z');

function setup(settings: Record<string, string> = {}, now: () => Date = () => NOW) {
  const stub = otoStub();
  const runtime = otoRuntime(stub, { settings, now });
  return { stub, runtime, carrier: oto.create(runtime) };
}

describe('CAR-4: OTO makes one order for one reference', () => {
  it('uses the parcel reference as the order id, asks for it before it makes one, and answers the same waybill twice', async () => {
    const { stub, carrier } = setup();
    const first = await carrier.createShipment(saudiParcel('ref-1'));
    expect(first.waybill).toBe('ref-1');
    expect(first.trackingNumber).toMatch(/^OTO/u);
    expect(first.labelUrl).toMatch(/^https:\/\/api\.tryoto\.com\//u);
    const second = await carrier.createShipment(saudiParcel('ref-1'));
    expect(second).toEqual(first);
    expect(stub.orders.size).toBe(1);
    expect(stub.requests.filter((r) => r.path === '/rest/v2/createOrder')).toHaveLength(1);
    expect(stub.requests.find((r) => r.path === '/rest/v2/orderStatus')).toBeDefined();
  });
});

describe('CAR-5: OTO’s money and address', () => {
  it('sends the cash as amount_due in riyals with the currency, the delivery option the store chose, and a shipment to be made', async () => {
    const { stub, carrier } = setup();
    await carrier.createShipment(saudiParcel('ref-2'));
    const body = asObject(stub.requests.find((r) => r.path === '/rest/v2/createOrder')?.json);
    expect(body).toMatchObject({ orderId: 'ref-2', payment_method: 'cod', amount_due: 125.5, currency: 'SAR', createShipment: true, deliveryOptionId: OTO_DELIVERY_OPTION, pickupLocationCode: 'WH-1', packageCount: 1 });
    expect(asObject(body['customer'])).toMatchObject({ name: 'سعد العلي', mobile: '+966500000001', city: 'الرياض', country: 'SA' });
    expect(body['items']).toEqual([{ name: 'قميص', quantity: 2 }]);
  });

  it('sends no cash for an order that is paid, and refuses a currency it does not serve before it calls anyone', async () => {
    const { stub, carrier } = setup();
    await carrier.createShipment(saudiParcel('ref-paid', { cashMinor: 0n }));
    expect(asObject(stub.requests.find((r) => r.path === '/rest/v2/createOrder')?.json)).toMatchObject({ payment_method: 'paid', amount_due: 0 });
    const before = stub.requests.length;
    await expect(carrier.createShipment(saudiParcel('ref-usd', { currency: 'USD' }))).rejects.toThrow();
    expect(stub.requests.length).toBe(before);
  });

  it('refuses to start when the store has not chosen the delivery option, before it calls anyone', async () => {
    const { stub, runtime } = setup();
    const bare = oto.create({ ...runtime, settings: { environment: 'test' } });
    await expect(bare.createShipment(saudiParcel('ref-none'))).rejects.toThrow();
    expect(stub.requests).toEqual([]);
  });
});

describe('CAR-7: OTO’s notifications are signed', () => {
  async function ready() {
    const s = setup();
    const w = await s.carrier.createShipment(saudiParcel('ref-n'));
    return { ...s, w };
  }

  it('reads a signed notification, with the same event id for the same one', async () => {
    const { stub, carrier, w } = await ready();
    const note = stub.say(w.waybill, 'out_for_delivery');
    const event = await carrier.parseTracking(note);
    expect(event).toMatchObject({ waybill: 'ref-n', fact: 'out_for_delivery', eventId: `ref-n:outForDelivery:${String(stub.lastTimestamp())}` });
    expect(await carrier.parseTracking(note)).toEqual(event);
  });

  it('refuses a wrong signature, a signature made with another secret, a body changed after it was signed, and a missing one', async () => {
    const { stub, carrier, w } = await ready();
    await expect(carrier.parseTracking(stub.webhook(w.waybill, 'delivered', { signature: 'AAAA' }))).rejects.toThrow();
    await expect(carrier.parseTracking(stub.webhook(w.waybill, 'delivered', { secret: 'not-the-secret-at-all' }))).rejects.toThrow();
    const good = stub.webhook(w.waybill, 'outForDelivery');
    const tampered = new TextEncoder().encode(new TextDecoder().decode(good.body).replace('outForDelivery', 'delivered'));
    await expect(carrier.parseTracking({ body: tampered, headers: good.headers })).rejects.toThrow();
    const unsigned = asObject(JSON.parse(new TextDecoder().decode(good.body)));
    delete unsigned['signature'];
    await expect(carrier.parseTracking({ body: new TextEncoder().encode(JSON.stringify(unsigned)), headers: {} })).rejects.toThrow();
  });

  it('refuses a notification older than five minutes, and one dated in the future, even when it is signed', async () => {
    const { stub, carrier, w } = await ready();
    await expect(carrier.parseTracking(stub.webhook(w.waybill, 'delivered', { timestamp: NOW.getTime() - 5 * 60_000 - 1000 }))).rejects.toThrow();
    await expect(carrier.parseTracking(stub.webhook(w.waybill, 'delivered', { timestamp: NOW.getTime() + 5 * 60_000 + 1000 }))).rejects.toThrow();
    expect(await carrier.parseTracking(stub.webhook(w.waybill, 'delivered', { timestamp: NOW.getTime() - 4 * 60_000 }))).toMatchObject({ fact: 'delivered' });
  });

  it('drops a signed notification about a status that is no fact, and one that is not an order status at all', async () => {
    const { stub, carrier, w } = await ready();
    for (const status of ['new', 'shipmentCreated', 'shipmentCanceled', 'lostOrDamaged']) expect(await carrier.parseTracking(stub.webhook(w.waybill, status)), status).toBeUndefined();
    expect(await carrier.parseTracking({ body: new TextEncoder().encode('not json'), headers: {} })).toBeUndefined();
  });

  it('maps the statuses OTO documents to facts', async () => {
    const { stub, carrier, w } = await ready();
    for (const [status, fact] of [['pickedUp', 'picked_up'], ['inTransit', 'picked_up'], ['outForDelivery', 'out_for_delivery'], ['undeliveredAttempt', 'failed'], ['delivered', 'delivered'], ['returned', 'returned']] as const) {
      expect(await carrier.parseTracking(stub.webhook(w.waybill, status)), status).toMatchObject({ fact });
    }
  });
});

describe('CAR-8: OTO makes the shipment after it has answered', () => {
  it('answers a pending waybill when the shipment is not ready after the short wait, and completes it when it is asked again', async () => {
    const { stub, carrier } = setup();
    stub.setPrintDelay(100);
    const pending = await carrier.createShipment(saudiParcel('ref-p'));
    expect(pending).toMatchObject({ waybill: 'ref-p', trackingNumber: '', labelUrl: '', courierName: 'OTO' });
    expect(stub.requests.filter((r) => r.path.startsWith('/rest/v2/print/')).length).toBeGreaterThan(1);
    expect(await carrier.waybillOf?.(STORE, 'ref-p')).toMatchObject({ trackingNumber: '', labelUrl: '' });
    stub.setPrintDelay(0);
    const done = await carrier.waybillOf?.(STORE, 'ref-p');
    expect(done).toMatchObject({ waybill: 'ref-p', labelUrl: expect.stringMatching(/^https:\/\//u) });
    expect(done?.trackingNumber).toMatch(/^OTO/u);
    expect(stub.orders.size).toBe(1);
  });

  it('asking again for a pending reference does not make a second order, and answers the waybill as it stands', async () => {
    const { stub, carrier } = setup();
    stub.setPrintDelay(100);
    const first = await carrier.createShipment(saudiParcel('ref-q'));
    const second = await carrier.createShipment(saudiParcel('ref-q'));
    expect(second).toEqual(first);
    expect(stub.orders.size).toBe(1);
  });

  it('does not know a waybill that was never made', async () => {
    const { carrier } = setup();
    expect(await carrier.waybillOf?.(STORE, 'ref-never')).toBeUndefined();
  });

  it('asks for an access token for each use of the carrier and keeps none, so a token that ran out is never sent', async () => {
    const { stub, carrier } = setup();
    expect(stub.tokensIssued()).toBe(0);
    await carrier.createShipment(saudiParcel('ref-t'));
    expect(stub.tokensIssued()).toBe(1);
    await carrier.status(STORE, 'ref-t');
    expect(stub.tokensIssued()).toBe(2);
    await carrier.cancel(STORE, 'ref-t');
    expect(stub.tokensIssued()).toBe(3);
    const bearers = new Set(stub.requests.map((r) => r.headers['authorization']).filter((h) => h !== undefined));
    expect(bearers.size).toBe(3);
  });
});

describe('OTO: the label, the cancellation and the state', () => {
  it('cancels a shipment that has not moved, says the same twice, and refuses one picked up or one it does not know', async () => {
    const { stub, carrier } = setup();
    const a = await carrier.createShipment(saudiParcel('ref-a'));
    expect(await carrier.cancel(STORE, a.waybill)).toEqual({ kind: 'cancelled' });
    expect(await carrier.cancel(STORE, a.waybill)).toEqual({ kind: 'cancelled' });
    const b = await carrier.createShipment(saudiParcel('ref-b'));
    stub.say(b.waybill, 'picked_up');
    expect(await carrier.cancel(STORE, b.waybill)).toMatchObject({ kind: 'refused' });
    expect(await carrier.cancel(STORE, 'ref-none')).toMatchObject({ kind: 'refused' });
  });

  it('answers the fact of the status OTO has, and nothing for a shipment that did not move', async () => {
    const { stub, carrier } = setup();
    const w = await carrier.createShipment(saudiParcel('ref-s'));
    expect(await carrier.status(STORE, w.waybill)).toEqual([]);
    for (const [status, facts] of [['pickedUp', ['picked_up']], ['inTransit', ['picked_up']], ['outForDelivery', ['out_for_delivery']], ['undeliveredAttempt', ['failed']], ['delivered', ['delivered']], ['returned', ['returned']], ['shipmentCanceled', []], ['lostOrDamaged', []]] as const) {
      const order = stub.orders.get(w.waybill);
      if (order !== undefined) order.status = status;
      expect(await carrier.status(STORE, w.waybill), status).toEqual(facts);
    }
    expect(await carrier.status(STORE, 'ref-none')).toEqual([]);
  });

  it('keeps the tokens out of a failure when OTO is down or refuses the refresh token', async () => {
    const { stub, runtime } = setup();
    stub.failNext(1);
    const down = await oto.create(runtime).createShipment(saudiParcel('ref-d')).then(() => undefined, (e: unknown) => e);
    expect(down).toBeInstanceOf(Error);
    expect((down instanceof Error ? down.message : '')).not.toContain(stub.refreshToken);
    const wrong = oto.create(otoRuntime(stub, { secrets: { refresh_token: 'wrong-wrong-wrong-wrong' } }));
    const refused = await wrong.createShipment(saudiParcel('ref-e')).then(() => undefined, (e: unknown) => e);
    expect(refused).toBeInstanceOf(Error);
    expect((refused instanceof Error ? refused.message : '')).not.toContain('wrong-wrong');
  });

  it('verifies the refresh token without making an order', async () => {
    const stub = otoStub();
    expect(await oto.verify(otoRuntime(stub))).toEqual({ ok: true });
    expect(await oto.verify(otoRuntime(stub, { secrets: { refresh_token: 'wrong-wrong-wrong-wrong' } }))).toEqual({ ok: false, reason: 'rejected' });
    stub.failNext(1);
    expect(await oto.verify(otoRuntime(stub))).toEqual({ ok: false, reason: 'unreachable' });
    expect(stub.orders.size).toBe(0);
  });
});
