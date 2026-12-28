// WhatsApp on the merchant's own number (spec 18.16), over Meta's WhatsApp Business Cloud API (developers.facebook.com,
// WhatsApp Business Platform). The merchant brings their own phone number id, business account id, permanent token and app
// secret; Meta charges the merchant per conversation and the platform charges nothing.
//
//   activate  GET /<version>/<phone number id>: the token is good when Meta answers with that number. Nothing is sent.
//   send      POST /<version>/<phone number id>/messages, type `template` (a template the merchant had approved in their Meta
//             account, by the names below); the confirmation template carries two quick-reply buttons with our payloads.
//   inbound   POST signed with `X-Hub-Signature-256` (HMAC-SHA256 of the raw body with the app secret). A quick-reply press is
//             a message of type `button` whose `context.id` is the message we sent; a `statuses` entry says it was delivered.
//             The subscription check is a GET with `hub.verify_token`, a token made from the app secret, answered with
//             `hub.challenge`. No phone number and no text of the shopper is kept.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { AppManifest, AppRuntime, InboundMessage, RawInbound, VerifyOutcome } from '../../modules/apps/index.ts';
import type { MessageSender, OutgoingMessage, SendResult, WhatsappTemplate } from '../../modules/notifications/index.ts';
import { parseBody, sameSecret } from '../common.ts';
import type { NotificationApp } from '../types.ts';

export const GRAPH_HOST = 'graph.facebook.com';
export const GRAPH_VERSION = 'v23.0';
const GRAPH = `https://${GRAPH_HOST}/${GRAPH_VERSION}`;

export const CONFIRM_PAYLOAD = 'cod_confirm';
export const CANCEL_PAYLOAD = 'cod_cancel';

/** The templates the merchant creates in their Meta account, each in `ar` and `en`; {{n}} are the body parameters in order. */
export const TEMPLATES: readonly WhatsappTemplate[] = [
  {
    kind: 'order_received', name: 'arabfy_order_received', params: ['storeName', 'number', 'total'], buttons: [],
    text: { ar: 'شكرًا لطلبك من {{1}}. استلمنا طلبك رقم {{2}} بقيمة {{3}}.', en: 'Thank you for ordering from {{1}}. We received your order {{2}} worth {{3}}.' },
  },
  {
    kind: 'order_shipped', name: 'arabfy_order_shipped', params: ['storeName', 'number', 'trackingUrl'], buttons: [],
    text: { ar: 'طلبك رقم {{2}} من {{1}} في الطريق إليك. تابعه هنا: {{3}}', en: 'Your order {{2}} from {{1}} is on its way. Track it here: {{3}}' },
  },
  {
    kind: 'order_delivered', name: 'arabfy_order_delivered', params: ['storeName', 'number'], buttons: [],
    text: { ar: 'وصلك طلبك رقم {{2}} من {{1}}. نتمنى أن يعجبك.', en: 'Your order {{2}} from {{1}} has arrived. We hope you like it.' },
  },
  {
    kind: 'order_delivered', name: 'arabfy_order_delivered_review', params: ['storeName', 'number', 'reviewUrl'], buttons: [],
    text: { ar: 'وصلك طلبك رقم {{2}} من {{1}}. قيّم مشترياتك هنا: {{3}}', en: 'Your order {{2}} from {{1}} has arrived. Review it here: {{3}}' },
  },
  {
    kind: 'cod_confirm', name: 'arabfy_order_confirm', params: ['storeName', 'number', 'total'],
    buttons: [{ payload: CONFIRM_PAYLOAD, text: { ar: 'تأكيد الطلب', en: 'Confirm order' } }, { payload: CANCEL_PAYLOAD, text: { ar: 'إلغاء الطلب', en: 'Cancel order' } }],
    text: { ar: 'طلبك رقم {{2}} من {{1}} بقيمة {{3}} بالدفع عند الاستلام. هل نؤكده؟', en: 'Your cash-on-delivery order {{2}} from {{1}} is worth {{3}}. Shall we confirm it?' },
  },
];

export const WHATSAPP_MANIFEST: AppManifest = {
  id: 'whatsapp',
  kind: 'notifications',
  name: { ar: 'واتساب', en: 'WhatsApp' },
  description: {
    ar: 'أرسل رسائل الطلب وطلب تأكيد الدفع عند الاستلام من رقمك أنت عبر واجهة واتساب للأعمال من ميتا. تحاسبك ميتا على كل محادثة، ولا تأخذ المنصة شيئًا.',
    en: 'Send order messages and cash-on-delivery confirmation from your own number with Meta’s WhatsApp Business Cloud API. Meta charges you per conversation; the platform charges nothing.',
  },
  fields: [
    { key: 'phone_number_id', label: { ar: 'معرّف رقم الهاتف', en: 'Phone number ID' }, secret: false, required: true, maxLength: 20, pattern: '^[0-9]{10,20}$', help: { ar: 'من لوحة مطوّري ميتا: واتساب، إعداد الواجهة', en: 'In Meta for Developers: WhatsApp, API Setup' } },
    { key: 'business_account_id', label: { ar: 'معرّف حساب الأعمال', en: 'Business account ID' }, secret: false, required: true, maxLength: 20, pattern: '^[0-9]{10,20}$' },
    { key: 'access_token', label: { ar: 'رمز وصول دائم', en: 'Permanent access token' }, secret: true, required: true, maxLength: 500, pattern: '^[A-Za-z0-9_\\-]{20,500}$', help: { ar: 'من إعدادات النشاط: مستخدم نظام بصلاحية whatsapp_business_messaging', en: 'In Business settings: a system user with whatsapp_business_messaging' } },
    { key: 'app_secret', label: { ar: 'سرّ التطبيق', en: 'App secret' }, secret: true, required: true, maxLength: 64, pattern: '^[A-Za-z0-9]{16,64}$', help: { ar: 'من إعدادات التطبيق الأساسية، للتحقق من توقيع الإشعارات', en: 'In the app’s basic settings, to check notification signatures' } },
  ],
  events: ['messages'],
  plans: ['starter', 'growth', 'scale'],
  countries: ['EG', 'SA'],
  currencies: ['EGP', 'SAR'],
  hosts: [GRAPH_HOST],
  verifiesByGet: true,
};

const bearer = (runtime: AppRuntime): Record<string, string> => ({ authorization: `Bearer ${runtime.secrets['access_token'] ?? ''}` });

/** The token the merchant pastes into Meta's webhook set-up: made from the app secret and the store, so nothing is stored for it. */
export function verifyTokenOf(runtime: Pick<AppRuntime, 'storeId' | 'secrets'>): string | undefined {
  const secret = runtime.secrets['app_secret'];
  return secret === undefined ? undefined : createHmac('sha256', secret).update(`arabfy-wa-verify:${runtime.storeId}`).digest('hex').slice(0, 32);
}

const PHONE = z.looseObject({ id: z.string() });

async function verify(runtime: AppRuntime): Promise<VerifyOutcome> {
  const id = runtime.settings['phone_number_id'] ?? '';
  try {
    const answer = await runtime.http.request({ method: 'GET', url: `${GRAPH}/${id}?fields=id,display_phone_number`, headers: bearer(runtime) });
    if (answer.status >= 500) return { ok: false, reason: 'unreachable' };
    const parsed = PHONE.safeParse(answer.json);
    return answer.ok && parsed.success && parsed.data.id === id ? { ok: true } : { ok: false, reason: 'rejected' };
  } catch {
    return { ok: false, reason: 'unreachable' };
  }
}

const SENT = z.looseObject({ messages: z.array(z.looseObject({ id: z.string().min(1).max(200) })).min(1) });

function bodyOf(message: OutgoingMessage): { readonly name: string; readonly body: Record<string, unknown> } {
  const template = TEMPLATES.find((t) => t.kind === message.kind && (message.kind !== 'order_delivered' || t.params.includes('reviewUrl') === (message.params.reviewUrl !== undefined)));
  if (template === undefined) throw new RangeError('no template for this message');
  const components: unknown[] = [{ type: 'body', parameters: template.params.map((key) => ({ type: 'text', text: message.params[key] ?? '' })) }];
  template.buttons.forEach((button, index) => components.push({ type: 'button', sub_type: 'quick_reply', index: String(index), parameters: [{ type: 'payload', payload: button.payload }] }));
  return {
    name: template.name,
    body: { messaging_product: 'whatsapp', recipient_type: 'individual', to: message.to.replace(/^\+/u, ''), type: 'template', template: { name: template.name, language: { code: message.locale }, components } },
  };
}

function sender(runtime: AppRuntime): MessageSender {
  return {
    async send(message): Promise<SendResult> {
      const { body } = bodyOf(message);
      const answer = await runtime.http.request({ method: 'POST', url: `${GRAPH}/${runtime.settings['phone_number_id'] ?? ''}/messages`, headers: bearer(runtime), json: body });
      const parsed = SENT.safeParse(answer.json);
      if (answer.ok && parsed.success) return { ok: true, messageId: parsed.data.messages[0]?.id ?? '' };
      // Too many requests and a provider that is unwell are tried again; a refusal of the request itself is not.
      const permanent = answer.status >= 400 && answer.status < 500 && answer.status !== 429 && answer.status !== 408;
      return { ok: false, permanent, code: `http_${answer.status}` };
    },
  };
}

const MESSAGE = z.looseObject({
  id: z.string().min(1).max(200),
  timestamp: z.string().max(20).optional(),
  type: z.string(),
  context: z.looseObject({ id: z.string().min(1).max(200) }).optional(),
  button: z.looseObject({ payload: z.string().max(100) }).optional(),
});
const STATUS = z.looseObject({ id: z.string().min(1).max(200), status: z.string(), timestamp: z.string().max(20).optional() });
const WEBHOOK = z.looseObject({
  object: z.literal('whatsapp_business_account'),
  entry: z.array(
    z.looseObject({
      changes: z.array(
        z.looseObject({ value: z.looseObject({ metadata: z.looseObject({ phone_number_id: z.string() }).optional(), messages: z.array(z.unknown()).optional(), statuses: z.array(z.unknown()).optional() }) }),
      ),
    }),
  ),
});

function timeOf(seconds: string | undefined): Date | undefined {
  return seconds !== undefined && /^[0-9]{1,12}$/u.test(seconds) ? new Date(Number(seconds) * 1000) : undefined;
}

function signed(secret: string, raw: RawInbound): boolean {
  const header = raw.headers['x-hub-signature-256'] ?? '';
  const wanted = `sha256=${createHmac('sha256', secret).update(raw.body).digest('hex')}`;
  const a = Buffer.from(header);
  const b = Buffer.from(wanted);
  return a.length === b.length && timingSafeEqual(a, b);
}

function read(runtime: AppRuntime, raw: RawInbound): readonly InboundMessage[] {
  const secret = runtime.secrets['app_secret'];
  if (secret === undefined || !signed(secret, raw)) throw new Error('bad signature');
  const webhook = WEBHOOK.parse(parseBody(raw.body));
  const found: InboundMessage[] = [];
  for (const change of webhook.entry.flatMap((e) => e.changes)) {
    const value = change.value;
    // A number of the same Meta app that is not this store's is not ours to read.
    if (value.metadata !== undefined && value.metadata.phone_number_id !== runtime.settings['phone_number_id']) continue;
    for (const one of value.messages ?? []) {
      const message = MESSAGE.safeParse(one);
      if (!message.success || message.data.type !== 'button' || message.data.context === undefined) continue;
      const pressed = message.data.button?.payload;
      if (pressed !== CONFIRM_PAYLOAD && pressed !== CANCEL_PAYLOAD) continue;
      found.push({ eventKey: message.data.id, occurredAt: timeOf(message.data.timestamp), payload: { type: 'reply', messageId: message.data.context.id, answer: pressed === CONFIRM_PAYLOAD ? 'confirmed' : 'declined' } });
    }
    for (const one of value.statuses ?? []) {
      const status = STATUS.safeParse(one);
      if (!status.success || !['sent', 'delivered', 'read', 'failed'].includes(status.data.status)) continue;
      found.push({ eventKey: `${status.data.id}:${status.data.status}`, occurredAt: timeOf(status.data.timestamp), payload: { type: 'status', messageId: status.data.id, status: status.data.status } });
    }
  }
  return found;
}

function challenge(runtime: AppRuntime, query: Readonly<Record<string, string>>): string | undefined {
  const token = verifyTokenOf(runtime);
  const given = query['hub.verify_token'];
  const challengeText = query['hub.challenge'];
  if (token === undefined || given === undefined || challengeText === undefined || query['hub.mode'] !== 'subscribe') return undefined;
  return sameSecret(given, token) && /^[A-Za-z0-9_-]{1,100}$/u.test(challengeText) ? challengeText : undefined;
}

export const whatsapp: NotificationApp = { manifest: WHATSAPP_MANIFEST, verify, sender, read, challenge };
