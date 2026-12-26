// Paymob Accept (Egypt: cards and wallets), from its public developer documentation (developers.paymob.com).
//
// How a payment goes:
//   start     POST /v1/intention/ with the secret key (`Authorization: Token <secret key>`) and the amount in piasters (cents): Paymob
//             answers with a client secret and its order id. The shopper is sent to Paymob's hosted checkout with the public key and
//             that client secret; no card data reaches us. Our order id travels as `special_reference` and comes back as the
//             order's `merchant_order_id`.
//   notice    Paymob POSTs the transaction (the "processed callback") with `?hmac=` in the address: an HMAC-SHA512, with the merchant's
//             HMAC secret, of twenty of the transaction's fields concatenated in the documented order. We check it before anything.
//   refund    POST /api/acceptance/void_refund/refund with the transaction id and the amount in piasters. Paymob has no key for a
//             refund, so a refund already done is told from one not yet done by what the transaction says it has refunded.
//   status    the transaction inquiry of the order.
import { createHmac } from 'node:crypto';
import { z } from 'zod';
import type { AppManifest, AppRuntime, VerifyOutcome } from '../../modules/apps/index.ts';
import type { IncomingNotification, PaymentEvent, PaymentProvider, PaymentRequest, PaymentStart, PaymentState, RefundRequest, RefundResult } from '../../modules/payments/index.ts';
import { dateOf, minorAsNumber, parseBody, sameSecret } from '../common.ts';
import type { PaymentApp } from '../types.ts';

const API = 'https://accept.paymob.com';
const CHECKOUT = 'https://eg.checkout.paymob.com/';

export const PAYMOB_MANIFEST: AppManifest = {
  id: 'paymob',
  kind: 'payment',
  method: 'card',
  name: { ar: 'باي موب', en: 'Paymob' },
  description: {
    ar: 'استقبل البطاقات والمحافظ الإلكترونية في متجرك في مصر. يذهب المال مباشرة إلى حسابك عند باي موب.',
    en: 'Take cards and mobile wallets in your store in Egypt. The money goes straight to your Paymob account.',
  },
  fields: [
    {
      key: 'secret_key',
      label: { ar: 'المفتاح السري', en: 'Secret key' },
      secret: true,
      required: true,
      maxLength: 200,
      pattern: '^[A-Za-z0-9_\\-]{16,200}$',
      help: { ar: 'من لوحة باي موب: الإعدادات ثم مفاتيح API', en: 'In the Paymob dashboard: Settings, API keys' },
    },
    {
      key: 'hmac_secret',
      label: { ar: 'سر HMAC', en: 'HMAC secret' },
      secret: true,
      required: true,
      maxLength: 200,
      pattern: '^[A-Za-z0-9]{16,200}$',
      help: { ar: 'من لوحة باي موب: الإعدادات ثم معلومات الحساب', en: 'In the Paymob dashboard: Settings, Account info' },
    },
    {
      key: 'public_key',
      label: { ar: 'المفتاح العام', en: 'Public key' },
      secret: false,
      required: true,
      maxLength: 200,
      pattern: '^[A-Za-z0-9_\\-]{16,200}$',
    },
    {
      key: 'card_integration_id',
      label: { ar: 'رقم تكامل البطاقة', en: 'Card integration id' },
      secret: false,
      required: true,
      maxLength: 12,
      pattern: '^[0-9]{1,12}$',
      help: { ar: 'من لوحة باي موب: المطوّرون ثم نقاط الدفع', en: 'In the Paymob dashboard: Developers, Payment integrations' },
    },
    {
      key: 'wallet_integration_id',
      label: { ar: 'رقم تكامل المحفظة (اختياري)', en: 'Wallet integration id (optional)' },
      secret: false,
      required: false,
      maxLength: 12,
      pattern: '^[0-9]{1,12}$',
    },
  ],
  events: ['transaction'],
  plans: ['starter', 'growth', 'scale'],
  countries: ['EG'],
  currencies: ['EGP'],
  hosts: ['accept.paymob.com'],
};

/** The fields the processed callback's HMAC covers, in the documented order, by their path in the callback's `obj`. */
export const HMAC_FIELDS: readonly string[] = [
  'amount_cents',
  'created_at',
  'currency',
  'error_occured',
  'has_parent_transaction',
  'id',
  'integration_id',
  'is_3d_secure',
  'is_auth',
  'is_capture',
  'is_refunded',
  'is_standalone_payment',
  'is_voided',
  'order.id',
  'owner',
  'pending',
  'source_data.pan',
  'source_data.sub_type',
  'source_data.type',
  'success',
];

function valueAt(obj: unknown, path: string): string {
  let current: unknown = obj;
  for (const part of path.split('.')) {
    if (typeof current !== 'object' || current === null) return '';
    current = Reflect.get(current, part);
  }
  if (typeof current === 'string' || typeof current === 'number' || typeof current === 'boolean') return String(current);
  return '';
}

/** The HMAC Paymob computes for a callback: SHA-512, keyed by the merchant's HMAC secret, over the fields joined with nothing between. */
export function hmacOf(obj: unknown, secret: string): string {
  return createHmac('sha512', secret).update(HMAC_FIELDS.map((path) => valueAt(obj, path)).join('')).digest('hex');
}

const TRANSACTION = z.looseObject({
  id: z.number().int(),
  success: z.boolean(),
  pending: z.boolean().optional(),
  amount_cents: z.number().int(),
  currency: z.string(),
  created_at: z.string().optional(),
  is_refunded: z.boolean().optional(),
  is_voided: z.boolean().optional(),
  is_auth: z.boolean().optional(),
  refunded_amount_cents: z.number().int().optional(),
  order: z.looseObject({ id: z.number().int(), merchant_order_id: z.union([z.string(), z.number()]).nullish() }),
});

const CALLBACK = z.looseObject({ type: z.string().optional(), obj: TRANSACTION });

const INTENTION = z.looseObject({ client_secret: z.string().min(1), intention_order_id: z.union([z.number().int(), z.string()]) });

function provider(runtime: AppRuntime): PaymentProvider {
  const secretKey = runtime.secrets['secret_key'];
  const hmacSecret = runtime.secrets['hmac_secret'];
  const headers = { authorization: `Token ${secretKey ?? ''}` };

  /** The transaction that paid an order, from Paymob's own answer. */
  async function transactionOf(orderRef: string): Promise<z.infer<typeof TRANSACTION> | undefined> {
    if (!/^[0-9]{1,18}$/u.test(orderRef)) return undefined;
    const answer = await runtime.http.request({ method: 'POST', url: `${API}/api/ecommerce/orders/transaction_inquiry`, headers, json: { order_id: orderRef } });
    if (answer.status === 404 || answer.status === 400) return undefined;
    if (!answer.ok) throw new Error('paymob did not answer');
    const parsed = TRANSACTION.safeParse(answer.json);
    return parsed.success ? parsed.data : undefined;
  }

  return {
    method: 'card',

    async start(request: PaymentRequest): Promise<PaymentStart> {
      const methods = [runtime.settings['card_integration_id'], runtime.settings['wallet_integration_id']].filter((id): id is string => id !== undefined && id !== '').map(Number);
      const amount = minorAsNumber(request.amountMinor);
      const answer = await runtime.http.request({
        method: 'POST',
        url: `${API}/v1/intention/`,
        headers,
        json: {
          amount,
          currency: request.currency,
          payment_methods: methods,
          items: [{ name: 'Order', amount, description: `Order ${request.orderId}`, quantity: 1 }],
          // The shopper's details are typed on Paymob's own page; these are the placeholders its API asks for.
          billing_data: { first_name: 'NA', last_name: 'NA', email: 'NA', phone_number: 'NA', apartment: 'NA', floor: 'NA', street: 'NA', building: 'NA', shipping_method: 'NA', postal_code: 'NA', city: 'NA', country: 'EG', state: 'NA' },
          special_reference: request.orderId,
          notification_url: runtime.notifyUrl,
          redirection_url: request.returnUrl,
        },
      });
      const parsed = INTENTION.safeParse(answer.json);
      const publicKey = runtime.settings['public_key'];
      if (!answer.ok || !parsed.success || publicKey === undefined) throw new Error('paymob could not start the payment');
      const url = `${CHECKOUT}?publicKey=${encodeURIComponent(publicKey)}&clientSecret=${encodeURIComponent(parsed.data.client_secret)}`;
      return { kind: 'redirect', url, providerRef: String(parsed.data.intention_order_id) };
    },

    parseNotification(notification: IncomingNotification): Promise<PaymentEvent | undefined> {
      const json = parseBody(notification.body);
      const parsed = CALLBACK.safeParse(json);
      const given = notification.query?.['hmac'];
      if (!parsed.success || given === undefined || hmacSecret === undefined) return Promise.reject(new Error('not a callback'));
      if (!sameSecret(given.toLowerCase(), hmacOf(parsed.data.obj, hmacSecret))) return Promise.reject(new Error('bad hmac'));
      const t = parsed.data.obj;
      const orderId = t.order.merchant_order_id === null || t.order.merchant_order_id === undefined ? '' : String(t.order.merchant_order_id);
      if (orderId === '' || (parsed.data.type !== undefined && parsed.data.type !== 'TRANSACTION')) return Promise.resolve(undefined);
      const providerRef = String(t.order.id);
      const occurredAt = dateOf(t.created_at);
      if (t.is_voided === true || t.is_auth === true) return Promise.resolve(undefined);
      // A refund Paymob made is a transaction of its own, marked refunded, for the amount given back.
      if (t.is_refunded === true && t.success) return Promise.resolve({ kind: 'refunded', providerRef, orderId, amountMinor: BigInt(t.amount_cents), eventId: `refunded:${String(t.id)}`, occurredAt });
      if (t.pending === true) return Promise.resolve(undefined);
      if (t.success) return Promise.resolve({ kind: 'captured', providerRef, orderId, amountMinor: BigInt(t.amount_cents), currency: t.currency, eventId: `paid:${String(t.id)}`, occurredAt });
      return Promise.resolve({ kind: 'failed', providerRef, orderId, reason: 'declined', eventId: `failed:${String(t.id)}`, occurredAt });
    },

    async refund(request: RefundRequest): Promise<RefundResult> {
      const transaction = await transactionOf(request.providerRef);
      if (transaction === undefined || !transaction.success || transaction.pending === true) return { kind: 'refused', reason: 'not captured' };
      if (request.currency !== transaction.currency) return { kind: 'refused', reason: 'currency' };
      if (request.amountMinor <= 0n) return { kind: 'refused', reason: 'amount' };
      const refunded = BigInt(transaction.refunded_amount_cents ?? 0);
      const reference = `${String(transaction.id)}:${(request.refundedBeforeMinor + request.amountMinor).toString()}`;
      if (refunded >= request.refundedBeforeMinor + request.amountMinor) return { kind: 'done', providerRef: reference };
      if (refunded + request.amountMinor > BigInt(transaction.amount_cents)) return { kind: 'refused', reason: 'more than was captured' };
      const answer = await runtime.http.request({
        method: 'POST',
        url: `${API}/api/acceptance/void_refund/refund`,
        headers,
        json: { transaction_id: String(transaction.id), amount_cents: String(minorAsNumber(request.amountMinor)) },
      });
      if (answer.status >= 500) throw new Error('paymob did not answer');
      if (!answer.ok) return { kind: 'refused', reason: 'refused' };
      return { kind: 'done', providerRef: reference };
    },

    async status(_storeId: string, providerRef: string): Promise<PaymentState> {
      const transaction = await transactionOf(providerRef);
      if (transaction === undefined) return 'unknown';
      if (transaction.pending === true) return 'pending';
      if (!transaction.success) return 'failed';
      return (transaction.refunded_amount_cents ?? 0) >= transaction.amount_cents ? 'refunded' : 'captured';
    },
  };
}

export const paymob: PaymentApp = {
  manifest: PAYMOB_MANIFEST,
  create: provider,

  async verify(runtime: AppRuntime): Promise<VerifyOutcome> {
    const key = runtime.secrets['secret_key'];
    if (key === undefined) return { ok: false, reason: 'rejected' };
    try {
      // Asking about an order that does not exist moves nothing: a good key gets "not found", a key Paymob does not know gets 401.
      const answer = await runtime.http.request({ method: 'POST', url: `${API}/api/ecommerce/orders/transaction_inquiry`, headers: { authorization: `Token ${key}` }, json: { order_id: '0' } });
      if (answer.status === 401 || answer.status === 403) return { ok: false, reason: 'rejected' };
      return answer.status >= 500 ? { ok: false, reason: 'unreachable' } : { ok: true };
    } catch {
      return { ok: false, reason: 'unreachable' };
    }
  },
};
