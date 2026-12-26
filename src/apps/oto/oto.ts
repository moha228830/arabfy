// OTO (Saudi Arabia, riyals), from its public developer documentation (docs.tryoto.com). OTO is an aggregator: the merchant chooses the
// carrier inside OTO once (the `deliveryOptionId` setting); choosing one per order at checkout is not in this app.
//
// How a parcel goes:
//   token     the merchant's refresh token (a key) is exchanged at POST /rest/v2/refreshToken for an access token that lives an hour.
//             The app asks for a new one for EACH use of the carrier and keeps none (the base keeps nothing between uses).
//   create    asks orderStatus for our parcel reference first (the reference is OTO's order id, so one reference is one order), then
//             POST /createOrder with `createShipment: true`. The shipment is made AFTER the answer: the app asks /print/{orderId}
//             a few times, briefly, and answers what it has. A waybill with no tracking number and no label is PENDING; `waybillOf`
//             completes it when the base asks again (the refresh button, or the background sweep).
//   label     `printAWBURL` of /print.
//   cancel    POST /cancelShipment; OTO refuses it once the shipment was picked up.
//   status    POST /orderStatus, mapped to facts.
//   notice    the `orderStatus` webhook carries `signature`, base64 HMAC-SHA256 of `orderId:status:timestamp` under the secret key
//             the merchant gave when registering it. A bad signature, or a timestamp older (or later) than five minutes, is refused;
//             a duplicate is harmless, the one inbound entry keeps one row for one event key.
import { createHmac } from 'node:crypto';
import { z } from 'zod';
import type { AppManifest, AppRuntime, VerifyOutcome } from '../../modules/apps/index.ts';
import type { CancelResult, Carrier, CarrierParcel, CarrierWaybill, TrackingEvent, TrackingFact, TrackingNotification } from '../../modules/orders/index.ts';
import { parseBody, sameSecret } from '../common.ts';
import { MS_PER_MINUTE, decimalOf, secretOf, settingOf } from '../shipping-common.ts';
import type { ShippingApp } from '../types.ts';

export const OTO_HOSTS = { live: 'api.tryoto.com', test: 'staging-api.tryoto.com' } as const;
const MAX_AGE_MS = 5 * MS_PER_MINUTE;
/** How long to wait between the short questions about a shipment OTO is still making. */
const PRINT_WAITS_MS: readonly number[] = [0, 300, 600];

export const OTO_MANIFEST: AppManifest = {
  id: 'oto',
  kind: 'shipping',
  name: { ar: 'أوتو', en: 'OTO' },
  description: {
    ar: 'اشحن طلباتك في السعودية عبر أوتو: يختار حسابك عندهم شركة التوصيل، وننشئ البوليصة ونطبع الملصق ونتابع الشحنة. يذهب المال مباشرة إلى حسابك عند أوتو.',
    en: 'Ship your orders in Saudi Arabia through OTO: your OTO account chooses the delivery company, and we make the waybill, print the label and follow the parcel. The money goes straight to your own OTO account.',
  },
  fields: [
    {
      key: 'refresh_token',
      label: { ar: 'رمز التحديث', en: 'Refresh token' },
      secret: true,
      required: true,
      maxLength: 500,
      pattern: '^[A-Za-z0-9_\\-.~+/=]{16,500}$',
      help: { ar: 'من لوحة أوتو: الإعدادات ثم التكامل ثم رمز التحديث', en: 'In the OTO dashboard: Settings, Integrations, the refresh token' },
    },
    {
      key: 'webhook_secret',
      label: { ar: 'سرّ الإشعارات', en: 'Webhook secret' },
      secret: true,
      required: true,
      maxLength: 200,
      pattern: '^[A-Za-z0-9_\\-+=/.]{8,200}$',
      help: { ar: 'السرّ الذي كتبته أنت عند تسجيل الويب هوك عند أوتو بنوع orderStatus', en: 'The secret you wrote when you registered the orderStatus webhook with OTO' },
    },
    {
      key: 'delivery_option_id',
      label: { ar: 'معرّف خيار التوصيل', en: 'Delivery option id' },
      secret: false,
      required: true,
      maxLength: 20,
      pattern: '^[0-9]{1,20}$',
      help: { ar: 'من أوتو: خيارات التوصيل، رقم شركة التوصيل التي اخترتها', en: 'In OTO: delivery options, the number of the delivery company you chose' },
    },
    {
      key: 'pickup_location_code',
      label: { ar: 'رمز موقع الاستلام', en: 'Pickup location code' },
      secret: false,
      required: false,
      maxLength: 60,
      pattern: '^[A-Za-z0-9_\\-]{1,60}$',
      help: { ar: 'من أوتو: مواقع الاستلام، رمز موقع مستودعك', en: 'In OTO: pickup locations, the code of your warehouse' },
    },
    {
      key: 'environment',
      label: { ar: 'البيئة (test أو live)', en: 'Environment (test or live)' },
      secret: false,
      required: true,
      maxLength: 4,
      pattern: '^(test|live)$',
      help: { ar: 'اكتب test للتجربة أو live للشحن الحقيقي', en: 'Write test to try it, or live for real shipping' },
    },
  ],
  events: ['orderStatus'],
  plans: ['starter', 'growth', 'scale'],
  countries: ['SA'],
  currencies: ['SAR'],
  hosts: [OTO_HOSTS.live, OTO_HOSTS.test],
  push: true,
};

const TOKEN = z.looseObject({ access_token: z.string().min(1) });
const STATUS = z.looseObject({ success: z.boolean().optional(), status: z.string().optional(), trackingNumber: z.union([z.string(), z.number()]).nullish() });
const PRINT = z.looseObject({
  success: z.boolean().optional(),
  printAWBURL: z.string().nullish(),
  trackingNumber: z.union([z.string(), z.number()]).nullish(),
  dcTrackingNumber: z.union([z.string(), z.number()]).nullish(),
  deliveryCompany: z.string().nullish(),
});
const WEBHOOK = z.looseObject({ orderId: z.union([z.string(), z.number()]), status: z.string(), timestamp: z.number().int(), signature: z.string().min(1) });
const MOVING: readonly string[] = ['pickedUp', 'inTransit', 'outForDelivery', 'undeliveredAttempt', 'delivered', 'returned', 'lostOrDamaged'];

function factOf(status: string): TrackingFact | undefined {
  if (status === 'pickedUp' || status === 'inTransit') return 'picked_up';
  if (status === 'outForDelivery') return 'out_for_delivery';
  if (status === 'undeliveredAttempt') return 'failed';
  if (status === 'delivered') return 'delivered';
  if (status === 'returned') return 'returned';
  return undefined;
}

const sleep = (ms: number): Promise<void> => (ms === 0 ? Promise.resolve() : new Promise((resolve) => setTimeout(resolve, ms)));

function carrierOf(runtime: AppRuntime): Carrier {
  const base = (): string => {
    const environment = runtime.settings['environment'];
    if (environment !== 'test' && environment !== 'live') throw new Error('oto is not set up');
    return `https://${environment === 'test' ? OTO_HOSTS.test : OTO_HOSTS.live}/rest/v2`;
  };

  /** One access token for one use of the carrier. */
  async function headers(): Promise<Record<string, string>> {
    const answer = await runtime.http.request({ method: 'POST', url: `${base()}/refreshToken`, json: { refresh_token: secretOf(runtime, 'refresh_token') } });
    if (answer.status >= 500) throw new Error('oto did not answer');
    const token = TOKEN.safeParse(answer.json);
    if (!answer.ok || !token.success) throw new Error('oto refused the refresh token');
    return { authorization: `Bearer ${token.data.access_token}` };
  }

  const down = (status: number): void => {
    if (status >= 500 || status === 401 || status === 403) throw new Error('oto did not answer');
  };

  async function statusOf(auth: Record<string, string>, orderId: string): Promise<{ readonly status: string; readonly tracking: string } | undefined> {
    const answer = await runtime.http.request({ method: 'POST', url: `${base()}/orderStatus`, headers: auth, json: { orderId } });
    down(answer.status);
    const parsed = STATUS.safeParse(answer.json);
    if (!answer.ok || !parsed.success || parsed.data.success === false || parsed.data.status === undefined) return undefined;
    return { status: parsed.data.status, tracking: parsed.data.trackingNumber === null || parsed.data.trackingNumber === undefined ? '' : String(parsed.data.trackingNumber) };
  }

  /** The waybill as it stands: complete once /print has the label and the tracking number, pending before. */
  async function waybillNow(auth: Record<string, string>, orderId: string, attempts: number): Promise<CarrierWaybill> {
    const pending: CarrierWaybill = { waybill: orderId, trackingNumber: '', courierName: 'OTO', labelUrl: '' };
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      await sleep(PRINT_WAITS_MS[attempt] ?? 0);
      const answer = await runtime.http.request({ method: 'GET', url: `${base()}/print/${encodeURIComponent(orderId)}`, headers: auth });
      down(answer.status);
      const parsed = PRINT.safeParse(answer.json);
      const url = parsed.success ? parsed.data.printAWBURL : undefined;
      const tracking = parsed.success ? (parsed.data.trackingNumber ?? parsed.data.dcTrackingNumber) : undefined;
      if (answer.ok && parsed.success && parsed.data.success !== false && typeof url === 'string' && url.startsWith('https://') && tracking !== null && tracking !== undefined && String(tracking) !== '') {
        const company = parsed.data.deliveryCompany;
        return { waybill: orderId, trackingNumber: String(tracking), courierName: typeof company === 'string' && company !== '' ? `OTO · ${company}` : 'OTO', labelUrl: url };
      }
    }
    return pending;
  }

  return {
    async createShipment(parcel: CarrierParcel): Promise<CarrierWaybill> {
      if (parcel.currency !== 'SAR') throw new Error('oto takes riyals only');
      const option = settingOf(runtime, 'delivery_option_id');
      const cash = decimalOf(parcel.cashMinor, 'SAR');
      const auth = await headers();
      if ((await statusOf(auth, parcel.reference)) === undefined) {
        const { city, line1, line2 } = parcel.recipient;
        const answer = await runtime.http.request({
          method: 'POST',
          url: `${base()}/createOrder`,
          headers: auth,
          json: {
            orderId: parcel.reference,
            customer: { name: parcel.recipient.name, mobile: parcel.recipient.phone, address: [line1, line2].filter((p) => p !== '').join(' - '), city, country: 'SA' },
            items: parcel.items.map((i) => ({ name: i.title, quantity: i.quantity })),
            amount: cash,
            amount_due: cash,
            currency: 'SAR',
            payment_method: parcel.cashMinor > 0n ? 'cod' : 'paid',
            packageCount: 1,
            packageWeight: Math.max(parcel.weightGrams, 100) / 1000,
            deliveryOptionId: option,
            createShipment: true,
            ...(runtime.settings['pickup_location_code'] === undefined || runtime.settings['pickup_location_code'] === '' ? {} : { pickupLocationCode: runtime.settings['pickup_location_code'] }),
            notes: parcel.recipient.notes,
          },
        });
        down(answer.status);
        const made = STATUS.safeParse(answer.json);
        if (!answer.ok || !made.success || made.data.success === false) throw new Error('oto could not make the order');
      }
      return waybillNow(auth, parcel.reference, PRINT_WAITS_MS.length);
    },

    async waybillOf(_storeId: string, waybill: string): Promise<CarrierWaybill | undefined> {
      const auth = await headers();
      return (await statusOf(auth, waybill)) === undefined ? undefined : waybillNow(auth, waybill, 1);
    },

    async cancel(_storeId: string, waybill: string): Promise<CancelResult> {
      const auth = await headers();
      const found = await statusOf(auth, waybill);
      if (found === undefined) return { kind: 'refused', reason: 'unknown_waybill' };
      if (found.status === 'shipmentCanceled') return { kind: 'cancelled' };
      if (MOVING.includes(found.status)) return { kind: 'refused', reason: 'already_moving' };
      const answer = await runtime.http.request({ method: 'POST', url: `${base()}/cancelShipment`, headers: auth, json: { orderId: waybill } });
      down(answer.status);
      const parsed = STATUS.safeParse(answer.json);
      return answer.ok && parsed.success && parsed.data.success !== false ? { kind: 'cancelled' } : { kind: 'refused', reason: 'refused' };
    },

    async status(_storeId: string, waybill: string): Promise<readonly TrackingFact[]> {
      const found = await statusOf(await headers(), waybill);
      const fact = found === undefined ? undefined : factOf(found.status);
      return fact === undefined ? [] : [fact];
    },

    parseTracking(notification: TrackingNotification): Promise<TrackingEvent | undefined> {
      const raw = parseBody(notification.body);
      if (typeof raw !== 'object' || raw === null) return Promise.resolve(undefined);
      const body = WEBHOOK.safeParse(raw);
      const secret = runtime.secrets['webhook_secret'];
      if (!body.success || secret === undefined || secret === '') return Promise.reject(new Error('not signed'));
      const { status, timestamp, signature } = body.data;
      const orderId = String(body.data.orderId);
      const wanted = createHmac('sha256', secret).update(`${orderId}:${status}:${String(timestamp)}`).digest('base64');
      if (!sameSecret(signature, wanted)) return Promise.reject(new Error('bad signature'));
      if (Math.abs(runtime.now().getTime() - timestamp) > MAX_AGE_MS) return Promise.reject(new Error('stale notification'));
      const fact = factOf(status);
      return Promise.resolve(fact === undefined ? undefined : { eventId: `${orderId}:${status}:${String(timestamp)}`, waybill: orderId, fact, occurredAt: new Date(timestamp) });
    },
  };
}

export const oto: ShippingApp = {
  manifest: OTO_MANIFEST,
  create: carrierOf,

  async verify(runtime: AppRuntime): Promise<VerifyOutcome> {
    const token = runtime.secrets['refresh_token'];
    const environment = runtime.settings['environment'];
    if (token === undefined || token === '' || (environment !== 'test' && environment !== 'live')) return { ok: false, reason: 'rejected' };
    try {
      // Exchanging the token moves nothing: a good one answers an access token, a wrong one a refusal.
      const answer = await runtime.http.request({ method: 'POST', url: `https://${environment === 'test' ? OTO_HOSTS.test : OTO_HOSTS.live}/rest/v2/refreshToken`, json: { refresh_token: token } });
      if (answer.status >= 500) return { ok: false, reason: 'unreachable' };
      return answer.ok && TOKEN.safeParse(answer.json).success ? { ok: true } : { ok: false, reason: 'rejected' };
    } catch {
      return { ok: false, reason: 'unreachable' };
    }
  },
};
