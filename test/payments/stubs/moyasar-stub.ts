// Moyasar's server as its public documentation describes it (docs.moyasar.com): invoices with a hosted page, payments, refunds
// by amount in halalas, basic auth with the secret key as the user, and webhooks carrying the merchant's secret token.
import { asObject, stubServer, type StubAnswer, type StubRequest, type StubServer } from './stub-http.ts';
import type { IncomingNotification } from '../../../src/modules/payments/index.ts';

interface StubPayment {
  id: string;
  status: 'paid' | 'failed' | 'refunded';
  amount: number;
  currency: string;
  refunded: number;
  invoice_id: string;
  created_at: string;
}

interface StubInvoice {
  id: string;
  status: 'initiated' | 'paid' | 'failed' | 'refunded';
  amount: number;
  currency: string;
  description: string;
  url: string;
  metadata: Record<string, string>;
  payments: StubPayment[];
}

export interface MoyasarStub extends StubServer {
  readonly invoices: Map<string, StubInvoice>;
  readonly payments: Map<string, StubPayment>;
  /** The shopper paid on the hosted page. Returns the payment. */
  pay(invoiceId: string): StubPayment;
  /** The shopper's card was declined. */
  decline(invoiceId: string): StubPayment;
  /** The webhook Moyasar's server sends: the type and the payment it is about, with the token given. */
  webhook(type: string, paymentId: string, options?: { token?: string; id?: string; createdAt?: string }): IncomingNotification;
  /** How many refunds the server executed. */
  refundCalls(): number;
  readonly secretKey: string;
}

const error = (status: number, type: string, message: string): StubAnswer => ({ status, json: { type, message, errors: null } });

export function moyasarStub(secretKey = 'sk_test_AbCdEfGh12345678', webhookToken = 'whsec-test-token-0001', now: () => Date = () => new Date()): MoyasarStub {
  const invoices = new Map<string, StubInvoice>();
  const payments = new Map<string, StubPayment>();
  let refunds = 0;
  let events = 0;
  const bearer = `Basic ${Buffer.from(`${secretKey}:`).toString('base64')}`;
  const invoiceView = (invoice: StubInvoice): StubInvoice => ({ ...invoice, payments: invoice.payments.map((p) => ({ ...p })) });

  const handle = (request: StubRequest): StubAnswer => {
    if (request.host !== 'api.moyasar.com') return { status: 404 };
    if (request.headers['authorization'] !== bearer) return error(401, 'authentication_error', 'Invalid authorization credentials');
    const [path = '', query = ''] = request.path.split('?');
    if (request.method === 'POST' && path === '/v1/invoices') {
      const body = asObject(request.json);
      if (typeof body['amount'] !== 'number' || !Number.isInteger(body['amount']) || body['amount'] < 100) return error(400, 'invalid_request_error', 'amount must be at least 100');
      if (typeof body['currency'] !== 'string' || typeof body['description'] !== 'string') return error(400, 'invalid_request_error', 'currency and description are required');
      const id = `inv-${String(invoices.size + 1).padStart(4, '0')}-0000-4000-8000-000000000000`;
      const invoice: StubInvoice = {
        id,
        status: 'initiated',
        amount: body['amount'],
        currency: body['currency'],
        description: body['description'],
        url: `https://checkout.moyasar.com/invoices/${id}`,
        metadata: typeof body['metadata'] === 'object' && body['metadata'] !== null ? Object.fromEntries(Object.entries(asObject(body['metadata'])).map(([k, v]) => [k, String(v)])) : {},
        payments: [],
      };
      invoices.set(id, invoice);
      return { status: 201, json: invoiceView(invoice) };
    }
    const invoiceMatch = /^\/v1\/invoices\/([^/]+)$/u.exec(path);
    if (request.method === 'GET' && invoiceMatch !== null) {
      const invoice = invoices.get(invoiceMatch[1] ?? '');
      return invoice === undefined ? error(404, 'api_error', 'Invoice not found') : { status: 200, json: invoiceView(invoice) };
    }
    if (request.method === 'GET' && path === '/v1/payments') return { status: 200, json: { payments: [], meta: { current_page: 1, total_count: query === '' ? 0 : 0 } } };
    const paymentMatch = /^\/v1\/payments\/([^/]+)$/u.exec(path);
    if (request.method === 'GET' && paymentMatch !== null) {
      const payment = payments.get(paymentMatch[1] ?? '');
      return payment === undefined ? error(404, 'api_error', 'Payment not found') : { status: 200, json: { ...payment } };
    }
    const refundMatch = /^\/v1\/payments\/([^/]+)\/refund$/u.exec(path);
    if (request.method === 'POST' && refundMatch !== null) {
      const payment = payments.get(refundMatch[1] ?? '');
      if (payment === undefined) return error(404, 'api_error', 'Payment not found');
      const amount = asObject(request.json)['amount'];
      if (typeof amount !== 'number' || !Number.isInteger(amount) || amount < 1) return error(400, 'invalid_request_error', 'amount is required');
      if (payment.status === 'failed' || payment.refunded + amount > payment.amount) return error(400, 'invalid_request_error', 'Refund amount exceeds the payment');
      payment.refunded += amount;
      if (payment.refunded === payment.amount) payment.status = 'refunded';
      const invoice = invoices.get(payment.invoice_id);
      if (invoice !== undefined && payment.status === 'refunded') invoice.status = 'refunded';
      refunds += 1;
      return { status: 200, json: { ...payment } };
    }
    return error(404, 'api_error', 'Not found');
  };

  const server = stubServer(handle);
  const settle = (invoiceId: string, status: 'paid' | 'failed'): StubPayment => {
    const invoice = invoices.get(invoiceId);
    if (invoice === undefined) throw new Error('no such invoice');
    const payment: StubPayment = { id: `pay-${String(payments.size + 1).padStart(4, '0')}-0000-4000-8000-000000000000`, status, amount: invoice.amount, currency: invoice.currency, refunded: 0, invoice_id: invoiceId, created_at: '2030-01-01T00:00:00.000Z' };
    payments.set(payment.id, payment);
    invoice.payments.push(payment);
    invoice.status = status;
    return payment;
  };

  return {
    ...server,
    invoices,
    payments,
    secretKey,
    pay: (invoiceId) => settle(invoiceId, 'paid'),
    decline: (invoiceId) => settle(invoiceId, 'failed'),
    refundCalls: () => refunds,
    webhook(type, paymentId, options = {}) {
      events += 1;
      const body = JSON.stringify({
        id: options.id ?? `evt-${String(events).padStart(6, '0')}`,
        type,
        created_at: options.createdAt ?? now().toISOString(),
        secret_token: options.token ?? webhookToken,
        account_name: 'Test account',
        live: false,
        data: { id: paymentId, status: payments.get(paymentId)?.status ?? 'paid' },
      });
      return { body: new TextEncoder().encode(body), headers: { 'content-type': 'application/json' } };
    },
  };
}
