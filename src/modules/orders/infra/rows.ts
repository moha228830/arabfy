// Database rows read back as the module's typed values. A value the database should
// never hold (an unknown status) is an internal error, never a guess.
import { z } from 'zod';
import { AppError } from '../../../kernel/errors.ts';
import { FULFILMENT_STATUSES, ORDER_STATUSES, PAYMENT_STATUSES, type FulfilmentStatus, type OrderStatus, type PaymentStatus } from '../domain/machines.ts';
import { PAYMENT_METHOD_IDS } from '../domain/payment-methods.ts';
import { isChannel, type Channel, type DeliveryView, type Language, type OrderLineAddon, type OrderLineView, type OrderTaxView, type OrderSummary, type OrderView, type PaymentMethod, type ShipmentView, type PlacedOrder, type ReturnOutcome } from '../domain/types.ts';

function unreadable(what: string): AppError {
  return new AppError('internal', 'orders.unreadable_row', { details: { what } });
}

export function pick<T extends string>(list: readonly T[], value: string, what: string): T {
  const found = list.find((item) => item === value);
  if (found === undefined) throw unreadable(what);
  return found;
}

export const orderStatus = (v: string): OrderStatus => pick(ORDER_STATUSES, v, 'status');
export const fulfilmentStatus = (v: string): FulfilmentStatus => pick(FULFILMENT_STATUSES, v, 'fulfilment_status');
export const paymentStatus = (v: string): PaymentStatus => pick(PAYMENT_STATUSES, v, 'payment_status');
export const paymentMethod = (v: string): PaymentMethod => pick(PAYMENT_METHOD_IDS, v, 'payment_method');
export const language = (v: string): Language => pick(['ar', 'en'] as const, v, 'language');
export function channel(v: string): Channel {
  if (!isChannel(v)) throw unreadable('channel');
  return v;
}

export interface OrderRow {
  readonly id: string;
  readonly number: string;
  readonly channel: string;
  readonly traffic_source: string | null;
  readonly utm_source: string | null;
  readonly utm_medium: string | null;
  readonly utm_campaign: string | null;
  readonly status: string;
  readonly fulfilment_status: string;
  readonly payment_status: string;
  readonly payment_method: string;
  readonly delivery_attempts: number;
  readonly currency: string;
  readonly subtotal_minor: string;
  readonly discount_minor: string;
  readonly delivery_minor: string;
  readonly cod_fee_minor: string;
  readonly total_minor: string;
  readonly tax_registered: boolean;
  readonly tax_rate: string;
  readonly tax_inclusive: boolean;
  readonly tax_minor: string;
  readonly tax_added_minor: string;
  readonly tax_lines_minor: string;
  readonly tax_delivery_minor: string;
  readonly tax_cod_fee_minor: string;
  readonly tax_country: string;
  readonly tax_number: string;
  readonly seller_name_ar: string;
  readonly seller_name_en: string;
  readonly seller_address_ar: string;
  readonly seller_address_en: string;
  readonly zone_id: string | null;
  readonly zone_name_ar: string;
  readonly zone_name_en: string;
  readonly zone_fee_minor: string | null;
  readonly delivery_method_name_ar: string;
  readonly delivery_method_name_en: string;
  readonly delivery_rate_kind: string;
  readonly fulfilment_mode: string;
  readonly pickup_location_id: string | null;
  readonly pickup_name_ar: string;
  readonly pickup_name_en: string;
  readonly pickup_address: string;
  readonly slot_date: string | null;
  readonly slot_starts: string | null;
  readonly slot_ends: string | null;
  readonly payment_method_name_ar: string;
  readonly payment_method_name_en: string;
  readonly coupon_id: string | null;
  readonly phone: string;
  readonly contact_name: string;
  readonly contact_email: string;
  readonly language: string;
  readonly courier_name: string;
  readonly courier_tracking: string;
  readonly confirm_deadline: Date;
  readonly confirmed_at: Date | null;
  readonly completed_at: Date | null;
  readonly refund_minor: string | null;
  readonly refunded_at: Date | null;
  readonly restocked: boolean;
  readonly version: number;
  readonly created_at: Date;
  readonly updated_at: Date;
  readonly city: string;
  readonly line1: string;
  readonly line2: string;
  readonly notes: string;
  readonly phone_returns: number;
}

export interface LineRow {
  readonly id: string;
  readonly variant_id: string;
  readonly product_id: string;
  readonly quantity: number;
  readonly unit_price_minor: string;
  readonly line_total_minor: string;
  readonly title_ar: string;
  readonly title_en: string;
  readonly variant_title_ar: string;
  readonly variant_title_en: string;
  readonly sku: string | null;
  readonly addons: unknown;
  readonly note: string;
  readonly unit_ar: string;
  readonly unit_en: string;
  readonly discount_share_minor: string;
  readonly taxable_minor: string;
  readonly line_tax_minor: string;
  readonly tax_exempt: boolean;
}

/** The copy of the add-ons an order line keeps (migration 0071), read defensively: a row of an older shape has none. */
export function addonsOf(value: unknown): readonly OrderLineAddon[] {
  if (!Array.isArray(value)) return [];
  return value.map((item: unknown) => {
    const text = (key: string): string => {
      const v: unknown = typeof item === 'object' && item !== null ? Reflect.get(item, key) : undefined;
      return typeof v === 'string' || typeof v === 'number' ? String(v) : '';
    };
    return { groupNameAr: text('group_ar'), groupNameEn: text('group_en'), nameAr: text('name_ar'), nameEn: text('name_en'), deltaMinor: text('delta_minor') };
  });
}

export function lineOf(row: LineRow, registered = false): OrderLineView {
  const addons = addonsOf(row.addons);
  return {
    id: row.id,
    variantId: row.variant_id,
    productId: row.product_id,
    quantity: row.quantity,
    unitPriceMinor: row.unit_price_minor,
    lineTotalMinor: row.line_total_minor,
    titleAr: row.title_ar,
    titleEn: row.title_en,
    variantTitleAr: row.variant_title_ar,
    variantTitleEn: row.variant_title_en,
    sku: row.sku,
    ...(addons.length === 0 ? {} : { addons }),
    ...(row.note === '' ? {} : { note: row.note }),
    ...(row.unit_ar === '' && row.unit_en === '' ? {} : { unitAr: row.unit_ar, unitEn: row.unit_en }),
    ...(registered ? { tax: { discountShareMinor: row.discount_share_minor, taxableMinor: row.taxable_minor, taxMinor: row.line_tax_minor, exempt: row.tax_exempt } } : {}),
  };
}

export interface ReturnRow {
  readonly kind: string;
  readonly restocked: boolean;
  readonly refund_minor: string;
  readonly reason: string;
  readonly created_at: Date;
}

function returnOf(row: ReturnRow | undefined): ReturnOutcome | null {
  if (row === undefined) return null;
  return { kind: pick(['undelivered', 'after_delivery'] as const, row.kind, 'return_kind'), restocked: row.restocked, refundMinor: row.refund_minor, reason: row.reason, at: row.created_at };
}

const RATE_KINDS: readonly DeliveryView['rateKind'][] = ['fixed', 'weight', 'value', 'pickup'];

export function deliveryOf(row: Pick<OrderRow, 'delivery_rate_kind' | 'fulfilment_mode' | 'delivery_method_name_ar' | 'delivery_method_name_en' | 'pickup_location_id' | 'pickup_name_ar' | 'pickup_name_en' | 'pickup_address' | 'slot_date' | 'slot_starts' | 'slot_ends'>): DeliveryView {
  const rateKind = RATE_KINDS.find((k) => k === row.delivery_rate_kind) ?? 'fixed';
  return {
    mode: row.fulfilment_mode === 'pickup' ? 'pickup' : 'delivery',
    method: { ar: row.delivery_method_name_ar, en: row.delivery_method_name_en },
    rateKind,
    pickup: row.pickup_location_id === null ? null : { locationId: row.pickup_location_id, name: { ar: row.pickup_name_ar, en: row.pickup_name_en }, address: row.pickup_address },
    slot: row.slot_date === null || row.slot_starts === null || row.slot_ends === null ? null : { date: row.slot_date, starts: row.slot_starts, ends: row.slot_ends },
  };
}

function taxOf(row: OrderRow): OrderTaxView {
  return {
    rate: row.tax_rate,
    inclusive: row.tax_inclusive,
    taxMinor: row.tax_minor,
    addedMinor: row.tax_added_minor,
    linesMinor: row.tax_lines_minor,
    deliveryMinor: row.tax_delivery_minor,
    codFeeMinor: row.tax_cod_fee_minor,
    country: row.tax_country,
    taxNumber: row.tax_number,
    seller: { nameAr: row.seller_name_ar, nameEn: row.seller_name_en, addressAr: row.seller_address_ar, addressEn: row.seller_address_en },
  };
}

export function orderOf(row: OrderRow, lines: readonly LineRow[], returned: ReturnRow | undefined, shipments: readonly ShipmentView[]): OrderView {
  return {
    id: row.id,
    number: Number(row.number),
    channel: channel(row.channel),
    ...(row.traffic_source === null ? {} : { traffic: { source: row.traffic_source, utmSource: row.utm_source ?? '', utmMedium: row.utm_medium ?? '', utmCampaign: row.utm_campaign ?? '' } }),
    status: orderStatus(row.status),
    fulfilmentStatus: fulfilmentStatus(row.fulfilment_status),
    paymentStatus: paymentStatus(row.payment_status),
    paymentMethod: paymentMethod(row.payment_method),
    deliveryAttempts: row.delivery_attempts,
    currency: row.currency,
    subtotalMinor: row.subtotal_minor,
    discountMinor: row.discount_minor,
    deliveryMinor: row.delivery_minor,
    codFeeMinor: row.cod_fee_minor,
    totalMinor: row.total_minor,
    ...(row.tax_registered ? { tax: taxOf(row) } : {}),
    zoneId: row.zone_id,
    zoneName: { ar: row.zone_name_ar, en: row.zone_name_en },
    zoneFeeMinor: row.zone_fee_minor,
    delivery: deliveryOf(row),
    paymentMethodName: { ar: row.payment_method_name_ar, en: row.payment_method_name_en },
    couponId: row.coupon_id,
    customer: { name: row.contact_name, phone: row.phone, email: row.contact_email },
    language: language(row.language),
    address: { city: row.city, line1: row.line1, line2: row.line2, notes: row.notes },
    courier: { name: row.courier_name, trackingNumber: row.courier_tracking },
    lines: lines.map((l) => lineOf(l, row.tax_registered)),
    shipments,
    confirmDeadline: row.confirm_deadline,
    confirmedAt: row.confirmed_at,
    completedAt: row.completed_at,
    refund: row.refund_minor === null || row.refunded_at === null ? null : { amountMinor: row.refund_minor, at: row.refunded_at },
    restocked: row.restocked,
    returnOutcome: returnOf(returned),
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    phoneReturns: row.phone_returns,
  };
}

export interface SummaryRow {
  readonly id: string;
  readonly number: string;
  readonly status: string;
  readonly fulfilment_status: string;
  readonly payment_status: string;
  readonly payment_method: string;
  readonly currency: string;
  readonly total_minor: string;
  readonly contact_name: string;
  readonly phone: string;
  readonly item_count: string;
  readonly overdue: boolean;
  readonly created_at: Date;
  /** The same instant to the microsecond, as text: the list's cursor must not lose what a JavaScript date drops. */
  readonly cursor_at: string;
}

export function summaryOf(row: SummaryRow): OrderSummary {
  return {
    id: row.id,
    number: Number(row.number),
    status: orderStatus(row.status),
    fulfilmentStatus: fulfilmentStatus(row.fulfilment_status),
    paymentStatus: paymentStatus(row.payment_status),
    paymentMethod: paymentMethod(row.payment_method),
    currency: row.currency,
    totalMinor: row.total_minor,
    customerName: row.contact_name,
    phone: row.phone,
    itemCount: Number(row.item_count),
    overdue: row.overdue,
    createdAt: row.created_at,
  };
}

/** The answer stored under an idempotency key, read back and checked: it is replayed to a caller as it was. */
const STORED_RESPONSE = z.object({
  orderId: z.string(),
  number: z.number(),
  trackingToken: z.string(),
  status: z.string(),
  fulfilmentStatus: z.string(),
  paymentStatus: z.string(),
  paymentMethod: z.string(),
  currency: z.string(),
  totalMinor: z.string(),
  paymentInstructions: z.string().nullable(),
});

export function placedOf(value: unknown): PlacedOrder {
  const parsed = STORED_RESPONSE.safeParse(value);
  if (!parsed.success) throw unreadable('response');
  const r = parsed.data;
  return {
    orderId: r.orderId,
    number: r.number,
    trackingToken: r.trackingToken,
    status: orderStatus(r.status),
    fulfilmentStatus: fulfilmentStatus(r.fulfilmentStatus),
    paymentStatus: paymentStatus(r.paymentStatus),
    paymentMethod: paymentMethod(r.paymentMethod),
    currency: r.currency,
    totalMinor: r.totalMinor,
    paymentInstructions: r.paymentInstructions,
  };
}
