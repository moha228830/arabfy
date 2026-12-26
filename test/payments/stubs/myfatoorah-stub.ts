// MyFatoorah's server as its public documentation describes it (docs.myfatoorah.com): the v3 create-payment call that makes an
// invoice with a hosted payment page, the v3 invoice read, the v2 payment-status and refund-status questions keyed by the invoice
// number, the v2 refund, and the webhook (version 2) signed with HMAC-SHA256 over the fields the docs list for each event.
// Amounts travel as decimals in the currency's own number of digits (three for KWD, BHD, OMR and JOD); the stub refuses more.
import { createHmac } from 'node:crypto';
import { asObject, stubServer, type StubAnswer, type StubRequest, type StubServer } from './stub-http.ts';
import type { IncomingNotification } from '../../../src/modules/payments/index.ts';

type TransactionStatus = 'SUCCESS' | 'FAILED' | 'CANCELED' | 'AUTHORIZE' | 'INPROGRESS';

interface StubTransaction {
  id: string;
  status: TransactionStatus;
  paymentId: string;
}

interface StubRefund {
  id: number;
  reference: string;
  status: 'Pending' | 'Refunded' | 'Canceled';
  amount: string;
  externalIdentifier: string;
}

interface StubInvoice {
  id: string;
  status: 'PENDING' | 'PAID' | 'CANCELED';
  externalIdentifier: string;
  amount: string;
  currency: string;
  webhookUrl: string;
  redirection: string;
  transactions: StubTransaction[];
  refunds: StubRefund[];
}

export interface MyFatoorahStub extends StubServer {
  readonly invoices: Map<string, StubInvoice>;
  readonly token: string;
  readonly webhookSecret: string;
  /** The currency the account keeps its money in; a payment in another one is shown in it and settled in this one. */
  readonly baseCurrency: string;
  /** The shopper paid on the hosted page. Returns the transaction. */
  pay(invoiceId: string): StubTransaction;
  /** The card was declined; the invoice stays open for another try, as on the real page. */
  decline(invoiceId: string): StubTransaction;
  /** A payment webhook (event 1), signed, about the transaction. */
  paymentWebhook(invoiceId: string, transaction: StubTransaction, options?: WebhookOptions): IncomingNotification;
  /** A refund webhook (event 2), signed, about the refund. */
  refundWebhook(invoiceId: string, refundId: number, status?: 'REFUNDED' | 'CANCELED', options?: WebhookOptions): IncomingNotification;
  /** A signed webhook of an event this program does not read (balance transferred, event 3). */
  otherWebhook(): IncomingNotification;
  /** How many refunds the server executed. */
  refundCalls(): number;
  /** From now on the vendor has no refund balance: what the test environment answers when a demo account was never settled. */
  emptyRefundBalance(): void;
}

export interface WebhookOptions {
  /** Replaces the signature header. */
  readonly signature?: string;
  /** Signs with another secret. */
  readonly secret?: string;
  /** Sends the body without any signature header. */
  readonly unsigned?: boolean;
  /** Changes the invoice status inside the body after it was signed. */
  readonly tamperStatus?: string;
  /** Says (and signs) another invoice status than the server's own: a signed claim the server's answer does not bear out. */
  readonly invoiceStatus?: string;
  readonly creationDate?: string;
}

const DIGITS: Readonly<Record<string, number>> = { KWD: 3, BHD: 3, OMR: 3, JOD: 3, SAR: 2, AED: 2, QAR: 2, EGP: 2 };
const HOSTS = ['apitest.myfatoorah.com', 'api.myfatoorah.com', 'api-sa.myfatoorah.com', 'api-ae.myfatoorah.com', 'api-qa.myfatoorah.com', 'api-eg.myfatoorah.com'];

const failure = (status: number, message: string, errors: { Name: string; Error: string }[] | null = null): StubAnswer => ({ status, json: { IsSuccess: false, Message: message, ValidationErrors: errors, Data: null } });
const success = (message: string, data: unknown, status = 200): StubAnswer => ({ status, json: { IsSuccess: true, Message: message, ValidationErrors: null, Data: data } });

/** The signature MyFatoorah puts in `MyFatoorah-Signature`: HMAC-SHA256, base64, over `name=value` pairs joined by commas. */
export function myfatoorahSignature(pairs: readonly (readonly [string, string])[], secret: string): string {
  return createHmac('sha256', secret).update(pairs.map(([name, value]) => `${name}=${value}`).join(',')).digest('base64');
}

/** Whether a decimal text has no more fraction digits than the currency allows. */
function fits(amount: unknown, currency: string): amount is number {
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) return false;
  const digits = DIGITS[currency];
  if (digits === undefined) return false;
  return Math.abs(Math.round(amount * 10 ** digits) - amount * 10 ** digits) < 1e-6;
}

const decimal = (amount: number, currency: string): string => amount.toFixed(DIGITS[currency] ?? 2);

export function myfatoorahStub(token = 'SK_KWT_test0123456789abcdefghijklmnopqrstuvwxyzABCDEF', webhookSecret = 'mf-webhook-secret-0123456789', baseCurrency = 'KWD', now: () => Date = () => new Date('2030-01-01T00:00:00.000Z')): MyFatoorahStub {
  const invoices = new Map<string, StubInvoice>();
  let refunds = 0;
  let balanceEmpty = false;
  let nextInvoice = 7000100;
  let nextTransaction = 166000;
  let nextRefund = 246000;
  let events = 0;

  const paidTransaction = (invoice: StubInvoice): StubTransaction | undefined => invoice.transactions.find((t) => t.status === 'SUCCESS');
  const refundedSum = (invoice: StubInvoice): number => invoice.refunds.filter((r) => r.status !== 'Canceled').reduce((sum, r) => sum + Number(r.amount), 0);
  const invoiceStatusText = (invoice: StubInvoice): string => (invoice.status === 'PAID' ? 'Paid' : invoice.status === 'CANCELED' ? 'Canceled' : 'Pending');
  const transactionText: Record<TransactionStatus, string> = { SUCCESS: 'Succss', FAILED: 'Failed', CANCELED: 'Canceled', AUTHORIZE: 'Authorize', INPROGRESS: 'InProgress' };

  const handle = (request: StubRequest): StubAnswer => {
    if (!HOSTS.includes(request.host)) return { status: 404 };
    if (request.headers['authorization'] !== `Bearer ${token}`) return { status: 401, json: { Message: 'Authorization has been denied for this request.' } };
    const body = asObject(request.json);

    if (request.method === 'POST' && request.path === '/v3/payments') {
      const order = asObject(body['Order']);
      const currency = typeof order['Currency'] === 'string' ? order['Currency'] : baseCurrency;
      if (!fits(order['Amount'], currency)) return failure(400, '', [{ Name: 'Order.Amount', Error: 'The amount is not valid for the currency.' }]);
      const urls = asObject(body['IntegrationUrls']);
      nextInvoice += 1;
      const invoice: StubInvoice = {
        id: String(nextInvoice),
        status: 'PENDING',
        externalIdentifier: typeof order['ExternalIdentifier'] === 'string' ? order['ExternalIdentifier'] : '',
        amount: decimal(order['Amount'], currency),
        currency,
        webhookUrl: typeof urls['Webhook'] === 'string' ? urls['Webhook'] : '',
        redirection: typeof urls['Redirection'] === 'string' ? urls['Redirection'] : '',
        transactions: [],
        refunds: [],
      };
      invoices.set(invoice.id, invoice);
      return success('', { InvoiceId: invoice.id, PaymentId: null, PaymentURL: `https://demo.myfatoorah.com/KWT/ie/0106${invoice.id}`, PaymentCompleted: false, TransactionDetails: null }, 201);
    }

    const invoiceMatch = /^\/v3\/invoices\/([^/]+)$/u.exec(request.path);
    if (request.method === 'GET' && invoiceMatch !== null) {
      const invoice = invoices.get(decodeURIComponent(invoiceMatch[1] ?? ''));
      // The docs: one message for an invoice that does not exist and for one that has no transaction yet.
      if (invoice === undefined || invoice.transactions.length === 0) return failure(400, 'No invoices match this InvoiceId');
      return success('Invoice Retrieved Successfully.', {
        Invoice: { Id: invoice.id, Status: invoice.status, Reference: `2030${invoice.id}`, CreationDate: now().toISOString(), ExpirationDate: now().toISOString(), ExternalIdentifier: invoice.externalIdentifier, UserDefinedField: '', MetaData: null },
        Transactions: invoice.transactions.map((t) => ({ Id: t.id, Status: t.status, PaymentMethod: 'VISA/MASTER', PaymentId: t.paymentId, ReferenceId: '630220165146', TrackId: 'track', AuthorizationId: '165146', TransactionDate: now().toISOString() })),
        Customer: { Name: 'Anonymous', Mobile: '', Email: '' },
        Amount: {
          BaseCurrency: baseCurrency,
          ValueInBaseCurrency: invoice.amount,
          ServiceCharge: '0',
          ServiceChargeVAT: '0',
          ReceivableAmount: invoice.amount,
          DisplayCurrency: invoice.currency,
          ValueInDisplayCurrency: invoice.amount,
          PayCurrency: invoice.currency,
          ValueInPayCurrency: invoice.amount,
        },
        Suppliers: [],
      });
    }

    if (request.method === 'POST' && request.path === '/v2/GetPaymentStatus') {
      const invoice = body['KeyType'] === 'InvoiceId' ? invoices.get(String(body['Key'])) : undefined;
      if (invoice === undefined) return failure(400, 'Invalid data', [{ Name: 'Key', Error: 'Invalid Key' }]);
      return success('', {
        InvoiceId: Number(invoice.id),
        InvoiceStatus: invoiceStatusText(invoice),
        InvoiceReference: `2030${invoice.id}`,
        CustomerReference: invoice.externalIdentifier,
        InvoiceValue: Number(invoice.amount),
        InvoiceDisplayValue: invoice.amount,
        InvoiceTransactions: invoice.transactions.map((t) => ({ TransactionStatus: transactionText[t.status], TransationValue: invoice.amount, PaymentId: t.paymentId, Currency: invoice.currency, ErrorCode: '' })),
      });
    }

    if (request.method === 'POST' && request.path === '/v2/GetRefundStatus') {
      const invoice = body['KeyType'] === 'InvoiceId' ? invoices.get(String(body['Key'])) : undefined;
      if (invoice === undefined) return failure(400, 'Invalid data', [{ Name: 'Key', Error: 'Invalid Key' }]);
      // What the test environment answers for an invoice nobody refunded (seen on 2026-12-26): 400, `No data match the provided values`.
      if (invoice.refunds.length === 0) return failure(400, 'No data match the provided values');
      return success('', {
        RefundStatusResult: invoice.refunds.map((r) => ({ RefundId: r.id, RefundStatus: r.status, InvoiceId: Number(invoice.id), Amount: Number(r.amount), RefundAmount: Number(r.amount), RefundReference: r.reference, ExternalIdentifier: r.externalIdentifier, RRN: null, BaseCurrency: baseCurrency })),
      });
    }

    if (request.method === 'POST' && request.path === '/v2/MakeRefund') {
      const invoice = body['KeyType'] === 'InvoiceId' ? invoices.get(String(body['Key'])) : undefined;
      if (invoice === undefined || paidTransaction(invoice) === undefined) return failure(400, 'Invalid data', [{ Name: 'Key', Error: 'The invoice is not paid.' }]);
      if (balanceEmpty) return failure(400, 'Invalid data', [{ Name: 'Amount', Error: 'Insufficient balance for vendor' }]);
      const amount = body['Amount'];
      if (!fits(amount, baseCurrency)) return failure(400, 'Invalid data', [{ Name: 'Amount', Error: 'The amount is not valid for the currency.' }]);
      if (refundedSum(invoice) + amount > Number(invoice.amount) + 1e-9) return failure(400, 'Invalid data', [{ Name: 'Amount', Error: 'The refund amount exceeds the remaining amount.' }]);
      nextRefund += 1;
      const refund: StubRefund = { id: nextRefund, reference: `2030${String(nextRefund)}`, status: 'Pending', amount: decimal(amount, baseCurrency), externalIdentifier: typeof body['ExternalIdentifier'] === 'string' ? body['ExternalIdentifier'] : '' };
      invoice.refunds.push(refund);
      refunds += 1;
      return success('Refund Created Successfully!', { Key: invoice.id, RefundId: refund.id, RefundReference: refund.reference, RefundInvoiceId: String(nextInvoice + 1000), ExternalIdentifier: refund.externalIdentifier, Amount: Number(refund.amount), Comment: typeof body['Comment'] === 'string' ? body['Comment'] : '' });
    }
    return failure(404, 'Not found');
  };

  const server = stubServer(handle);

  const settle = (invoiceId: string, status: TransactionStatus): StubTransaction => {
    const invoice = invoices.get(invoiceId);
    if (invoice === undefined) throw new Error('no such invoice');
    nextTransaction += 1;
    const transaction: StubTransaction = { id: String(nextTransaction), status, paymentId: `0707${invoice.id}${String(nextTransaction)}` };
    invoice.transactions.push(transaction);
    if (status === 'SUCCESS') invoice.status = 'PAID';
    return transaction;
  };

  function envelope(code: number, name: string, creationDate: string | undefined): Record<string, unknown> {
    events += 1;
    return { Code: code, Name: name, CountryIsoCode: 'KWT', CreationDate: creationDate ?? `${now().toISOString().slice(0, -1)}0000Z`, Reference: `WH-${String(events)}` };
  }

  function send(body: Record<string, unknown>, pairs: readonly (readonly [string, string])[], options: WebhookOptions): IncomingNotification {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (options.unsigned !== true) headers['myfatoorah-signature'] = options.signature ?? myfatoorahSignature(pairs, options.secret ?? webhookSecret);
    return { body: new TextEncoder().encode(JSON.stringify(body)), headers };
  }

  return {
    ...server,
    invoices,
    token,
    webhookSecret,
    baseCurrency,
    pay: (invoiceId) => settle(invoiceId, 'SUCCESS'),
    decline: (invoiceId) => settle(invoiceId, 'FAILED'),
    refundCalls: () => refunds,
    emptyRefundBalance: () => {
      balanceEmpty = true;
    },
    paymentWebhook(invoiceId, transaction, options = {}) {
      const invoice = invoices.get(invoiceId);
      if (invoice === undefined) throw new Error('no such invoice');
      const status = options.invoiceStatus ?? invoice.status;
      const pairs: (readonly [string, string])[] = [
        ['Invoice.Id', invoice.id],
        ['Invoice.Status', status],
        ['Transaction.Status', transaction.status],
        ['Transaction.PaymentId', transaction.paymentId],
        ['Invoice.ExternalIdentifier', invoice.externalIdentifier],
      ];
      const data = {
        Invoice: { Id: invoice.id, Status: options.tamperStatus ?? status, Reference: `2030${invoice.id}`, CreationDate: now().toISOString(), ExpirationDate: now().toISOString(), UserDefinedField: '', ExternalIdentifier: invoice.externalIdentifier, MetaData: null },
        Transaction: { Id: transaction.id, Status: transaction.status, PaymentMethod: 'VISA/MASTER', PaymentId: transaction.paymentId, ReferenceId: '630220165146', TrackId: 'track', AuthorizationId: '165146', TransactionDate: now().toISOString(), Card: { Number: '222300xxxxxx0007' } },
        Customer: { Name: 'Anonymous', Mobile: '', Email: '' },
        Amount: { BaseCurrency: baseCurrency, ValueInBaseCurrency: invoice.amount, DisplayCurrency: invoice.currency, ValueInDisplayCurrency: invoice.amount, PayCurrency: invoice.currency, ValueInPayCurrency: invoice.amount },
      };
      return send({ Event: envelope(1, 'PAYMENT_STATUS_CHANGED', options.creationDate), Data: data }, pairs, options);
    },
    refundWebhook(invoiceId, refundId, status = 'REFUNDED', options = {}) {
      const invoice = invoices.get(invoiceId);
      const refund = invoice?.refunds.find((r) => r.id === refundId);
      if (invoice === undefined || refund === undefined) throw new Error('no such refund');
      const remaining = Number(invoice.amount) - refundedSum(invoice);
      const pairs: (readonly [string, string])[] = [
        ['Refund.Id', String(refund.id)],
        ['Refund.Status', status],
        ['Amount.ValueInBaseCurrency', refund.amount],
        ['ReferencedInvoice.Id', invoice.id],
      ];
      const data = {
        Refund: { Id: String(refund.id), Reference: refund.reference, Status: status, InvoiceId: invoice.id, CreationDate: now().toISOString(), RefundDate: now().toISOString(), RRN: '513306098825', Comment: '', VendorComment: '' },
        Amount: { BaseCurrency: baseCurrency, ValueInBaseCurrency: refund.amount, Distribution: { Vendor: refund.amount, Suppliers: [] } },
        ReferencedInvoice: { Id: invoice.id, Reference: `2030${invoice.id}`, ExternalIdentifier: invoice.externalIdentifier, PaymentMethod: 'VISA/MASTER', BaseCurrency: baseCurrency, ValueInBaseCurrency: invoice.amount, RemainingValueInBaseCurrency: decimal(remaining, baseCurrency) },
      };
      return send({ Event: envelope(2, 'REFUND_STATUS_CHANGED', options.creationDate), Data: data }, pairs, options);
    },
    otherWebhook() {
      return send({ Event: envelope(3, 'BALANCE_TRANSFERRED', undefined), Data: { Deposit: { Id: '1', Status: 'Deposited' } } }, [['Deposit.Id', '1']], {});
    },
  };
}
