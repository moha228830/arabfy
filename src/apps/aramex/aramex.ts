// Aramex (Egypt and Saudi Arabia), from its own service description (the WSDL and XSD at ws.aramex.net; spec 18.7.1). Every call is a
// POST of a JSON body to /ShippingAPI.V2/<Service>/Service_1_0.svc/json/<Operation> with the merchant's own `ClientInfo` (login,
// account number, pin, entity, country), so the money of cash on delivery is Aramex's with the merchant, never ours.
//
//   create    CreateShipments: one shipment with our parcel reference as `Reference1`; cash on delivery is the `CODS` service and a
//             `CashOnDeliveryAmount` (Money: currency and value); the label is report 9201 as a URL. The service description names no
//             search by reference, but a tracking result carries the shipper's reference, so the app asks TrackShipments for the
//             reference first and answers the shipment it finds (an assumption a live trial checks).
//   status    TrackShipments: each `UpdateCode` is turned into a fact by the table in `codes.ts`; an unknown code says nothing.
//   cancel    REFUSED. The service has no operation that cancels a shipment: HoldShipments holds one with a comment and does not
//             undo it or its charge, CancelPickup cancels a pickup request. The merchant is told to call Aramex.
//   notice    there are none: Aramex has no webhook, so the base asks (the tracking sweep), and `parseTracking` reads nothing.
import { z } from 'zod';
import type { AppManifest, AppRuntime, VerifyOutcome } from '../../modules/apps/index.ts';
import type { CancelResult, Carrier, CarrierParcel, CarrierWaybill, TrackingEvent, TrackingFact } from '../../modules/orders/index.ts';
import { decimalOf, itemsText, secretOf, settingOf } from '../shipping-common.ts';
import type { ShippingApp } from '../types.ts';
import { ARAMEX_UPDATE_FACTS } from './codes.ts';

export { ARAMEX_UPDATE_FACTS } from './codes.ts';
export const ARAMEX_HOSTS = { live: 'ws.aramex.net', test: 'ws.dev.aramex.net' } as const;
const COUNTRY_OF_CURRENCY: Readonly<Record<string, string>> = { SAR: 'SA', EGP: 'EG' };

export const ARAMEX_MANIFEST: AppManifest = {
  id: 'aramex',
  kind: 'shipping',
  name: { ar: 'أرامكس', en: 'Aramex' },
  description: {
    ar: 'أنشئ بوليصة أرامكس لطلباتك في مصر والسعودية، مع الدفع عند الاستلام، واطبع الملصق. أرامكس لا ترسل إشعارات فنسألها نحن عن شحناتك كل بضع دقائق. لا يمكن إلغاء الشحنة من هنا.',
    en: 'Make an Aramex waybill for your orders in Egypt and Saudi Arabia, with cash on delivery, and print the label. Aramex sends no notifications, so we ask it about your parcels every few minutes. A shipment cannot be cancelled from here.',
  },
  fields: [
    { key: 'username', label: { ar: 'اسم المستخدم', en: 'User name' }, secret: true, required: true, maxLength: 200, help: { ar: 'اسم دخول واجهة أرامكس البرمجية، يعطيه لك مندوب أرامكس', en: 'The login of Aramex’s API, given to you by your Aramex representative' } },
    { key: 'password', label: { ar: 'كلمة المرور', en: 'Password' }, secret: true, required: true, maxLength: 200 },
    { key: 'account_number', label: { ar: 'رقم الحساب', en: 'Account number' }, secret: true, required: true, maxLength: 40, pattern: '^[0-9]{3,40}$' },
    { key: 'account_pin', label: { ar: 'الرقم السري للحساب', en: 'Account pin' }, secret: true, required: true, maxLength: 40, pattern: '^[0-9]{3,40}$' },
    { key: 'account_entity', label: { ar: 'كيان الحساب (ثلاثة أحرف)', en: 'Account entity (three letters)' }, secret: false, required: true, maxLength: 3, pattern: '^[A-Z]{3}$', help: { ar: 'مثل RUH أو CAI، من بيانات حسابك عند أرامكس', en: 'Such as RUH or CAI, from your Aramex account details' } },
    { key: 'account_country_code', label: { ar: 'دولة الحساب (EG أو SA)', en: 'Account country (EG or SA)' }, secret: false, required: true, maxLength: 2, pattern: '^(EG|SA)$' },
    { key: 'sender_name', label: { ar: 'اسم المرسِل', en: 'Sender name' }, secret: false, required: true, maxLength: 120 },
    { key: 'sender_phone', label: { ar: 'جوال المرسِل', en: 'Sender phone' }, secret: false, required: true, maxLength: 20, pattern: '^\\+?[0-9]{8,15}$' },
    { key: 'sender_city', label: { ar: 'مدينة المرسِل', en: 'Sender city' }, secret: false, required: true, maxLength: 80 },
    { key: 'sender_address', label: { ar: 'عنوان المرسِل (موقع الاستلام)', en: 'Sender address (pickup location)' }, secret: false, required: true, maxLength: 200 },
    { key: 'product_type', label: { ar: 'نوع المنتج (اختياري، الافتراضي OND)', en: 'Product type (optional, OND by default)' }, secret: false, required: false, maxLength: 3, pattern: '^[A-Z]{3}$', help: { ar: 'حسب عقدك مع أرامكس للتوصيل داخل الدولة', en: 'As in your contract with Aramex for delivery inside the country' } },
    { key: 'environment', label: { ar: 'البيئة (test أو live)', en: 'Environment (test or live)' }, secret: false, required: true, maxLength: 4, pattern: '^(test|live)$', help: { ar: 'اكتب test للتجربة أو live للشحن الحقيقي', en: 'Write test to try it, or live for real shipping' } },
  ],
  events: [],
  plans: ['starter', 'growth', 'scale'],
  countries: ['EG', 'SA'],
  currencies: ['EGP', 'SAR'],
  hosts: [ARAMEX_HOSTS.live, ARAMEX_HOSTS.test],
  push: false,
};

const CREATED = z.looseObject({
  HasErrors: z.boolean().optional(),
  Shipments: z.array(z.looseObject({ ID: z.string(), HasErrors: z.boolean().optional(), ShipmentLabel: z.looseObject({ LabelURL: z.string().nullish() }).nullish() })).default([]),
});
const LABEL = z.looseObject({ HasErrors: z.boolean().optional(), ShipmentLabel: z.looseObject({ LabelURL: z.string().nullish() }).nullish() });
const UPDATE = z.looseObject({ WaybillNumber: z.string(), UpdateCode: z.string(), UpdateDateTime: z.string().optional(), ShipperReference1: z.string().nullish() });
const TRACKED = z.looseObject({
  HasErrors: z.boolean().optional(),
  TrackingResults: z.array(z.looseObject({ Key: z.string(), Value: z.array(UPDATE).nullish() })).nullish(),
  NonExistingWaybills: z.array(z.string()).nullish(),
});

/** WCF writes a date as `/Date(milliseconds+0000)/`. */
const wcfDate = (at: Date): string => `/Date(${String(at.getTime())}+0000)/`;
const millisOf = (text: string | undefined): number => Number(/\/Date\((-?\d+)/u.exec(text ?? '')?.[1] ?? 0);
const safeLabel = (url: string | null | undefined): string => (typeof url === 'string' && url.startsWith('https://') ? url : '');

function carrierOf(runtime: AppRuntime): Carrier {
  const host = (): string => {
    const environment = runtime.settings['environment'];
    if (environment !== 'test' && environment !== 'live') throw new Error('aramex is not set up');
    return environment === 'test' ? ARAMEX_HOSTS.test : ARAMEX_HOSTS.live;
  };
  const country = (): string => settingOf(runtime, 'account_country_code');
  const clientInfo = (): Record<string, string> => ({
    UserName: secretOf(runtime, 'username'),
    Password: secretOf(runtime, 'password'),
    Version: 'v1.0',
    AccountNumber: secretOf(runtime, 'account_number'),
    AccountPin: secretOf(runtime, 'account_pin'),
    AccountEntity: settingOf(runtime, 'account_entity'),
    AccountCountryCode: country(),
  });

  async function call(service: 'Shipping' | 'Tracking', operation: string, body: Record<string, unknown>): Promise<unknown> {
    const answer = await runtime.http.request({ method: 'POST', url: `https://${host()}/ShippingAPI.V2/${service}/Service_1_0.svc/json/${operation}`, json: { ClientInfo: clientInfo(), ...body } });
    if (answer.status >= 500 || answer.status === 401 || answer.status === 403) throw new Error('aramex did not answer');
    return answer.ok ? answer.json : undefined;
  }

  async function track(keys: readonly string[], all: boolean): Promise<z.infer<typeof TRACKED> | undefined> {
    const parsed = TRACKED.safeParse(await call('Tracking', 'TrackShipments', { Transaction: { Reference1: '', Reference2: '', Reference3: '', Reference4: '', Reference5: '' }, Shipments: keys, GetLastTrackingUpdateOnly: !all }));
    return parsed.success && parsed.data.HasErrors !== true ? parsed.data : undefined;
  }

  async function labelOf(waybill: string): Promise<string> {
    const parsed = LABEL.safeParse(await call('Shipping', 'PrintLabel', { ShipmentNumber: waybill, ProductGroup: 'DOM', OriginEntity: settingOf(runtime, 'account_entity'), LabelInfo: { ReportID: 9201, ReportType: 'URL' } }));
    return parsed.success && parsed.data.HasErrors !== true ? safeLabel(parsed.data.ShipmentLabel?.LabelURL) : '';
  }

  const waybillOf = (waybill: string, labelUrl: string): CarrierWaybill => ({ waybill, trackingNumber: waybill, courierName: 'Aramex', labelUrl });

  return {
    async createShipment(parcel: CarrierParcel): Promise<CarrierWaybill> {
      const code = country();
      if (COUNTRY_OF_CURRENCY[parcel.currency] !== code) throw new Error('aramex serves the account’s own country only');
      const sender = { name: settingOf(runtime, 'sender_name'), phone: settingOf(runtime, 'sender_phone'), city: settingOf(runtime, 'sender_city'), address: settingOf(runtime, 'sender_address') };
      const reference = parcel.reference;
      const tracked = await track([reference], false);
      const found = tracked?.TrackingResults?.flatMap((r) => r.Value ?? []).find((u) => u.ShipperReference1 === reference);
      if (found !== undefined) return waybillOf(found.WaybillNumber, await labelOf(found.WaybillNumber));
      const cash = decimalOf(parcel.cashMinor, parcel.currency);
      const kilos = Math.max(parcel.weightGrams, 100) / 1000;
      const created = CREATED.safeParse(
        await call('Shipping', 'CreateShipments', {
          Transaction: { Reference1: reference, Reference2: '', Reference3: '', Reference4: '', Reference5: '' },
          LabelInfo: { ReportID: 9201, ReportType: 'URL' },
          Shipments: [
            {
              Reference1: reference,
              Shipper: { Reference1: '', AccountNumber: secretOf(runtime, 'account_number'), PartyAddress: { Line1: sender.address, City: sender.city, CountryCode: code }, Contact: { PersonName: sender.name, PhoneNumber1: sender.phone, PhoneNumber2: sender.phone, CellPhone: sender.phone, Type: '' } },
              Consignee: {
                Reference1: String(parcel.orderNumber),
                PartyAddress: { Line1: parcel.recipient.line1, Line2: parcel.recipient.line2, City: parcel.recipient.city, CountryCode: code },
                Contact: { PersonName: parcel.recipient.name, PhoneNumber1: parcel.recipient.phone, PhoneNumber2: parcel.recipient.phone, CellPhone: parcel.recipient.phone, Type: '' },
              },
              ShippingDateTime: wcfDate(runtime.now()),
              Comments: parcel.recipient.notes,
              Details: {
                Dimensions: null,
                ActualWeight: { Unit: 'KG', Value: kilos },
                ChargeableWeight: { Unit: 'KG', Value: kilos },
                DescriptionOfGoods: itemsText(parcel),
                GoodsOriginCountry: code,
                NumberOfPieces: 1,
                ProductGroup: 'DOM',
                ProductType: runtime.settings['product_type'] === undefined || runtime.settings['product_type'] === '' ? 'OND' : runtime.settings['product_type'],
                PaymentType: 'P',
                PaymentOptions: '',
                Services: parcel.cashMinor > 0n ? 'CODS' : '',
                CashOnDeliveryAmount: { CurrencyCode: parcel.currency, Value: cash },
              },
            },
          ],
        }),
      );
      const made = created.success && created.data.HasErrors !== true ? created.data.Shipments[0] : undefined;
      if (made === undefined || made.HasErrors === true || made.ID === '') throw new Error('aramex could not make the shipment');
      return waybillOf(made.ID, safeLabel(made.ShipmentLabel?.LabelURL));
    },

    cancel(): Promise<CancelResult> {
      return Promise.resolve({ kind: 'refused', reason: 'aramex_has_no_cancel' });
    },

    async status(_storeId: string, waybill: string): Promise<readonly TrackingFact[]> {
      const updates = (await track([waybill], true))?.TrackingResults?.flatMap((r) => r.Value ?? []) ?? [];
      const facts: TrackingFact[] = [];
      for (const update of updates.toSorted((a, b) => millisOf(a.UpdateDateTime) - millisOf(b.UpdateDateTime))) {
        const fact = Object.hasOwn(ARAMEX_UPDATE_FACTS, update.UpdateCode) ? ARAMEX_UPDATE_FACTS[update.UpdateCode] : undefined;
        if (fact !== undefined && !facts.includes(fact)) facts.push(fact);
      }
      return facts;
    },

    // Aramex sends nothing, so nothing that arrives at the entrance is read as its word.
    parseTracking(): Promise<TrackingEvent | undefined> {
      return Promise.resolve(undefined);
    },
  };
}

export const aramex: ShippingApp = {
  manifest: ARAMEX_MANIFEST,
  create: carrierOf,

  async verify(runtime: AppRuntime): Promise<VerifyOutcome> {
    const environment = runtime.settings['environment'];
    if (environment !== 'test' && environment !== 'live') return { ok: false, reason: 'rejected' };
    try {
      const answer = await runtime.http.request({
        method: 'POST',
        url: `https://${environment === 'test' ? ARAMEX_HOSTS.test : ARAMEX_HOSTS.live}/ShippingAPI.V2/Tracking/Service_1_0.svc/json/TrackShipments`,
        json: {
          ClientInfo: {
            UserName: runtime.secrets['username'] ?? '',
            Password: runtime.secrets['password'] ?? '',
            Version: 'v1.0',
            AccountNumber: runtime.secrets['account_number'] ?? '',
            AccountPin: runtime.secrets['account_pin'] ?? '',
            AccountEntity: runtime.settings['account_entity'] ?? '',
            AccountCountryCode: runtime.settings['account_country_code'] ?? '',
          },
          Transaction: { Reference1: '' },
          Shipments: ['0'],
          GetLastTrackingUpdateOnly: true,
        },
      });
      if (answer.status >= 500) return { ok: false, reason: 'unreachable' };
      // Asking after a waybill that is not there moves nothing. A good login hears that it is not there; a wrong one hears a refusal.
      const parsed = TRACKED.safeParse(answer.json);
      return answer.ok && parsed.success && (parsed.data.NonExistingWaybills ?? []).includes('0') && parsed.data.HasErrors !== true ? { ok: true } : { ok: false, reason: 'rejected' };
    } catch {
      return { ok: false, reason: 'unreachable' };
    }
  },
};

