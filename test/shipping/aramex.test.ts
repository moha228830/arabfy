// CAR-4, CAR-5 and CAR-9 for Aramex (spec 18.7.1), against a stand-in server that speaks Aramex's own documented service (the JSON
// endpoints of its Shipping and Tracking services): the client's login in every call, CreateShipments with cash on delivery as a
// service and a Money amount, the label as a URL, and tracking by update code. Aramex has no notifications and no cancellation.
import { describe, expect, it } from 'vitest';
import { ARAMEX_UPDATE_FACTS, aramex } from '../../src/apps/aramex/aramex.ts';
import { asObject } from '../payments/stubs/stub-http.ts';
import { aramexStub } from './stubs/aramex-stub.ts';
import { STORE, aramexRuntime, saudiParcel } from './stubs/carrier-kit.ts';

function setup(settings: Record<string, string> = {}) {
  const stub = aramexStub();
  const runtime = aramexRuntime(stub, { settings });
  return { stub, runtime, carrier: aramex.create(runtime) };
}

const ops = (stub: ReturnType<typeof aramexStub>): string[] => stub.requests.map((r) => r.path.split('/').at(-1) ?? '');

const firstOf = (value: unknown): Record<string, unknown> => asObject(Array.isArray(value) ? value[0] : undefined);

describe('CAR-4: Aramex makes one waybill for one reference', () => {
  it('asks for the reference before it makes a shipment and answers the same waybill and label the second time', async () => {
    const { stub, carrier } = setup();
    const first = await carrier.createShipment(saudiParcel('ref-1'));
    expect(first.waybill).toMatch(/^44/u);
    expect(first).toMatchObject({ trackingNumber: first.waybill, courierName: 'Aramex', labelUrl: expect.stringMatching(/^https:\/\/ws\.aramex\.net\//u) });
    const second = await carrier.createShipment(saudiParcel('ref-1'));
    expect(second).toEqual(first);
    expect(stub.madeWith('ref-1')).toBe(1);
    expect(ops(stub)).toEqual(['TrackShipments', 'CreateShipments', 'TrackShipments', 'PrintLabel']);
  });
});

describe('CAR-5: Aramex’s money and address', () => {
  it('sends the login of the store, cash on delivery as the CODS service with a Money amount, a URL label of report 9201, and the reference', async () => {
    const { stub, carrier } = setup();
    await carrier.createShipment(saudiParcel('ref-2'));
    const create = stub.requests.find((r) => r.path.endsWith('/CreateShipments'));
    expect(create?.host).toBe('ws.dev.aramex.net');
    const body = asObject(create?.json);
    expect(body['ClientInfo']).toMatchObject({ UserName: stub.client['UserName'], Password: stub.client['Password'], AccountNumber: '1234567', AccountPin: '654321', AccountEntity: 'RUH', AccountCountryCode: 'SA', Version: 'v1.0' });
    expect(body['LabelInfo']).toEqual({ ReportID: 9201, ReportType: 'URL' });
    const shipment = firstOf(body['Shipments']);
    expect(shipment['Reference1']).toBe('ref-2');
    expect(asObject(shipment['Details'])).toMatchObject({ Services: 'CODS', CashOnDeliveryAmount: { CurrencyCode: 'SAR', Value: 125.5 }, NumberOfPieces: 1, ProductGroup: 'DOM', PaymentType: 'P' });
    expect(asObject(asObject(shipment['Consignee'])['Contact'])).toMatchObject({ PersonName: 'سعد العلي', PhoneNumber1: '+966500000001' });
    expect(asObject(asObject(shipment['Consignee'])['PartyAddress'])).toMatchObject({ City: 'الرياض', CountryCode: 'SA' });
    expect(asObject(asObject(shipment['Shipper'])['Contact'])).toMatchObject({ PersonName: 'متجر التجربة' });
    expect(shipment['ShippingDateTime']).toBe('/Date(1893456000000+0000)/');
  });

  it('sends no cash service and a zero amount for an order that is paid, and refuses a country or currency the account is not in before it calls anyone', async () => {
    const { stub, carrier } = setup();
    await carrier.createShipment(saudiParcel('ref-paid', { cashMinor: 0n }));
    const details = asObject(firstOf(asObject(stub.requests.find((r) => r.path.endsWith('/CreateShipments'))?.json)['Shipments'])['Details']);
    expect(details['Services']).toBe('');
    expect(details['CashOnDeliveryAmount']).toEqual({ CurrencyCode: 'SAR', Value: 0 });
    const before = stub.requests.length;
    await expect(carrier.createShipment(saudiParcel('ref-egp', { currency: 'EGP' }))).rejects.toThrow();
    await expect(carrier.createShipment(saudiParcel('ref-usd', { currency: 'USD' }))).rejects.toThrow();
    expect(stub.requests.length).toBe(before);
  });

  it('refuses a shipment Aramex marks as having errors, without the login in the failure', async () => {
    const { stub, runtime } = setup();
    const failure = await aramex.create(runtime).createShipment(saudiParcel('ref-bad', { recipient: { name: 'x', phone: '+966500000001', city: '', line1: '', line2: '', notes: '' } })).then(() => undefined, (e: unknown) => e);
    expect(failure).toBeInstanceOf(Error);
    for (const secret of [stub.client['Password'] ?? '', stub.client['AccountPin'] ?? '']) expect((failure instanceof Error ? failure.message : '')).not.toContain(secret);
  });

  it('takes the account country as the country of both ends for an Egyptian store', async () => {
    const stub = aramexStub({ UserName: 'merchant@example.test', Password: 'aramex-password-for-the-stub', AccountNumber: '1234567', AccountPin: '654321', AccountEntity: 'CAI', AccountCountryCode: 'EG' });
    const carrier = aramex.create(aramexRuntime(stub));
    await carrier.createShipment(saudiParcel('ref-eg', { currency: 'EGP' }));
    const shipment = firstOf(asObject(stub.requests.find((r) => r.path.endsWith('/CreateShipments'))?.json)['Shipments']);
    expect(asObject(asObject(shipment['Consignee'])['PartyAddress'])['CountryCode']).toBe('EG');
    expect(asObject(asObject(shipment['Details'])['CashOnDeliveryAmount'])['CurrencyCode']).toBe('EGP');
  });
});

describe('CAR-9: Aramex has no notifications and no cancellation, and its update codes are read from a table', () => {
  it('says in its manifest that it does not push, and never reads a notification', async () => {
    const { carrier } = setup();
    expect(aramex.manifest.push).toBe(false);
    expect(await carrier.parseTracking({ body: new TextEncoder().encode('{"anything":1}'), headers: {} })).toBeUndefined();
    expect(await carrier.parseTracking({ body: new Uint8Array(), headers: {} })).toBeUndefined();
  });

  it('refuses to cancel a shipment, with a reason, without calling Aramex (it has no operation that cancels one)', async () => {
    const { stub, carrier } = setup();
    const w = await carrier.createShipment(saudiParcel('ref-c'));
    const asked = stub.requests.length;
    expect(await carrier.cancel(STORE, w.waybill)).toEqual({ kind: 'refused', reason: 'aramex_has_no_cancel' });
    expect(stub.requests.length).toBe(asked);
  });

  it('turns the update codes of the table into facts, oldest first and without repeats, and ignores a code it does not know', async () => {
    const { stub, carrier } = setup();
    const w = await carrier.createShipment(saudiParcel('ref-s'));
    expect(await carrier.status(STORE, w.waybill)).toEqual([]);
    stub.update(w.waybill, 'SH999');
    stub.update(w.waybill, stub.codeOf('picked_up'));
    stub.update(w.waybill, stub.codeOf('picked_up'));
    stub.update(w.waybill, stub.codeOf('out_for_delivery'));
    stub.update(w.waybill, 'ZZ123');
    stub.update(w.waybill, stub.codeOf('delivered'));
    expect(await carrier.status(STORE, w.waybill)).toEqual(['picked_up', 'out_for_delivery', 'delivered']);
    expect(await carrier.status(STORE, 'no-such-waybill')).toEqual([]);
  });

  it('has a table of codes that gives each code one fact and only facts of the contract', () => {
    const facts = Object.values(ARAMEX_UPDATE_FACTS);
    expect(Object.keys(ARAMEX_UPDATE_FACTS).length).toBeGreaterThan(0);
    for (const code of Object.keys(ARAMEX_UPDATE_FACTS)) expect(code).toMatch(/^[A-Z]{2}[0-9]{3}$/u);
    expect(facts.every((f) => ['picked_up', 'out_for_delivery', 'delivered', 'failed', 'returned'].includes(f))).toBe(true);
  });

  it('verifies the login without making a shipment, and says unreachable for a server that is down', async () => {
    const stub = aramexStub();
    expect(await aramex.verify(aramexRuntime(stub))).toEqual({ ok: true });
    expect(await aramex.verify(aramexRuntime(stub, { secrets: { password: 'wrong-wrong-wrong' } }))).toEqual({ ok: false, reason: 'rejected' });
    stub.failNext(1);
    expect(await aramex.verify(aramexRuntime(stub))).toEqual({ ok: false, reason: 'unreachable' });
    expect(stub.shipments.size).toBe(0);
  });

  it('keeps the login out of a failure when Aramex is down or refuses it', async () => {
    const { stub, runtime } = setup();
    stub.failNext(1);
    const down = await aramex.create(runtime).createShipment(saudiParcel('ref-d')).then(() => undefined, (e: unknown) => e);
    expect(down).toBeInstanceOf(Error);
    expect((down instanceof Error ? down.message : '')).not.toContain(stub.client['Password'] ?? '');
    const wrong = aramex.create(aramexRuntime(stub, { secrets: { password: 'wrong-wrong-wrong' } }));
    const refused = await wrong.createShipment(saudiParcel('ref-e')).then(() => undefined, (e: unknown) => e);
    expect(refused).toBeInstanceOf(Error);
    expect((refused instanceof Error ? refused.message : '')).not.toContain('wrong-wrong');
  });
});
