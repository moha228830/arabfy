// Moyasar (Saudi Arabia: mada, Visa and Mastercard, Apple Pay, STC Pay), from its public API documentation (docs.moyasar.com).
//
// How a payment goes:
//   start     POST /v1/invoices with the amount in halalas: Moyasar answers with an invoice and the address of its hosted payment
//             page. The shopper is sent there; no card data reaches us. The invoice carries our order id in its metadata and its
//             description, so a notification can be tied to the order.
//   notice    Moyasar POSTs a webhook (`payment_paid`, `payment_failed`, `payment_refunded`, ...) with the secret token the merchant
//             set in Moyasar's dashboard in its body. We check that token, then ASK Moyasar for the payment and its invoice with our
//             key, and believe only that answer: the body of a webhook is never the source of an amount or an order.
//   refund    POST /v1/payments/:id/refund with an amount in halalas. Moyasar has no key for a refund, so a refund that was already
//             done is told from one not yet done by what the payment says it has refunded.
//   status    the invoice's own status.
// Calls use HTTP basic auth with the secret key as the user and an empty password.
import { z } from 'zod';
import type { AppManifest, AppRuntime, VerifyOutcome } from '../../modules/apps/index.ts';
import type { IncomingNotification, PaymentEvent, PaymentProvider, PaymentRequest, PaymentStart, PaymentState, RefundRequest, RefundResult } from '../../modules/payments/index.ts';
import { dateOf, minorAsNumber, parseBody, sameSecret } from '../common.ts';
import type { PaymentApp } from '../types.ts';

const API = 'https://api.moyasar.com/v1';

export const MOYASAR_MANIFEST: AppManifest = {
  id: 'moyasar',
  kind: 'payment',
  method: 'card',
  name: { ar: 'ميسر', en: 'Moyasar' },
  description: {
    ar: 'استقبل مدى وفيزا وماستركارد وأبل باي وإس تي سي باي في متجرك. يذهب المال مباشرة إلى حسابك عند ميسر.',
    en: 'Take mada, Visa, Mastercard, Apple Pay and STC Pay in your store. The money goes straight to your Moyasar account.',
  },
  fields: [
    {
      key: 'secret_key',
      label: { ar: 'المفتاح السري', en: 'Secret key' },
      secret: true,
      required: true,
      maxLength: 120,
      pattern: '^sk_(test|live)_[A-Za-z0-9]{8,100}$',
      help: { ar: 'من لوحة ميسر: الإعدادات ثم مفاتيح API. يبدأ بـ sk_', en: 'In the Moyasar dashboard: Settings, API keys. It starts with sk_' },
    },
    {
      key: 'webhook_secret',
      label: { ar: 'الرمز السري للإشعارات', en: 'Webhook secret token' },
      secret: true,
      required: true,
      maxLength: 120,
      pattern: '^[A-Za-z0-9_\\-.]{12,120}$',
      help: {
        ar: 'اختر رمزًا طويلًا وضعه في لوحة ميسر عند إضافة Webhook مع العنوان المعروض أدناه، وضع الرمز نفسه هنا',
        en: 'Choose a long token, put it in the Moyasar dashboard when you add a webhook with the address shown below, and put the same token here',
      },
    },
  ],
  events: ['payment_paid', 'payment_failed', 'payment_refunded'],
  plans: ['starter', 'growth', 'scale'],
  countries: ['SA'],
  currencies: ['SAR'],
  hosts: ['api.moyasar.com'],
};

const WEBHOOK = z.looseObject({
  id: z.string().min(1).max(200),
  type: z.string().max(80),
  created_at: z.string().max(80).optional(),
  secret_token: z.string().max(300).optional(),
  data: z.looseObject({ id: z.string().min(1).max(200) }).optional(),
});

const PAYMENT = z.looseObject({
  id: z.string(),
  status: z.string(),
  amount: z.number().int(),
  currency: z.string(),
  refunded: z.number().int().optional(),
  invoice_id: z.string().nullish(),
  metadata: z.record(z.string(), z.unknown()).nullish(),
});

const INVOICE = z.looseObject({
  id: z.string(),
  status: z.string(),
  amount: z.number().int(),
  currency: z.string(),
  url: z.string().optional(),
  description: z.string().optional(),
  metadata: z.record(z.string(), z.unknown()).nullish(),
  payments: z.array(PAYMENT).optional(),
});

const ORDER_IN_DESCRIPTION = /order ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/iu;

function orderIdOf(invoice: z.infer<typeof INVOICE>): string | undefined {
  const meta = invoice.metadata?.['order_id'];
  if (typeof meta === 'string' && meta !== '') return meta;
  return ORDER_IN_DESCRIPTION.exec(invoice.description ?? '')?.[1];
}

function provider(runtime: AppRuntime): PaymentProvider {
  const key = runtime.secrets['secret_key'];
  const webhookSecret = runtime.secrets['webhook_secret'];
  const headers = { authorization: `Basic ${Buffer.from(`${key ?? ''}:`).toString('base64')}` };
  const get = (path: string) => runtime.http.request({ method: 'GET', url: `${API}${path}`, headers });

  async function invoiceOf(id: string): Promise<z.infer<typeof INVOICE> | undefined> {
    if (!/^[A-Za-z0-9-]{1,100}$/u.test(id)) return undefined;
    const answer = await get(`/invoices/${id}`);
    if (answer.status === 404) return undefined;
    if (!answer.ok) throw new Error('moyasar did not answer');
    const parsed = INVOICE.safeParse(answer.json);
    return parsed.success ? parsed.data : undefined;
  }

  async function paymentOf(id: string): Promise<z.infer<typeof PAYMENT> | undefined> {
    if (!/^[A-Za-z0-9-]{1,100}$/u.test(id)) return undefined;
    const answer = await get(`/payments/${id}`);
    if (answer.status === 404) return undefined;
    if (!answer.ok) throw new Error('moyasar did not answer');
    const parsed = PAYMENT.safeParse(answer.json);
    return parsed.success ? parsed.data : undefined;
  }

  return {
    method: 'card',

    async start(request: PaymentRequest): Promise<PaymentStart> {
      const answer = await runtime.http.request({
        method: 'POST',
        url: `${API}/invoices`,
        headers,
        json: {
          amount: minorAsNumber(request.amountMinor),
          currency: request.currency,
          description: `Order ${request.orderId}`,
          success_url: request.returnUrl,
          back_url: request.returnUrl,
          metadata: { order_id: request.orderId },
        },
      });
      const parsed = INVOICE.safeParse(answer.json);
      if (!answer.ok || !parsed.success || parsed.data.url === undefined) throw new Error('moyasar could not start the payment');
      return { kind: 'redirect', url: parsed.data.url, providerRef: parsed.data.id };
    },

    async parseNotification(notification: IncomingNotification): Promise<PaymentEvent | undefined> {
      const parsed = WEBHOOK.safeParse(parseBody(notification.body));
      if (!parsed.success) throw new Error('not a webhook');
      const hook = parsed.data;
      // The merchant's token, set in Moyasar's dashboard, is the credential. Nothing below runs without it.
      if (webhookSecret === undefined || hook.secret_token === undefined || !sameSecret(hook.secret_token, webhookSecret)) throw new Error('bad token');
      if (hook.data === undefined) return undefined;
      const wants = hook.type === 'payment_paid' ? 'paid' : hook.type === 'payment_failed' ? 'failed' : hook.type === 'payment_refunded' ? 'refunded' : undefined;
      if (wants === undefined) return undefined;
      // What the webhook says is a pointer; what Moyasar answers to our own key is the fact.
      const payment = await paymentOf(hook.data.id);
      if (payment === undefined || payment.invoice_id === null || payment.invoice_id === undefined) return undefined;
      const invoice = await invoiceOf(payment.invoice_id);
      const orderId = invoice === undefined ? undefined : orderIdOf(invoice);
      if (invoice === undefined || orderId === undefined) return undefined;
      const occurredAt = dateOf(hook.created_at);
      if (wants === 'paid' && payment.status === 'paid') {
        return { kind: 'captured', providerRef: invoice.id, orderId, amountMinor: BigInt(payment.amount), currency: payment.currency, eventId: `paid:${payment.id}`, occurredAt };
      }
      if (wants === 'failed' && payment.status === 'failed') {
        return { kind: 'failed', providerRef: invoice.id, orderId, reason: 'declined', eventId: `failed:${payment.id}`, occurredAt };
      }
      if (wants === 'refunded' && (payment.refunded ?? 0) > 0) {
        return { kind: 'refunded', providerRef: invoice.id, orderId, amountMinor: BigInt(payment.refunded ?? 0), eventId: `refunded:${payment.id}:${String(payment.refunded)}`, occurredAt };
      }
      return undefined;
    },

    async refund(request: RefundRequest): Promise<RefundResult> {
      const invoice = await invoiceOf(request.providerRef);
      const payment = invoice?.payments?.find((p) => p.status === 'paid' || p.status === 'refunded');
      if (invoice === undefined || payment === undefined) return { kind: 'refused', reason: 'not captured' };
      if (request.currency !== payment.currency) return { kind: 'refused', reason: 'currency' };
      if (request.amountMinor <= 0n) return { kind: 'refused', reason: 'amount' };
      const refunded = BigInt(payment.refunded ?? 0);
      const reference = `${payment.id}:${(request.refundedBeforeMinor + request.amountMinor).toString()}`;
      // Moyasar has no key for a refund: what it says it has given back tells a refund done from one not yet done.
      if (refunded >= request.refundedBeforeMinor + request.amountMinor) return { kind: 'done', providerRef: reference };
      if (refunded + request.amountMinor > BigInt(payment.amount)) return { kind: 'refused', reason: 'more than was captured' };
      const answer = await runtime.http.request({ method: 'POST', url: `${API}/payments/${payment.id}/refund`, headers, json: { amount: minorAsNumber(request.amountMinor) } });
      if (answer.status >= 500) throw new Error('moyasar did not answer');
      if (!answer.ok) return { kind: 'refused', reason: 'refused' };
      return { kind: 'done', providerRef: reference };
    },

    async status(_storeId: string, providerRef: string): Promise<PaymentState> {
      const invoice = await invoiceOf(providerRef);
      if (invoice === undefined) return 'unknown';
      if (invoice.status === 'paid') return 'captured';
      if (invoice.status === 'refunded') return 'refunded';
      if (invoice.status === 'initiated' || invoice.status === 'on_hold') return 'pending';
      return 'failed';
    },
  };
}

export const moyasar: PaymentApp = {
  manifest: MOYASAR_MANIFEST,
  create: provider,

  async verify(runtime: AppRuntime): Promise<VerifyOutcome> {
    const key = runtime.secrets['secret_key'];
    if (key === undefined) return { ok: false, reason: 'rejected' };
    try {
      // Listing payments moves no money and answers 401 to a key Moyasar does not know.
      const answer = await runtime.http.request({ method: 'GET', url: `${API}/payments?page=1`, headers: { authorization: `Basic ${Buffer.from(`${key}:`).toString('base64')}` } });
      if (answer.status === 401 || answer.status === 403) return { ok: false, reason: 'rejected' };
      return answer.ok ? { ok: true } : { ok: false, reason: 'unreachable' };
    } catch {
      return { ok: false, reason: 'unreachable' };
    }
  },
};
