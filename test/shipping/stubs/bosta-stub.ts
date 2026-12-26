// oxlint-disable eslint/no-underscore-dangle
// oxlint-disable unicorn/consistent-function-scoping
// Bosta's server as its public documentation describes it (docs.bosta.co): the key goes in `Authorization` as it is (no Bearer); a
// delivery is created with POST /deliveries (type 10 is a delivery, `cod` in pounds up to 30000, the address with a first line of
// more than five characters), and answers its `_id` and `trackingNumber`; labels come from the mass-AWB call as base64 PDF; a
// notification is POSTed to the delivery's own `webhookUrl` on a change of state, with the custom headers the delivery was created
// with and NO signature. The lookup by business reference, the read by tracking number and the termination are the three calls the
// documentation lists only in the API reference: they are stood in here by the shapes the app assumes (spec 18.7.1).
import { asObject, stubServer, type StubAnswer, type StubRequest, type StubServer } from '../../payments/stubs/stub-http.ts';
import type { TrackingFact, TrackingNotification } from '../../../src/modules/orders/index.ts';

export const BOSTA_HOSTS = ['app.bosta.co', 'stg-app.bosta.co'];

export interface StubDelivery {
  _id: string;
  trackingNumber: string;
  state: number;
  type: number;
  cod: number;
  businessReference: string;
  webhookUrl: string;
  webhookCustomHeaders: Record<string, string>;
  body: Record<string, unknown>;
  terminated: boolean;
}

export interface BostaStub extends StubServer {
  readonly apiKey: string;
  readonly deliveries: Map<string, StubDelivery>;
  /** Bosta moves the delivery to the state a fact stands for and sends its notification (with the headers it was created with). */
  say(waybill: string, fact: TrackingFact, eventId?: string): TrackingNotification;
  /** The notification of a state, as Bosta would send it, with options to tamper with it. */
  notification(waybill: string, state: number, options?: { readonly headers?: Record<string, string>; readonly bodyState?: number; readonly timeStamp?: number; readonly raw?: unknown }): TrackingNotification;
  /** The state a delivery is in on Bosta's side, without telling anyone. */
  setState(waybill: string, state: number): void;
  /** The event id the app reports for a notification Bosta sent for this state at this time. */
  eventIdOf(waybill: string, state: number, timeStamp: number): string;
  lastTimeStamp(): number;
}

const STATE_OF: Readonly<Record<TrackingFact, number>> = { picked_up: 21, out_for_delivery: 41, delivered: 45, failed: 47, returned: 46, cash_collected: 45 };
const failure = (status: number, message: string): StubAnswer => ({ status, json: { message } });

export function bostaStub(apiKey = 'bosta-key-for-the-stub-only', now: () => Date = () => new Date('2030-01-01T00:00:00.000Z')): BostaStub {
  const deliveries = new Map<string, StubDelivery>();
  let counter = 0;
  let stamp = 0;

  const byTracking = (path: string): StubDelivery | undefined => deliveries.get(decodeURIComponent(path.split('?')[0]?.split('/').at(-1) ?? ''));

  const handle = (request: StubRequest): StubAnswer => {
    if (!BOSTA_HOSTS.includes(request.host)) return { status: 404 };
    if (request.headers['authorization'] !== apiKey) return failure(401, 'Unauthorized');
    const body = asObject(request.json);

    if (request.method === 'POST' && request.path === '/api/v2/deliveries?apiVersion=1') {
      const address = asObject(body['dropOffAddress']);
      const receiver = asObject(body['receiver']);
      const cod = body['cod'];
      if (body['type'] !== 10) return failure(400, 'type');
      if (typeof body['businessReference'] !== 'string' || body['businessReference'] === '') return failure(400, 'businessReference');
      if (typeof address['firstLine'] !== 'string' || address['firstLine'].length <= 5) return failure(400, 'firstLine');
      if (typeof address['city'] !== 'string' || typeof receiver['phone'] !== 'string' || typeof receiver['firstName'] !== 'string') return failure(400, 'receiver');
      if (cod !== undefined && (typeof cod !== 'number' || cod < 0 || cod > 30000 || Math.abs(cod * 100 - Math.round(cod * 100)) > 1e-6)) return failure(400, 'cod');
      counter += 1;
      const delivery: StubDelivery = {
        _id: `64f0c0ffee00${String(counter).padStart(12, '0')}`,
        trackingNumber: String(10_000_000 + counter),
        state: 10,
        type: 10,
        cod: typeof cod === 'number' ? cod : 0,
        businessReference: body['businessReference'],
        webhookUrl: typeof body['webhookUrl'] === 'string' ? body['webhookUrl'] : '',
        webhookCustomHeaders: Object.fromEntries(Object.entries(asObject(body['webhookCustomHeaders'])).map(([k, v]) => [k, String(v)])),
        body,
        terminated: false,
      };
      deliveries.set(delivery.trackingNumber, delivery);
      return { status: 201, json: { _id: delivery._id, trackingNumber: delivery.trackingNumber } };
    }

    if (request.method === 'GET' && request.path.startsWith('/api/v2/deliveries?')) {
      const ref = new URLSearchParams(request.path.split('?')[1]).get('businessReference') ?? '';
      const found = [...deliveries.values()].filter((d) => d.businessReference === ref);
      return { status: 200, json: { deliveries: found.map((d) => ({ _id: d._id, trackingNumber: d.trackingNumber, businessReference: d.businessReference })), count: found.length } };
    }

    if (request.method === 'GET' && request.path.startsWith('/api/v2/deliveries/')) {
      const d = byTracking(request.path);
      if (d === undefined) return failure(404, 'not found');
      return { status: 200, json: { _id: d._id, trackingNumber: d.trackingNumber, state: { code: d.state, value: `state ${String(d.state)}` }, type: d.type, cod: d.cod, businessReference: d.businessReference } };
    }

    if (request.method === 'POST' && request.path === '/api/v2/deliveries/mass-awb') {
      const numbers = typeof body['trackingNumbers'] === 'string' ? body['trackingNumbers'].split(',') : [];
      if (numbers.length === 0 || numbers.some((n) => !deliveries.has(n))) return failure(404, 'unknown tracking number');
      return { status: 200, json: { data: Buffer.from(`%PDF-1.4 label of ${numbers.join(',')}`).toString('base64') } };
    }

    const terminate = /^\/api\/v2\/deliveries\/business\/([^/?]+)$/u.exec(request.path);
    if (request.method === 'DELETE' && terminate !== null) {
      const d = [...deliveries.values()].find((x) => x._id === terminate[1]);
      if (d === undefined) return failure(404, 'not found');
      if (d.state >= 21 && !d.terminated) return failure(400, 'already picked up');
      d.terminated = true;
      d.state = 48;
      return { status: 200, json: { message: 'terminated' } };
    }
    return { status: 404 };
  };

  const server = stubServer(handle);
  const bytes = (value: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(value));

  const self: BostaStub = {
    ...server,
    apiKey,
    deliveries,
    lastTimeStamp: () => stamp,
    eventIdOf: (waybill, state, timeStamp) => `${waybill}:${String(state)}:${String(timeStamp)}`,
    setState(waybill, state) {
      const d = deliveries.get(waybill);
      if (d !== undefined) d.state = state;
    },
    notification(waybill, state, options = {}) {
      const d = deliveries.get(waybill);
      stamp = options.timeStamp ?? Math.max(stamp + 1000, now().getTime());
      const payload = options.raw ?? { _id: d?._id ?? 'x', trackingNumber: waybill, state: options.bodyState ?? state, type: 'SEND', cod: d !== undefined && d.cod > 0 && state === 45 ? d.cod : undefined, timeStamp: stamp, businessReference: d?.businessReference ?? '', numberOfAttempts: 1 };
      return { body: bytes(payload), headers: options.headers ?? { 'content-type': 'application/json', ...d?.webhookCustomHeaders } };
    },
    say(waybill, fact) {
      const d = deliveries.get(waybill);
      if (d !== undefined) d.state = STATE_OF[fact];
      return self.notification(waybill, STATE_OF[fact]);
    },
  };
  return self;
}
