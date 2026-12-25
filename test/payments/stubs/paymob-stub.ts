// Paymob's server as its public documentation describes it (developers.paymob.com): the intention that makes a hosted checkout
// (secret key in `Authorization: Token`), the processed callback signed by an HMAC-SHA512 in the query string over twenty fields in
// a fixed order, the transaction inquiry and the refund by transaction id and amount in piasters.
import { createHmac } from 'node:crypto';
import { stubServer, type StubAnswer, type StubRequest, type StubServer } from './stub-http.ts';
import type { IncomingNotification } from '../../../src/modules/payments/index.ts';

interface StubTransaction {
  id: number;
  order: { id: number; merchant_order_id: string };
  amount_cents: number;
  currency: string;
  success: boolean;
  pending: boolean;
  is_refunded: boolean;
  is_voided: boolean;
  is_auth: boolean;
  refunded_amount_cents: number;
  created_at: string;
}

interface StubOrder {
  id: number;
  amount: number;
  currency: string;
  special_reference: string;
  transaction: StubTransaction | undefined;
}

export interface PaymobStub extends StubServer {
  readonly orders: Map<number, StubOrder>;
  readonly secretKey: string;
  readonly hmacSecret: string;
  /** The shopper paid on the hosted checkout. */
  pay(orderId: number): StubTransaction;
  decline(orderId: number): StubTransaction;
  /** The processed callback Paymob sends: the body and the `hmac` of its query. */
  callback(transaction: StubTransaction, options?: { hmac?: string; createdAt?: string; tamper?: boolean }): IncomingNotification;
  refundCalls(): number;
}

/** The documented order of the fields the HMAC covers, read from the callback's `obj`. */
const ORDER = [
  'amount_cents', 'created_at', 'currency', 'error_occured', 'has_parent_transaction', 'id', 'integration_id', 'is_3d_secure', 'is_auth', 'is_capture',
  'is_refunded', 'is_standalone_payment', 'is_voided', 'order.id', 'owner', 'pending', 'source_data.pan', 'source_data.sub_type', 'source_data.type', 'success',
] as const;

export function paymobBody(t: StubTransaction): Record<string, unknown> {
  return {
    id: t.id,
    pending: t.pending,
    amount_cents: t.amount_cents,
    success: t.success,
    is_auth: t.is_auth,
    is_capture: false,
    is_standalone_payment: true,
    is_voided: t.is_voided,
    is_refunded: t.is_refunded,
    is_3d_secure: true,
    integration_id: 4000001,
    has_parent_transaction: false,
    order: t.order,
    created_at: t.created_at,
    currency: t.currency,
    error_occured: false,
    owner: 77,
    source_data: { pan: '2346', type: 'card', sub_type: 'MasterCard' },
  };
}

function at(obj: Record<string, unknown>, path: string): string {
  let value: unknown = obj;
  for (const part of path.split('.')) value = (value as Record<string, unknown>)[part];
  return String(value);
}

export function paymobHmac(obj: Record<string, unknown>, secret: string): string {
  return createHmac('sha512', secret).update(ORDER.map((p) => at(obj, p)).join('')).digest('hex');
}

const fail = (status: number, detail: string): StubAnswer => ({ status, json: { detail } });

export function paymobStub(secretKey = 'egy_sk_test_0123456789abcdef', hmacSecret = 'ABCDEF0123456789ABCDEF0123456789'): PaymobStub {
  const orders = new Map<number, StubOrder>();
  const byTransaction = new Map<number, StubOrder>();
  let refunds = 0;
  let nextOrder = 5000;
  let nextTransaction = 9000;

  const handle = (request: StubRequest): StubAnswer => {
    if (request.host !== 'accept.paymob.com') return { status: 404 };
    if (request.headers['authorization'] !== `Token ${secretKey}`) return fail(401, 'Authentication credentials were not provided or are invalid.');
    const body = (request.json ?? {}) as Record<string, unknown>;
    if (request.method === 'POST' && request.path === '/v1/intention/') {
      const items = body['items'];
      const sum = Array.isArray(items) ? items.reduce((total: number, item: { amount: number }) => total + item.amount, 0) : 0;
      const billing = body['billing_data'] as Record<string, unknown> | undefined;
      if (typeof body['amount'] !== 'number' || body['amount'] !== sum) return { status: 400, json: { amount: ['must equal the sum of items'] } };
      if (!Array.isArray(body['payment_methods']) || body['payment_methods'].length === 0) return { status: 400, json: { payment_methods: ['required'] } };
      if (billing?.['phone_number'] === undefined) return { status: 400, json: { billing_data: { phone_number: ['required'] } } };
      nextOrder += 1;
      const order: StubOrder = { id: nextOrder, amount: body['amount'], currency: String(body['currency']), special_reference: String(body['special_reference']), transaction: undefined };
      orders.set(order.id, order);
      return { status: 201, json: { id: `pi_${String(order.id)}`, client_secret: `egy_csk_test_${String(order.id)}abcdef`, intention_order_id: order.id, status: 'intended' } };
    }
    if (request.method === 'POST' && request.path === '/api/ecommerce/orders/transaction_inquiry') {
      const order = orders.get(Number(body['order_id']));
      if (order?.transaction === undefined) return fail(404, 'Not found.');
      return { status: 200, json: { ...paymobBody(order.transaction), refunded_amount_cents: order.transaction.refunded_amount_cents } };
    }
    if (request.method === 'POST' && request.path === '/api/acceptance/void_refund/refund') {
      const order = byTransaction.get(Number(body['transaction_id']));
      const transaction = order?.transaction;
      const amount = Number(body['amount_cents']);
      if (transaction === undefined || !Number.isInteger(amount) || amount < 1) return fail(400, 'invalid');
      if (transaction.refunded_amount_cents + amount > transaction.amount_cents) return { status: 400, json: { message: `The maximum refundable amount is ${String(transaction.amount_cents - transaction.refunded_amount_cents)}` } };
      transaction.refunded_amount_cents += amount;
      refunds += 1;
      return { status: 200, json: { id: transaction.id + 100000, success: true, pending: false, amount_cents: amount, is_refunded: false, is_refund: true } };
    }
    return fail(404, 'Not found.');
  };

  const server = stubServer(handle);
  const settle = (orderId: number, success: boolean): StubTransaction => {
    const order = orders.get(orderId);
    if (order === undefined) throw new Error('no such order');
    nextTransaction += 1;
    const transaction: StubTransaction = {
      id: nextTransaction,
      order: { id: order.id, merchant_order_id: order.special_reference },
      amount_cents: order.amount,
      currency: order.currency,
      success,
      pending: false,
      is_refunded: false,
      is_voided: false,
      is_auth: false,
      refunded_amount_cents: 0,
      created_at: '2030-01-01T00:00:00.000000',
    };
    order.transaction = transaction;
    byTransaction.set(transaction.id, order);
    return transaction;
  };

  return {
    ...server,
    orders,
    secretKey,
    hmacSecret,
    pay: (orderId) => settle(orderId, true),
    decline: (orderId) => settle(orderId, false),
    refundCalls: () => refunds,
    callback(transaction, options = {}) {
      const obj = paymobBody(transaction);
      if (options.createdAt !== undefined) obj['created_at'] = options.createdAt;
      const hmac = options.hmac ?? paymobHmac(obj, hmacSecret);
      // A body altered after it was signed: the signature no longer matches the fields.
      const sent = options.tamper === true ? { ...obj, amount_cents: 1 } : obj;
      return { body: new TextEncoder().encode(JSON.stringify({ type: 'TRANSACTION', obj: sent })), headers: { 'content-type': 'application/json' }, query: { hmac } };
    },
  };
}
