// Bosta (Egypt, pounds), from its public developer documentation (docs.bosta.co).
//
// How a parcel goes:
//   create    POST /deliveries?apiVersion=1, type 10 (a delivery), `cod` in pounds (at most 30000), the address by city and district
//             name, our parcel reference as `businessReference`. Bosta documents no uniqueness for that reference, so the app ASKS
//             for it first and answers the delivery it finds. The answer holds `_id` and `trackingNumber`; the tracking number is
//             the waybill.
//   label     POST /deliveries/mass-awb with the tracking number: a base64 PDF, handed over as a file (`label`).
//   cancel    terminate the delivery; Bosta allows it only to a key of full access, which the field's help says.
//   status    the delivery read by its tracking number: its state is mapped to a fact (45 delivered, 46 returned, 47 exception,
//             41 out for delivery, 21 24 30 picked up). The states that are no fact (10 20 48 49 60 100 101 103 105) say nothing.
//   notice    Bosta POSTs a notification on every change of state and SIGNS NOTHING. Each delivery we create carries our store's own
//             secret as a custom header (`webhookCustomHeaders`); a notification is accepted only with that header (constant time) and
//             then the state is read from Bosta itself: the body is a hint, never a source. A forged body can deliver nothing.
// The lookup by reference, the read by tracking number and the termination are listed only in Bosta's API reference; the paths below
// are the app's assumption of them and are the first thing a live trial checks (spec 18.7.1).
import { z } from 'zod';
import type { AppManifest, AppRuntime, VerifyOutcome } from '../../modules/apps/index.ts';
import type { CancelResult, Carrier, CarrierParcel, CarrierWaybill, TrackingEvent, TrackingFact, TrackingNotification } from '../../modules/orders/index.ts';
import { dateOf, parseBody, sameSecret } from '../common.ts';
import { decimalOf, headerOf, itemsText, namesOf, secretOf, settingOf } from '../shipping-common.ts';
import type { ShippingApp } from '../types.ts';

export const BOSTA_HOSTS = { live: 'app.bosta.co', test: 'stg-app.bosta.co' } as const;
/** The header the store's own secret travels in, on every delivery we create and on every notification Bosta sends for it. */
export const BOSTA_SECRET_HEADER = 'x-arabfy-webhook';
const MAX_COD_MINOR = 3_000_000n;

export const BOSTA_MANIFEST: AppManifest = {
  id: 'bosta',
  kind: 'shipping',
  name: { ar: 'بوسطة', en: 'Bosta' },
  description: {
    ar: 'أنشئ بوليصة شحن لطلباتك في مصر عند بوسطة واطبع الملصق وتابع الشحنة وحصّل النقد عند الاستلام. يذهب المال مباشرة إلى حسابك عند بوسطة.',
    en: 'Make a Bosta waybill for your orders in Egypt, print the label, follow the parcel and collect cash on delivery. The money goes straight to your own Bosta account.',
  },
  fields: [
    {
      key: 'api_key',
      label: { ar: 'مفتاح الـ API', en: 'API key' },
      secret: true,
      required: true,
      maxLength: 200,
      pattern: '^[A-Za-z0-9_\\-.]{16,200}$',
      help: { ar: 'من حسابك عند بوسطة: الإعدادات ثم التكامل. إلغاء البوليصة يحتاج مفتاحًا بصلاحية كاملة.', en: 'In your Bosta account: Settings, Integrations. Cancelling a waybill needs a key with full access.' },
    },
    {
      key: 'webhook_secret',
      label: { ar: 'سرّ الإشعارات', en: 'Webhook secret' },
      secret: true,
      required: true,
      maxLength: 100,
      pattern: '^[A-Za-z0-9_\\-]{16,100}$',
      help: { ar: 'اخترع أنت نصًا طويلًا عشوائيًا. نرسله مع كل شحنة ولا تقبل إشعارات بوسطة إلا به، لأنها لا تُوقَّع.', en: 'Make up a long random text. We send it with every parcel and accept Bosta’s notifications only with it, because they are not signed.' },
    },
    {
      key: 'business_location_id',
      label: { ar: 'معرّف موقع النشاط (الاستلام)', en: 'Business location id (pickup)' },
      secret: false,
      required: true,
      maxLength: 60,
      pattern: '^[A-Za-z0-9_\\-]{3,60}$',
      help: { ar: 'من بوسطة: مواقع النشاط، موقع استلام الشحنات منك', en: 'In Bosta: Business locations, the place parcels are collected from' },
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
  events: ['delivery.state'],
  plans: ['starter', 'growth', 'scale'],
  countries: ['EG'],
  currencies: ['EGP'],
  hosts: [BOSTA_HOSTS.live, BOSTA_HOSTS.test],
  push: true,
};

const CREATED = z.looseObject({ _id: z.string().min(1), trackingNumber: z.union([z.string(), z.number()]) });
const FOUND = z.looseObject({ deliveries: z.array(z.looseObject({ _id: z.string(), trackingNumber: z.union([z.string(), z.number()]) })) });
const DELIVERY = z.looseObject({
  _id: z.string(),
  trackingNumber: z.union([z.string(), z.number()]),
  state: z.union([z.number(), z.looseObject({ code: z.number() })]),
  cod: z.number().optional(),
});
const LABEL = z.looseObject({ data: z.string().min(8) });
const WEBHOOK = z.looseObject({ trackingNumber: z.union([z.string(), z.number()]), state: z.number(), timeStamp: z.number().optional() });

/** The fact a state of a delivery stands for; the states that are no fact (a request, a route, a termination, a loss) have none. */
function factOf(state: number, cod: number): readonly TrackingFact[] {
  if (state === 21 || state === 24 || state === 30) return ['picked_up'];
  if (state === 41) return ['out_for_delivery'];
  if (state === 45) return cod > 0 ? ['delivered', 'cash_collected'] : ['delivered'];
  if (state === 46) return ['returned'];
  if (state === 47) return ['failed'];
  return [];
}

interface Read {
  readonly id: string;
  readonly tracking: string;
  readonly state: number;
  readonly cod: number;
}

function carrierOf(runtime: AppRuntime): Carrier {
  const base = (): string => {
    const environment = runtime.settings['environment'];
    if (environment !== 'test' && environment !== 'live') throw new Error('bosta is not set up');
    return `https://${environment === 'test' ? BOSTA_HOSTS.test : BOSTA_HOSTS.live}/api/v2`;
  };
  const headers = (): Record<string, string> => ({ authorization: secretOf(runtime, 'api_key') });

  async function read(tracking: string): Promise<Read | undefined> {
    if (!/^[0-9A-Za-z]{3,40}$/u.test(tracking)) return undefined;
    const answer = await runtime.http.request({ method: 'GET', url: `${base()}/deliveries/${tracking}`, headers: headers() });
    if (answer.status >= 500 || answer.status === 401 || answer.status === 403) throw new Error('bosta did not answer');
    const parsed = DELIVERY.safeParse(answer.json);
    if (!answer.ok || !parsed.success) return undefined;
    const { _id, trackingNumber, state, cod } = parsed.data;
    return { id: _id, tracking: String(trackingNumber), state: typeof state === 'number' ? state : state.code, cod: cod ?? 0 };
  }

  const waybillOf = (tracking: string): CarrierWaybill => ({ waybill: tracking, trackingNumber: tracking, courierName: 'Bosta', labelUrl: '' });

  async function existing(reference: string): Promise<string | undefined> {
    const answer = await runtime.http.request({ method: 'GET', url: `${base()}/deliveries?businessReference=${encodeURIComponent(reference)}&limit=1`, headers: headers() });
    if (answer.status >= 500 || answer.status === 401 || answer.status === 403) throw new Error('bosta did not answer');
    const parsed = FOUND.safeParse(answer.json);
    const first = answer.ok && parsed.success ? parsed.data.deliveries[0] : undefined;
    return first === undefined ? undefined : String(first.trackingNumber);
  }

  return {
    async createShipment(parcel: CarrierParcel): Promise<CarrierWaybill> {
      if (parcel.currency !== 'EGP') throw new Error('bosta takes pounds only');
      if (parcel.cashMinor < 0n || parcel.cashMinor > MAX_COD_MINOR) throw new Error('bosta takes at most 30000 pounds of cash');
      const secret = secretOf(runtime, 'webhook_secret');
      const location = settingOf(runtime, 'business_location_id');
      const found = await existing(parcel.reference);
      if (found !== undefined) return waybillOf(found);
      const { first, last } = namesOf(parcel.recipient.name);
      const { city, line1, line2 } = parcel.recipient;
      const quantity = parcel.items.reduce((sum, i) => sum + i.quantity, 0);
      const answer = await runtime.http.request({
        method: 'POST',
        url: `${base()}/deliveries?apiVersion=1`,
        headers: headers(),
        json: {
          type: 10,
          specs: { packageType: parcel.weightGrams > 15_000 ? 'LARGE' : parcel.weightGrams > 5000 ? 'MEDIUM' : 'SMALL', packageDetails: { description: itemsText(parcel), itemsCount: Math.max(quantity, 1) } },
          cod: decimalOf(parcel.cashMinor, 'EGP'),
          dropOffAddress: { city, districtName: line2 === '' ? city : line2, firstLine: line1.length > 5 ? line1 : `${line1} ${city} ${String(parcel.orderNumber)}`, secondLine: line2 },
          receiver: { firstName: first, lastName: last, phone: parcel.recipient.phone },
          businessReference: parcel.reference,
          businessLocationId: location,
          notes: parcel.recipient.notes,
          webhookUrl: runtime.notifyUrl,
          webhookCustomHeaders: { [BOSTA_SECRET_HEADER]: secret },
        },
      });
      const made = CREATED.safeParse(answer.json);
      if (answer.status >= 500 || !answer.ok || !made.success) throw new Error('bosta could not make the delivery');
      return waybillOf(String(made.data.trackingNumber));
    },

    async cancel(_storeId: string, waybill: string): Promise<CancelResult> {
      const delivery = await read(waybill);
      if (delivery === undefined) return { kind: 'refused', reason: 'unknown_waybill' };
      if (delivery.state === 48 || delivery.state === 49) return { kind: 'cancelled' };
      if (delivery.state >= 21) return { kind: 'refused', reason: 'already_moving' };
      const answer = await runtime.http.request({ method: 'DELETE', url: `${base()}/deliveries/business/${delivery.id}`, headers: headers() });
      if (answer.status >= 500) throw new Error('bosta did not answer');
      if (answer.status === 401 || answer.status === 403) return { kind: 'refused', reason: 'key_cannot_terminate' };
      return answer.ok ? { kind: 'cancelled' } : { kind: 'refused', reason: 'refused' };
    },

    async status(_storeId: string, waybill: string): Promise<readonly TrackingFact[]> {
      const delivery = await read(waybill);
      return delivery === undefined ? [] : factOf(delivery.state, delivery.cod);
    },

    async parseTracking(notification: TrackingNotification): Promise<TrackingEvent | undefined> {
      const given = headerOf(notification.headers, BOSTA_SECRET_HEADER);
      const secret = runtime.secrets['webhook_secret'];
      // Nothing is read, nothing is asked of Bosta, before the store's own secret has been seen.
      if (given === undefined || given === '' || secret === undefined || secret === '' || !sameSecret(given, secret)) throw new Error('not the store’s secret');
      const body = WEBHOOK.safeParse(parseBody(notification.body));
      if (!body.success || factOf(body.data.state, 1).length === 0) return undefined;
      const tracking = String(body.data.trackingNumber);
      // The body is a hint. Bosta says what the state is, and a state it does not stand behind reports nothing.
      const delivery = await read(tracking);
      if (delivery === undefined || delivery.tracking !== tracking || delivery.state !== body.data.state) return undefined;
      const facts = factOf(delivery.state, delivery.cod);
      const fact = facts.at(-1);
      if (fact === undefined) return undefined;
      const stamp = body.data.timeStamp;
      return { eventId: `${tracking}:${String(delivery.state)}:${stamp === undefined ? '' : String(stamp)}`, waybill: tracking, fact, occurredAt: stamp === undefined ? undefined : dateOf(new Date(stamp).toISOString()) };
    },

    async label(_storeId: string, waybill: string) {
      if (!/^[0-9A-Za-z]{3,40}$/u.test(waybill)) return undefined;
      const answer = await runtime.http.request({ method: 'POST', url: `${base()}/deliveries/mass-awb`, headers: headers(), json: { trackingNumbers: waybill, requestedAwbType: 'A6', lang: 'ar' } });
      if (answer.status >= 500) throw new Error('bosta did not answer');
      const parsed = LABEL.safeParse(answer.json);
      if (!answer.ok || !parsed.success) return undefined;
      return { contentType: 'application/pdf' as const, bytes: new Uint8Array(Buffer.from(parsed.data.data, 'base64')) };
    },
  };
}

export const bosta: ShippingApp = {
  manifest: BOSTA_MANIFEST,
  create: carrierOf,

  async verify(runtime: AppRuntime): Promise<VerifyOutcome> {
    const key = runtime.secrets['api_key'];
    const environment = runtime.settings['environment'];
    if (key === undefined || key === '' || (environment !== 'test' && environment !== 'live')) return { ok: false, reason: 'rejected' };
    try {
      // Asking for the label of a delivery that is not there moves nothing: a good key gets a refusal of the number, a wrong one 401.
      const answer = await runtime.http.request({
        method: 'POST',
        url: `https://${environment === 'test' ? BOSTA_HOSTS.test : BOSTA_HOSTS.live}/api/v2/deliveries/mass-awb`,
        headers: { authorization: key },
        json: { trackingNumbers: '0', requestedAwbType: 'A6', lang: 'en' },
      });
      if (answer.status === 401 || answer.status === 403) return { ok: false, reason: 'rejected' };
      return answer.status >= 500 ? { ok: false, reason: 'unreachable' } : { ok: true };
    } catch {
      return { ok: false, reason: 'unreachable' };
    }
  },
};
