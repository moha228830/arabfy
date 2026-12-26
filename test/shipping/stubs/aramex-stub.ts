// oxlint-disable unicorn/consistent-function-scoping
// Aramex's server as its own service description (WSDL and XSD at ws.aramex.net) and its JSON endpoints describe it: every call is a
// POST of a JSON body with a `ClientInfo` (user, password, account number, pin, entity, country) to
// /ShippingAPI.V2/<Service>/Service_1_0.svc/json/<Operation>; CreateShipments takes `Shipments` (a shipment with `Details` holding
// `Services` and `CashOnDeliveryAmount` as Money) and a `LabelInfo`, and answers `ProcessedShipment`s with an `ID` (the waybill) and a
// `ShipmentLabel`; TrackShipments answers `TrackingResults` (key and `TrackingResult`s with `UpdateCode`) and `NonExistingWaybills`.
// WCF dates are `/Date(milliseconds+offset)/`. It has no webhook and no operation that cancels a shipment. That a shipment can be
// found by asking TrackShipments for its reference is the app's assumption (the result carries `ShipperReference1`).
import { asObject, stubServer, type StubAnswer, type StubRequest, type StubServer } from '../../payments/stubs/stub-http.ts';
import type { TrackingFact } from '../../../src/modules/orders/index.ts';

export const ARAMEX_HOSTS = ['ws.aramex.net', 'ws.dev.aramex.net'];
const BASE = '/ShippingAPI.V2';

export interface StubShipment {
  id: string;
  reference: string;
  body: Record<string, unknown>;
  updates: { code: string; at: number }[];
}

export interface AramexStub extends StubServer {
  readonly client: Readonly<Record<string, string>>;
  readonly shipments: Map<string, StubShipment>;
  /** Aramex gets an update with this code for the shipment. */
  update(waybill: string, code: string): void;
  /** What Aramex's update of a fact is called in the table the app reads. */
  codeOf(fact: TrackingFact): string;
  /** How many shipments were made with this reference. */
  madeWith(reference: string): number;
}

const CODES: Readonly<Partial<Record<TrackingFact, string>>> = { picked_up: 'SH001', out_for_delivery: 'SH003', delivered: 'SH005' };
const dated = (ms: number): string => `/Date(${String(ms)}+0000)/`;

export function aramexStub(client: Record<string, string> = { UserName: 'merchant@example.test', Password: 'aramex-password-for-the-stub', AccountNumber: '1234567', AccountPin: '654321', AccountEntity: 'RUH', AccountCountryCode: 'SA' }, now: () => Date = () => new Date('2030-01-01T00:00:00.000Z')): AramexStub {
  const shipments = new Map<string, StubShipment>();
  let counter = 0;
  let tick = 0;

  const refused = (code: string, message: string): StubAnswer => ({ status: 200, json: { HasErrors: true, Notifications: [{ Code: code, Message: message }], Shipments: [], TrackingResults: [], NonExistingWaybills: [] } });
  const authorised = (info: Record<string, unknown>): boolean => ['UserName', 'Password', 'AccountNumber', 'AccountPin', 'AccountEntity', 'AccountCountryCode'].every((k) => info[k] === client[k]);
  const labelOf = (id: string): string => `https://ws.aramex.net/shippingapi.v2/shipping/service_1_0.svc/labels/${id}.pdf`;

  const handle = (request: StubRequest): StubAnswer => {
    if (!ARAMEX_HOSTS.includes(request.host)) return { status: 404 };
    const body = asObject(request.json);
    const match = new RegExp(`^${BASE}/(Shipping|Tracking)/Service_1_0\\.svc/json/([A-Za-z]+)$`, 'u').exec(request.path);
    if (request.method !== 'POST' || match === null) return { status: 404 };
    if (!authorised(asObject(body['ClientInfo']))) return refused('AUTH01', 'Authentication failed');
    const operation = match[2];

    if (operation === 'CreateShipments') {
      const list = Array.isArray(body['Shipments']) ? body['Shipments'] : [];
      const shipment = asObject(list[0]);
      const details = asObject(shipment['Details']);
      const cod = asObject(details['CashOnDeliveryAmount']);
      const label = asObject(body['LabelInfo']);
      const contact = asObject(asObject(shipment['Consignee'])['Contact']);
      const address = asObject(asObject(shipment['Consignee'])['PartyAddress']);
      const services = typeof details['Services'] === 'string' ? details['Services'] : '';
      const problems: string[] = [];
      if (typeof shipment['Reference1'] !== 'string' || shipment['Reference1'] === '') problems.push('Reference1');
      if (typeof contact['PersonName'] !== 'string' || typeof contact['PhoneNumber1'] !== 'string') problems.push('Contact');
      if (['City', 'CountryCode', 'Line1'].some((k) => typeof address[k] !== 'string' || address[k] === '')) problems.push('PartyAddress');
      if (!/^\/Date\(\d+\+0000\)\/$/u.test(String(shipment['ShippingDateTime']))) problems.push('ShippingDateTime');
      if (label['ReportID'] !== 9201 || label['ReportType'] !== 'URL') problems.push('LabelInfo');
      if (services.split(',').includes('CODS') && !(typeof cod['Value'] === 'number' && cod['Value'] > 0 && typeof cod['CurrencyCode'] === 'string')) problems.push('CashOnDeliveryAmount');
      if (typeof cod['Value'] === 'number' && cod['Value'] > 0 && !services.split(',').includes('CODS')) problems.push('Services');
      if (problems.length > 0) return { status: 200, json: { HasErrors: true, Notifications: [], Shipments: [{ ID: '', Reference1: shipment['Reference1'], HasErrors: true, Notifications: problems.map((p) => ({ Code: 'ERR01', Message: `invalid ${p}` })) }] } };
      counter += 1;
      const id = String(44_000_000 + counter);
      tick += 1;
      shipments.set(id, { id, reference: String(shipment['Reference1']), body: shipment, updates: [{ code: 'SH014', at: now().getTime() + tick * 1000 }] });
      return { status: 200, json: { HasErrors: false, Notifications: [], Shipments: [{ ID: id, Reference1: shipment['Reference1'], HasErrors: false, Notifications: [], ShipmentLabel: { LabelURL: labelOf(id), LabelFileContents: null } }] } };
    }

    if (operation === 'PrintLabel') {
      const found = shipments.get(String(body['ShipmentNumber']));
      if (found === undefined) return { status: 200, json: { HasErrors: true, Notifications: [{ Code: 'ERR02', Message: 'unknown shipment' }], ShipmentLabel: null } };
      return { status: 200, json: { HasErrors: false, Notifications: [], ShipmentLabel: { LabelURL: labelOf(found.id), LabelFileContents: null } } };
    }

    if (operation === 'TrackShipments') {
      const asked = Array.isArray(body['Shipments']) ? body['Shipments'].map(String) : [];
      const results: { Key: string; Value: unknown[] }[] = [];
      const missing: string[] = [];
      for (const key of asked) {
        const found = shipments.get(key) ?? [...shipments.values()].find((s) => s.reference === key);
        if (found === undefined) {
          missing.push(key);
          continue;
        }
        results.push({ Key: key, Value: found.updates.map((u) => ({ WaybillNumber: found.id, UpdateCode: u.code, UpdateDescription: `update ${u.code}`, UpdateDateTime: dated(u.at), UpdateLocation: 'RUH', Comments: '', ProblemCode: '', ShipperReference1: found.reference })) });
      }
      return { status: 200, json: { HasErrors: false, Notifications: [], TrackingResults: results, NonExistingWaybills: missing } };
    }
    return { status: 404 };
  };

  const server = stubServer(handle);
  return {
    ...server,
    client,
    shipments,
    codeOf(fact) {
      const code = CODES[fact];
      if (code === undefined) throw new Error(`the table has no code for ${fact}`);
      return code;
    },
    update(waybill, code) {
      tick += 1;
      shipments.get(waybill)?.updates.push({ code, at: now().getTime() + tick * 1000 });
    },
    madeWith: (reference) => [...shipments.values()].filter((s) => s.reference === reference).length,
  };
}
