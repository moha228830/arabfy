// The shapes the shipping routes answer with (spec 18.7), as the panel reads them: the methods and areas of a zone, the pickup
// locations and their windows, the parcels of an order and its returns. Money is text of minor units. Statuses are plain words.
import './zod-setup.ts';
import { z } from 'zod';

const MONEY = z.string();

export const RateKind = z.enum(['fixed', 'weight', 'value']);
export type RateKind = z.infer<typeof RateKind>;

export const Method = z.object({
  id: z.string(),
  zoneId: z.string(),
  nameAr: z.string(),
  nameEn: z.string(),
  kind: z.string(),
  feeMinor: MONEY.nullable(),
  freeThresholdMinor: MONEY.nullable(),
  bands: z.array(z.object({ upTo: z.string().nullable(), feeMinor: MONEY })),
  active: z.boolean(),
  position: z.number(),
});
export type Method = z.infer<typeof Method>;

export const Area = z.object({ id: z.string(), zoneId: z.string(), country: z.string(), region: z.string(), city: z.string() });
export type Area = z.infer<typeof Area>;

export const Hours = z.object({ weekday: z.number(), opens: z.string(), closes: z.string() });
export type Hours = z.infer<typeof Hours>;

export const Location = z.object({
  id: z.string(),
  nameAr: z.string(),
  nameEn: z.string(),
  address: z.string(),
  phone: z.string(),
  active: z.boolean(),
  archived: z.boolean(),
  hours: z.array(Hours),
});
export type Location = z.infer<typeof Location>;

export const Slot = z.object({
  id: z.string(),
  kind: z.string(),
  locationId: z.string().nullable(),
  date: z.string(),
  starts: z.string(),
  ends: z.string(),
  capacity: z.number(),
  booked: z.number(),
  active: z.boolean(),
});
export type Slot = z.infer<typeof Slot>;

export const Shipment = z.object({
  id: z.string(),
  number: z.number(),
  status: z.string(),
  attempts: z.number(),
  cashCollected: z.boolean(),
  dueMinor: MONEY,
  courier: z.object({ name: z.string(), trackingNumber: z.string() }),
  carrierApp: z.string(),
  waybill: z.string(),
  labelUrl: z.string(),
  lines: z.array(z.object({ orderLineId: z.string(), quantity: z.number() })),
});
export type Shipment = z.infer<typeof Shipment>;

export const Delivery = z.object({
  mode: z.string(),
  method: z.object({ ar: z.string(), en: z.string() }),
  rateKind: z.string(),
  pickup: z.object({ locationId: z.string(), name: z.object({ ar: z.string(), en: z.string() }), address: z.string() }).nullable(),
  slot: z.object({ date: z.string(), starts: z.string(), ends: z.string() }).nullable(),
});
export type Delivery = z.infer<typeof Delivery>;

/** An order made before shipping existed (or a fixture of it) reads as plain delivery with no parcels listed. */
export const NO_DELIVERY: Delivery = { mode: 'delivery', method: { ar: '', en: '' }, rateKind: 'fixed', pickup: null, slot: null };

export const Return = z.object({
  id: z.string(),
  number: z.number(),
  status: z.string(),
  reason: z.string(),
  decisionNote: z.string(),
  refundShippingMinor: MONEY,
  refundId: z.string().nullable(),
  refundedMinor: MONEY,
  requestedAt: z.string(),
  decidedAt: z.string().nullable(),
  receivedAt: z.string().nullable(),
  lines: z.array(z.object({ orderLineId: z.string(), quantity: z.number(), receivedQuantity: z.number().nullable(), disposition: z.string().nullable(), refundMinor: MONEY })),
});
export type Return = z.infer<typeof Return>;

export interface MethodBody {
  readonly nameAr: string;
  readonly nameEn: string;
  readonly kind: RateKind;
  readonly feeMinor?: string | null;
  readonly freeThresholdMinor?: string | null;
  readonly bands?: readonly { readonly upTo: string | null; readonly feeMinor: string }[];
  readonly active: boolean;
}

export interface LocationBody {
  readonly nameAr: string;
  readonly nameEn: string;
  readonly address: string;
  readonly phone: string;
  readonly active: boolean;
  readonly hours: readonly Hours[];
}

export interface SlotsBody {
  readonly kind: 'delivery' | 'pickup';
  readonly locationId: string | null;
  readonly date: string;
  readonly days: number;
  readonly starts: string;
  readonly ends: string;
  readonly capacity: number;
}

export interface ParcelBody {
  readonly reason?: string;
  readonly courierName?: string;
  readonly trackingNumber?: string;
  readonly refundedToCustomer?: boolean;
}

export interface ReturnBody {
  readonly lines: readonly { readonly lineId: string; readonly quantity: number }[];
  readonly reason?: string;
  readonly refundShipping?: boolean;
}

export interface ReceiveBody {
  /** Where the refund goes when a gift card paid part of the order (spec 18.14). */
  readonly refundTo?: 'original' | 'gift_card';
  readonly lines: readonly { readonly lineId: string; readonly receivedQuantity: number; readonly disposition: 'restock' | 'write_off' }[];
}

/** What a carrier collected on delivery and has not paid yet, and the payments the merchant recorded (spec 18.7.1). */
export const OwedParcel = z.object({ shipmentId: z.string(), orderId: z.string(), orderNumber: z.number(), waybill: z.string(), collectedMinor: MONEY });
export const CarrierOwed = z.object({ carrierApp: z.string(), currency: z.string(), owedMinor: MONEY, parcels: z.array(OwedParcel) });
export const Settlement = z.object({ id: z.string(), carrierApp: z.string(), amountMinor: MONEY, currency: z.string(), settledOn: z.string(), reference: z.string(), parcelCount: z.number(), createdAt: z.string() });
export type Settlement = z.infer<typeof Settlement>;
export const CarrierSettlements = z.object({ carriers: z.array(CarrierOwed), settlements: z.array(Settlement) });
export type CarrierSettlements = z.infer<typeof CarrierSettlements>;
export type CarrierOwed = z.infer<typeof CarrierOwed>;

export interface SettlementBody {
  readonly carrierApp: string;
  readonly amountMinor: string;
  readonly settledOn: string;
  readonly reference?: string;
  readonly shipmentIds: readonly string[];
}
