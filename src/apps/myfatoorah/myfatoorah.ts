// MyFatoorah (Kuwait, Saudi Arabia, the Emirates, Qatar, Bahrain, Oman, Egypt, Jordan), from its public developer documentation
// (docs.myfatoorah.com).
//
// How a payment goes:
//   start     POST /v3/payments with the order's amount in the shopper's currency and our order id as the invoice's external
//             identifier: MyFatoorah answers with an invoice number and the address of its hosted payment page. The shopper is sent
//             there; no card data reaches us. The invoice number is our provider reference for everything that follows.
//   notice    MyFatoorah POSTs a version 2 webhook (`PAYMENT_STATUS_CHANGED`, `REFUND_STATUS_CHANGED`) with an HMAC-SHA256 of a few of
//             its fields, in the order its docs give, in the `MyFatoorah-Signature` header (base64, keyed by the secret the merchant set
//             in the portal). The signature does not cover the amount, so we check it and then ASK MyFatoorah for the invoice with the
//             merchant's token and believe only that answer: the body of a webhook is never the source of an amount.
//   refund    POST /v2/MakeRefund by invoice number, an amount in the account's own currency. MyFatoorah has no key that makes a
//             refund happen once, so what it says it has already given back (POST /v2/GetRefundStatus) tells a refund done from one
//             not yet done.
//   status    POST /v2/GetPaymentStatus by invoice number (the only call that tells an open invoice from one that is not there).
// Calls carry `Authorization: Bearer <token>`. The API address follows the account's country and the environment, as the docs list:
// the test environment is one host; a live account is at the host of its country (Kuwait, Bahrain, Jordan and Oman share one).
import { z } from 'zod';
import type { AppManifest, AppRuntime, VerifyOutcome } from '../../modules/apps/index.ts';
import type { IncomingNotification, PaymentEvent, PaymentProvider, PaymentRequest, PaymentStart, PaymentState, RefundRequest, RefundResult } from '../../modules/payments/index.ts';
import { dateOf, parseBody, sameSecret } from '../common.ts';
import type { PaymentApp } from '../types.ts';
import { digitsOf, fromDecimal, toDecimalNumber } from './amount.ts';
import { PAYMENT_SIGNED, REFUND_SIGNED, signatureOf } from './signature.ts';

/** The one host of MyFatoorah's test environment, where its published test token works. */
export const MYFATOORAH_TEST_HOST = 'apitest.myfatoorah.com';

/** The live host of each region: the account's country, as the docs' table has it. */
const LIVE_HOSTS: Readonly<Record<string, string>> = {
  kw: 'api.myfatoorah.com',
  sa: 'api-sa.myfatoorah.com',
  ae: 'api-ae.myfatoorah.com',
  qa: 'api-qa.myfatoorah.com',
  eg: 'api-eg.myfatoorah.com',
};

/** The currencies an account of each region keeps its money in. */
const REGION_CURRENCIES: Readonly<Record<string, readonly string[]>> = {
  kw: ['KWD', 'BHD', 'OMR'],
  sa: ['SAR'],
  ae: ['AED'],
  qa: ['QAR'],
  eg: ['EGP'],
};

export const MYFATOORAH_MANIFEST: AppManifest = {
  id: 'myfatoorah',
  kind: 'payment',
  method: 'card',
  name: { ar: 'ماي فاتورة', en: 'MyFatoorah' },
  description: {
    ar: 'استقبل البطاقات وكي نت ومدى وأبل باي في متجرك في الكويت والسعودية والإمارات وقطر والبحرين وعُمان ومصر والأردن. يذهب المال مباشرة إلى حسابك عند ماي فاتورة.',
    en: 'Take cards, KNET, mada and Apple Pay in your store in Kuwait, Saudi Arabia, the UAE, Qatar, Bahrain, Oman, Egypt and Jordan. The money goes straight to your MyFatoorah account.',
  },
  fields: [
    {
      key: 'api_token',
      label: { ar: 'مفتاح الـ API', en: 'API token' },
      secret: true,
      required: true,
      maxLength: 400,
      pattern: '^[A-Za-z0-9_\\-]{20,400}$',
      help: { ar: 'من بوابة ماي فاتورة: إعدادات التكامل ثم مفتاح API', en: 'In the MyFatoorah portal: Integration Settings, API Key' },
    },
    {
      key: 'webhook_secret',
      label: { ar: 'سر الإشعارات', en: 'Webhook secret' },
      secret: true,
      required: true,
      maxLength: 200,
      pattern: '^[A-Za-z0-9_\\-+=/.]{8,200}$',
      help: { ar: 'من بوابة ماي فاتورة: إعدادات الويب هوك، فعّل المفتاح الآمن (الإصدار 2) وانسخه هنا', en: 'In the MyFatoorah portal: Webhook settings, turn on the secure key (version 2) and copy it here' },
    },
    {
      key: 'environment',
      label: { ar: 'البيئة (test أو live)', en: 'Environment (test or live)' },
      secret: false,
      required: true,
      maxLength: 4,
      pattern: '^(test|live)$',
      help: { ar: 'اكتب test للتجربة أو live للدفع الحقيقي', en: 'Write test to try it, or live for real payments' },
    },
    {
      key: 'region',
      label: { ar: 'دولة الحساب (kw أو sa أو ae أو qa أو eg)', en: 'Account country (kw, sa, ae, qa or eg)' },
      secret: false,
      required: true,
      maxLength: 2,
      pattern: '^(kw|sa|ae|qa|eg)$',
      help: {
        ar: 'kw للكويت والبحرين والأردن وعُمان، وsa للسعودية، وae للإمارات، وqa لقطر، وeg لمصر',
        en: 'kw for Kuwait, Bahrain, Jordan and Oman; sa for Saudi Arabia; ae for the UAE; qa for Qatar; eg for Egypt',
      },
    },
  ],
  events: ['PAYMENT_STATUS_CHANGED', 'REFUND_STATUS_CHANGED'],
  plans: ['starter', 'growth', 'scale'],
  countries: ['SA', 'KW', 'AE', 'QA', 'BH', 'OM', 'EG'],
  currencies: ['SAR', 'KWD', 'AED', 'QAR', 'BHD', 'OMR', 'EGP'],
  hosts: [MYFATOORAH_TEST_HOST, ...Object.values(LIVE_HOSTS)],
};

const ENVELOPE = z.looseObject({ Event: z.looseObject({ Code: z.number().int(), CreationDate: z.string().optional() }), Data: z.looseObject({}) });
const text = z.union([z.string(), z.number()]).nullish();
const PAYMENT_DATA = z.looseObject({
  Invoice: z.looseObject({ Id: z.union([z.string(), z.number()]), Status: z.string(), ExternalIdentifier: text }),
  Transaction: z.looseObject({ Id: text, Status: z.string(), PaymentId: text }),
});
const REFUND_DATA = z.looseObject({
  Refund: z.looseObject({ Id: z.union([z.string(), z.number()]), Status: z.string() }),
  Amount: z.looseObject({ ValueInBaseCurrency: z.union([z.string(), z.number()]) }),
  ReferencedInvoice: z.looseObject({ Id: z.union([z.string(), z.number()]) }),
});
const CREATED = z.looseObject({
  IsSuccess: z.boolean(),
  Data: z.looseObject({ InvoiceId: z.union([z.string(), z.number()]), PaymentURL: z.string().startsWith('https://') }),
});
const INVOICE = z.looseObject({
  IsSuccess: z.boolean(),
  Data: z.looseObject({
    Invoice: z.looseObject({ Status: z.string(), ExternalIdentifier: text }),
    Transactions: z.array(z.looseObject({ Status: z.string(), PaymentId: text })).default([]),
    Amount: z.looseObject({
      BaseCurrency: z.string(),
      ValueInBaseCurrency: z.union([z.string(), z.number()]),
      DisplayCurrency: z.string(),
      ValueInDisplayCurrency: z.union([z.string(), z.number()]),
    }),
  }),
});
const STATUS = z.looseObject({
  IsSuccess: z.boolean(),
  Data: z.looseObject({ InvoiceStatus: z.string(), InvoiceValue: z.union([z.string(), z.number()]).optional() }),
});
const REFUNDS = z.looseObject({
  IsSuccess: z.boolean(),
  Data: z.looseObject({ RefundStatusResult: z.array(z.looseObject({ RefundStatus: z.string(), Amount: z.union([z.string(), z.number()]), BaseCurrency: z.string().optional() })) }),
});
const MADE = z.looseObject({ IsSuccess: z.boolean() });

const INVOICE_NUMBER = /^[0-9]{1,18}$/u;

interface Invoice {
  readonly status: string;
  readonly orderId: string;
  readonly paymentIds: readonly string[];
  readonly succeeded: readonly string[];
  readonly baseCurrency: string;
  readonly baseValue: unknown;
  readonly displayCurrency: string;
  readonly displayValue: unknown;
}

/** Throws for an answer that means we could not ask (the token is refused, the provider is down); the caller decides the rest. */
function reachable(status: number): void {
  if (status >= 500 || status === 401 || status === 403) throw new Error('myfatoorah did not answer');
}

function provider(runtime: AppRuntime): PaymentProvider {
  const token = runtime.secrets['api_token'];
  const webhookSecret = runtime.secrets['webhook_secret'];
  const headers = { authorization: `Bearer ${token ?? ''}` };

  /** The region and the host the merchant's settings name; throws when they are not there, before anything is sent. */
  function target(): { readonly region: string; readonly base: string } {
    const region = runtime.settings['region'];
    const environment = runtime.settings['environment'];
    const live = region === undefined ? undefined : LIVE_HOSTS[region];
    if (region === undefined || live === undefined || (environment !== 'test' && environment !== 'live') || token === undefined || token === '') throw new Error('myfatoorah is not set up');
    return { region, base: `https://${environment === 'test' ? MYFATOORAH_TEST_HOST : live}` };
  }

  /** The invoice as MyFatoorah says it is (v3). Undefined for an invoice with no payment attempt yet, which the API says like an unknown one. */
  async function invoiceOf(ref: string): Promise<Invoice | undefined> {
    if (!INVOICE_NUMBER.test(ref)) return undefined;
    const answer = await runtime.http.request({ method: 'GET', url: `${target().base}/v3/invoices/${ref}`, headers });
    reachable(answer.status);
    const parsed = INVOICE.safeParse(answer.json);
    if (!answer.ok || !parsed.success || !parsed.data.IsSuccess) return undefined;
    const { Invoice: invoice, Transactions: transactions, Amount: amount } = parsed.data.Data;
    return {
      status: invoice.Status.toUpperCase(),
      orderId: invoice.ExternalIdentifier === null || invoice.ExternalIdentifier === undefined ? '' : String(invoice.ExternalIdentifier),
      paymentIds: transactions.map((t) => (t.PaymentId === null || t.PaymentId === undefined ? '' : String(t.PaymentId))),
      succeeded: transactions.filter((t) => t.Status.toUpperCase() === 'SUCCESS').map((t) => (t.PaymentId === null || t.PaymentId === undefined ? '' : String(t.PaymentId))),
      baseCurrency: amount.BaseCurrency,
      baseValue: amount.ValueInBaseCurrency,
      displayCurrency: amount.DisplayCurrency,
      displayValue: amount.ValueInDisplayCurrency,
    };
  }

  /** What MyFatoorah has given back of an invoice, pending refunds included, cancelled ones not (in the account's own currency). */
  async function givenBack(ref: string, currency: string): Promise<bigint> {
    const answer = await runtime.http.request({ method: 'POST', url: `${target().base}/v2/GetRefundStatus`, headers, json: { KeyType: 'InvoiceId', Key: ref } });
    reachable(answer.status);
    const parsed = REFUNDS.safeParse(answer.json);
    if (!answer.ok || !parsed.success || !parsed.data.IsSuccess) return 0n;
    let total = 0n;
    for (const refund of parsed.data.Data.RefundStatusResult) {
      if (refund.RefundStatus.toUpperCase() === 'CANCELED') continue;
      const amount = fromDecimal(refund.Amount, refund.BaseCurrency ?? currency);
      if (amount === undefined) throw new Error('myfatoorah answered with an amount that is not one');
      total += amount;
    }
    return total;
  }

  return {
    method: 'card',

    async start(request: PaymentRequest): Promise<PaymentStart> {
      const { region, base } = target();
      if (!(REGION_CURRENCIES[region] ?? []).includes(request.currency)) throw new Error('myfatoorah does not hold this currency in this region');
      const answer = await runtime.http.request({
        method: 'POST',
        url: `${base}/v3/payments`,
        headers,
        json: {
          Order: { Amount: toDecimalNumber(request.amountMinor, request.currency), Currency: request.currency, ExternalIdentifier: request.orderId },
          IntegrationUrls: { Redirection: request.returnUrl, Webhook: runtime.notifyUrl },
        },
      });
      const parsed = CREATED.safeParse(answer.json);
      if (!answer.ok || !parsed.success || !parsed.data.IsSuccess) throw new Error('myfatoorah could not start the payment');
      return { kind: 'redirect', url: parsed.data.Data.PaymentURL, providerRef: String(parsed.data.Data.InvoiceId) };
    },

    async parseNotification(notification: IncomingNotification): Promise<PaymentEvent | undefined> {
      const envelope = ENVELOPE.safeParse(parseBody(notification.body));
      if (!envelope.success) throw new Error('not a webhook');
      const code = envelope.data.Event.Code;
      if (code !== 1 && code !== 2) return undefined;
      const given = Object.entries(notification.headers).find(([name]) => name.toLowerCase() === 'myfatoorah-signature')?.[1];
      if (given === undefined || webhookSecret === undefined || webhookSecret === '') throw new Error('no signature');
      const occurredAt = dateOf(envelope.data.Event.CreationDate);

      if (code === 1) {
        const parsed = PAYMENT_DATA.safeParse(envelope.data.Data);
        if (!parsed.success) throw new Error('not a payment webhook');
        const { Invoice: invoice, Transaction: transaction } = parsed.data;
        if (!sameSecret(given, signatureOf(PAYMENT_SIGNED, envelope.data.Data, webhookSecret))) throw new Error('bad signature');
        const invoiceId = String(invoice.Id);
        const orderId = invoice.ExternalIdentifier === null || invoice.ExternalIdentifier === undefined ? '' : String(invoice.ExternalIdentifier);
        const paymentId = transaction.PaymentId === null || transaction.PaymentId === undefined ? '' : String(transaction.PaymentId);
        const outcome = transaction.Status.toUpperCase();
        if (orderId === '' || paymentId === '') return undefined;
        if (outcome === 'FAILED' || outcome === 'CANCELED') return { kind: 'failed', providerRef: invoiceId, orderId, reason: 'declined', eventId: `failed:${paymentId}`, occurredAt };
        if (outcome !== 'SUCCESS' || invoice.Status.toUpperCase() !== 'PAID') return undefined;
        // The signed words say it was paid; MyFatoorah's own answer to our token says what for, and for how much.
        const fact = await invoiceOf(invoiceId);
        if (fact === undefined || fact.status !== 'PAID' || !fact.succeeded.includes(paymentId) || fact.orderId !== orderId) throw new Error('myfatoorah does not confirm the payment');
        const amountMinor = fromDecimal(fact.displayValue, fact.displayCurrency);
        if (amountMinor === undefined) throw new Error('myfatoorah answered with an amount that is not one');
        return { kind: 'captured', providerRef: invoiceId, orderId, amountMinor, currency: fact.displayCurrency, eventId: `paid:${paymentId}`, occurredAt };
      }

      const parsed = REFUND_DATA.safeParse(envelope.data.Data);
      if (!parsed.success) throw new Error('not a refund webhook');
      if (!sameSecret(given, signatureOf(REFUND_SIGNED, envelope.data.Data, webhookSecret))) throw new Error('bad signature');
      if (parsed.data.Refund.Status.toUpperCase() !== 'REFUNDED') return undefined;
      const invoiceId = String(parsed.data.ReferencedInvoice.Id);
      const fact = await invoiceOf(invoiceId);
      if (fact === undefined || fact.orderId === '') return undefined;
      const amountMinor = fromDecimal(parsed.data.Amount.ValueInBaseCurrency, fact.baseCurrency);
      if (amountMinor === undefined || amountMinor <= 0n) return undefined;
      return { kind: 'refunded', providerRef: invoiceId, orderId: fact.orderId, amountMinor, eventId: `refunded:${String(parsed.data.Refund.Id)}`, occurredAt };
    },

    async refund(request: RefundRequest): Promise<RefundResult> {
      const fact = await invoiceOf(request.providerRef);
      if (fact === undefined || fact.status !== 'PAID' || fact.succeeded.length === 0) return { kind: 'refused', reason: 'not captured' };
      // MyFatoorah gives money back in the account's own currency: a refund in any other would be another amount.
      if (request.currency !== fact.baseCurrency || digitsOf(request.currency) === undefined) return { kind: 'refused', reason: 'currency' };
      if (request.amountMinor <= 0n) return { kind: 'refused', reason: 'amount' };
      const paid = fromDecimal(fact.baseValue, fact.baseCurrency);
      if (paid === undefined) throw new Error('myfatoorah answered with an amount that is not one');
      const refunded = await givenBack(request.providerRef, fact.baseCurrency);
      const total = request.refundedBeforeMinor + request.amountMinor;
      const reference = `${request.providerRef}:${total.toString()}`;
      // MyFatoorah has no key for a refund: what it says it has given back tells a refund done from one not yet done.
      if (refunded >= total) return { kind: 'done', providerRef: reference };
      if (refunded + request.amountMinor > paid) return { kind: 'refused', reason: 'more than was captured' };
      const answer = await runtime.http.request({
        method: 'POST',
        url: `${target().base}/v2/MakeRefund`,
        // MakeRefund answered in about 12 seconds on the test account, past the door's 10: it is given longer.
        timeoutMs: 45_000,
        headers,
        json: {
          KeyType: 'InvoiceId',
          Key: request.providerRef,
          Amount: toDecimalNumber(request.amountMinor, request.currency),
          ServiceChargeOnCustomer: false,
          Comment: `Order ${request.orderId}`,
          ExternalIdentifier: request.idempotencyKey.slice(0, 100),
        },
      });
      if (answer.status >= 500) throw new Error('myfatoorah did not answer');
      const made = MADE.safeParse(answer.json);
      if (!answer.ok || !made.success || !made.data.IsSuccess) return { kind: 'refused', reason: 'refused' };
      return { kind: 'done', providerRef: reference };
    },

    async status(_storeId: string, providerRef: string): Promise<PaymentState> {
      if (!INVOICE_NUMBER.test(providerRef)) return 'unknown';
      const answer = await runtime.http.request({ method: 'POST', url: `${target().base}/v2/GetPaymentStatus`, headers, json: { KeyType: 'InvoiceId', Key: providerRef } });
      reachable(answer.status);
      const parsed = STATUS.safeParse(answer.json);
      if (!answer.ok || !parsed.success || !parsed.data.IsSuccess) return 'unknown';
      const state = parsed.data.Data.InvoiceStatus.toLowerCase();
      if (state === 'pending') return 'pending';
      if (state === 'canceled') return 'failed';
      if (state !== 'paid') return 'unknown';
      const fact = await invoiceOf(providerRef);
      if (fact === undefined) return 'captured';
      const paid = fromDecimal(fact.baseValue, fact.baseCurrency);
      const refunded = await givenBack(providerRef, fact.baseCurrency);
      return paid !== undefined && refunded > 0n && refunded >= paid ? 'refunded' : 'captured';
    },
  };
}

export const myfatoorah: PaymentApp = {
  manifest: MYFATOORAH_MANIFEST,
  create: provider,

  async verify(runtime: AppRuntime): Promise<VerifyOutcome> {
    const token = runtime.secrets['api_token'];
    if (token === undefined || token === '') return { ok: false, reason: 'rejected' };
    try {
      const environment = runtime.settings['environment'];
      const live = LIVE_HOSTS[runtime.settings['region'] ?? ''];
      if (live === undefined || (environment !== 'test' && environment !== 'live')) return { ok: false, reason: 'rejected' };
      // Asking about an invoice that does not exist moves nothing: a good token gets a refusal of the key, one MyFatoorah does not know gets 401.
      const answer = await runtime.http.request({
        method: 'POST',
        url: `https://${environment === 'test' ? MYFATOORAH_TEST_HOST : live}/v2/GetPaymentStatus`,
        headers: { authorization: `Bearer ${token}` },
        json: { KeyType: 'InvoiceId', Key: '0' },
      });
      if (answer.status === 401 || answer.status === 403) return { ok: false, reason: 'rejected' };
      return answer.status >= 500 ? { ok: false, reason: 'unreachable' } : { ok: true };
    } catch {
      return { ok: false, reason: 'unreachable' };
    }
  },
};
