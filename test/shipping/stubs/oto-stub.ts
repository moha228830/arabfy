// oxlint-disable unicorn/consistent-function-scoping
// OTO's server as its public documentation describes it (docs.tryoto.com): a refresh token from the dashboard is exchanged at
// POST /rest/v2/refreshToken for an access token that lasts an hour and goes in `Authorization: Bearer`; createOrder with
// `createShipment: true` makes the order and, ASYNCHRONOUSLY, its shipment; /print/{orderId} answers the label address and the
// tracking number once the shipment exists; orderStatus, cancelShipment (refused once picked up); and a webhook of type
// `orderStatus` whose body carries `signature`, the base64 HMAC-SHA256 of `orderId:status:timestamp` under the secret key the
// merchant gave when registering it.
import { createHmac } from 'node:crypto';
import { asObject, stubServer, type StubAnswer, type StubRequest, type StubServer } from '../../payments/stubs/stub-http.ts';
import type { TrackingFact, TrackingNotification } from '../../../src/modules/orders/index.ts';

export const OTO_HOSTS = ['api.tryoto.com', 'staging-api.tryoto.com'];

export interface StubOrder {
  orderId: string;
  status: string;
  body: Record<string, unknown>;
  printCalls: number;
  trackingNumber: string;
}

export interface OtoStub extends StubServer {
  readonly refreshToken: string;
  readonly secretKey: string;
  readonly orders: Map<string, StubOrder>;
  readonly tokensIssued: () => number;
  /** How many print questions are answered "not yet" before the shipment is made; zero is at once. */
  setPrintDelay(calls: number): void;
  say(orderId: string, fact: TrackingFact): TrackingNotification;
  /** An `orderStatus` webhook signed with a secret (the right one by default), with options to tamper with it. */
  webhook(orderId: string, status: string, options?: { readonly secret?: string; readonly timestamp?: number; readonly signature?: string }): TrackingNotification;
  lastTimestamp(): number;
  statusOf(fact: TrackingFact): string;
}

const STATUS_OF: Readonly<Record<TrackingFact, string>> = { picked_up: 'pickedUp', out_for_delivery: 'outForDelivery', delivered: 'delivered', failed: 'undeliveredAttempt', returned: 'returned', cash_collected: 'delivered' };
const MOVING = ['pickedUp', 'inTransit', 'outForDelivery', 'undeliveredAttempt', 'delivered', 'returned'];
const miss = (message: string): StubAnswer => ({ status: 200, json: { success: false, otoErrorMessage: message } });

export function otoStub(refreshToken = 'oto-refresh-token-for-the-stub-only', secretKey = 'oto-webhook-secret-0123456789', now: () => Date = () => new Date('2030-01-01T00:00:00.000Z')): OtoStub {
  const orders = new Map<string, StubOrder>();
  const accessTokens = new Set<string>();
  let issued = 0;
  let printDelay = 0;
  let stamp = 0;

  const handle = (request: StubRequest): StubAnswer => {
    if (!OTO_HOSTS.includes(request.host)) return { status: 404 };
    const body = asObject(request.json);
    if (request.method === 'POST' && request.path === '/rest/v2/refreshToken') {
      if (body['refresh_token'] !== refreshToken) return { status: 401, json: { success: false, otoErrorMessage: 'invalid refresh token' } };
      issued += 1;
      const token = `access-${String(issued)}-${String(now().getTime())}`;
      accessTokens.add(token);
      return { status: 200, json: { success: true, access_token: token, expires_in: 3600, token_type: 'Bearer' } };
    }
    const bearer = /^Bearer (.+)$/u.exec(request.headers['authorization'] ?? '')?.[1] ?? '';
    if (!accessTokens.has(bearer)) return { status: 401, json: { success: false, otoErrorMessage: 'unauthorized' } };

    if (request.method === 'POST' && request.path === '/rest/v2/createOrder') {
      const orderId = body['orderId'];
      const customer = asObject(body['customer']);
      if (typeof orderId !== 'string' || orderId === '') return miss('orderId');
      if (orders.has(orderId)) return miss('orderId already exists');
      if (body['payment_method'] !== 'cod' && body['payment_method'] !== 'paid') return miss('payment_method');
      if (typeof body['amount_due'] !== 'number' || (body['payment_method'] === 'paid' && body['amount_due'] !== 0)) return miss('amount_due');
      if (typeof customer['mobile'] !== 'string' || typeof customer['city'] !== 'string' || typeof customer['name'] !== 'string') return miss('customer');
      if (body['createShipment'] === true && typeof body['deliveryOptionId'] !== 'string' && typeof body['deliveryOptionId'] !== 'number') return miss('deliveryOptionId');
      orders.set(orderId, { orderId, status: body['createShipment'] === true ? 'shipmentCreated' : 'new', body, printCalls: 0, trackingNumber: `OTO${String(orders.size + 1).padStart(6, '0')}` });
      return { status: 200, json: { success: true, orderId, otoId: orders.size, createShipment: body['createShipment'] === true } };
    }

    if (request.method === 'POST' && request.path === '/rest/v2/orderStatus') {
      const order = orders.get(String(body['orderId']));
      if (order === undefined) return miss('Order not found');
      return { status: 200, json: { success: true, orderId: order.orderId, status: order.status, trackingNumber: order.status === 'new' ? '' : order.trackingNumber } };
    }

    const print = /^\/rest\/v2\/print\/([^/?]+)$/u.exec(request.path);
    if (request.method === 'GET' && print !== null) {
      const order = orders.get(decodeURIComponent(print[1] ?? ''));
      if (order === undefined) return miss('Order not found');
      order.printCalls += 1;
      if (order.printCalls <= printDelay || order.status === 'new') return miss('The shipment is still being created');
      return { status: 200, json: { success: true, printAWBURL: `https://api.tryoto.com/awb/${order.trackingNumber}.pdf`, trackingNumber: order.trackingNumber, dcTrackingNumber: `DC-${order.trackingNumber}`, deliveryCompany: 'aramex' } };
    }

    if (request.method === 'POST' && request.path === '/rest/v2/cancelShipment') {
      const order = orders.get(String(body['orderId']));
      if (order === undefined) return miss('Order not found');
      if (order.status === 'shipmentCanceled') return { status: 200, json: { success: true, status: 'shipmentCanceled' } };
      if (MOVING.includes(order.status)) return miss('The shipment was picked up and cannot be cancelled');
      order.status = 'shipmentCanceled';
      return { status: 200, json: { success: true, status: 'shipmentCanceled' } };
    }
    return { status: 404 };
  };

  const server = stubServer(handle);
  const sign = (secret: string, orderId: string, status: string, timestamp: number): string => createHmac('sha256', secret).update(`${orderId}:${status}:${String(timestamp)}`).digest('base64');

  const self: OtoStub = {
    ...server,
    refreshToken,
    secretKey,
    orders,
    tokensIssued: () => issued,
    setPrintDelay(calls) {
      printDelay = calls;
    },
    lastTimestamp: () => stamp,
    statusOf: (fact) => STATUS_OF[fact],
    webhook(orderId, status, options = {}) {
      stamp = options.timestamp ?? Math.max(stamp + 1000, now().getTime());
      const payload = { orderId, status, timestamp: stamp, signature: options.signature ?? sign(options.secret ?? secretKey, orderId, status, stamp), webhookType: 'orderStatus' };
      return { body: new TextEncoder().encode(JSON.stringify(payload)), headers: { 'content-type': 'application/json' } };
    },
    say(orderId, fact) {
      const order = orders.get(orderId);
      if (order !== undefined) order.status = STATUS_OF[fact];
      return self.webhook(orderId, STATUS_OF[fact]);
    },
  };
  return self;
}
