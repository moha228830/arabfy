// What the shipping forms send (spec 18.7): a method with its bands, a pickup location with its hours, a run of windows, a split of a
// parcel, a return and what came back of it. Each turns what was typed into the body the route wants, or says which field is wrong.
// The server checks every rule again; these checks only save a round trip for the plain mistakes.
import type { Hours, LocationBody, MethodBody, RateKind, ReceiveBody, ReturnBody, SlotsBody } from '../api/shipping-schemas.ts';
import type { MessageKey } from './i18n.ts';
import { normaliseNumber } from './money.ts';
import { priceOf, type Made } from './sales-forms.ts';

const NAME_MAX = 100;
const BAND_MAX = 50;

export interface BandRow {
  readonly upTo: string;
  readonly fee: string;
}

export interface MethodForm {
  readonly nameAr: string;
  readonly nameEn: string;
  readonly kind: RateKind;
  readonly fee: string;
  readonly freeThreshold: string;
  readonly bands: readonly BandRow[];
  readonly active: boolean;
}

export const EMPTY_METHOD: MethodForm = { nameAr: '', nameEn: '', kind: 'fixed', fee: '', freeThreshold: '', bands: [{ upTo: '', fee: '' }], active: true };

type MethodErrors = 'name' | 'fee' | 'freeThreshold' | 'bands';

/** A weight limit is a whole number of grams; a value limit is a price of the store's currency. Empty is «and above» and only the last row may be empty. */
function limitOf(text: string, kind: RateKind, currency: string): string | undefined {
  if (kind === 'weight') {
    const normal = normaliseNumber(text.trim());
    return /^[1-9]\d{0,8}$/u.test(normal) ? normal : undefined;
  }
  return priceOf(text, currency);
}

export function methodBody(form: MethodForm, currency: string): Made<MethodBody, MethodErrors> {
  const errors: Partial<Record<MethodErrors, MessageKey>> = {};
  const nameAr = form.nameAr.trim();
  const nameEn = form.nameEn.trim();
  if ((nameAr === '' && nameEn === '') || nameAr.length > NAME_MAX || nameEn.length > NAME_MAX) errors.name = 'shp.err.name';
  const base = { nameAr, nameEn, kind: form.kind, active: form.active };
  if (form.kind === 'fixed') {
    const fee = priceOf(form.fee, currency);
    if (fee === undefined) errors.fee = 'shp.err.fee';
    const threshold = form.freeThreshold.trim() === '' ? null : priceOf(form.freeThreshold, currency);
    if (threshold === undefined) errors.freeThreshold = 'shp.err.threshold';
    if (Object.keys(errors).length > 0 || fee === undefined || threshold === undefined) return { ok: false, errors };
    return { ok: true, body: { ...base, feeMinor: fee, freeThresholdMinor: threshold } };
  }
  const rows = form.bands;
  const bands: { upTo: string | null; feeMinor: string }[] = [];
  let previous = -1n;
  if (rows.length === 0 || rows.length > BAND_MAX) errors.bands = 'shp.err.bands';
  rows.forEach((row, index) => {
    const fee = priceOf(row.fee, currency);
    const last = index === rows.length - 1;
    const open = row.upTo.trim() === '';
    const upTo = open ? null : limitOf(row.upTo, form.kind, currency);
    if (fee === undefined || upTo === undefined || (open && !last)) {
      errors.bands = 'shp.err.band';
      return;
    }
    if (upTo !== null) {
      if (BigInt(upTo) <= previous) errors.bands = 'shp.err.rising';
      previous = BigInt(upTo);
    }
    bands.push({ upTo, feeMinor: fee });
  });
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, body: { ...base, bands } };
}

export const WEEKDAYS = [0, 1, 2, 3, 4, 5, 6] as const;

export interface DayHours {
  readonly open: boolean;
  readonly opens: string;
  readonly closes: string;
}

export interface LocationForm {
  readonly nameAr: string;
  readonly nameEn: string;
  readonly address: string;
  readonly phone: string;
  readonly active: boolean;
  readonly days: readonly DayHours[];
}

export const CLOSED_DAY: DayHours = { open: false, opens: '09:00', closes: '17:00' };
export const EMPTY_LOCATION: LocationForm = { nameAr: '', nameEn: '', address: '', phone: '', active: true, days: WEEKDAYS.map(() => CLOSED_DAY) };

export function daysOf(hours: readonly Hours[]): readonly DayHours[] {
  return WEEKDAYS.map((weekday) => {
    const found = hours.find((h) => h.weekday === weekday);
    return found === undefined ? CLOSED_DAY : { open: true, opens: found.opens.slice(0, 5), closes: found.closes.slice(0, 5) };
  });
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/u;

export function locationBody(form: LocationForm): Made<LocationBody, 'name' | 'hours'> {
  const errors: Partial<Record<'name' | 'hours', MessageKey>> = {};
  const nameAr = form.nameAr.trim();
  const nameEn = form.nameEn.trim();
  if ((nameAr === '' && nameEn === '') || nameAr.length > NAME_MAX || nameEn.length > NAME_MAX) errors.name = 'shp.err.name';
  const hours: Hours[] = [];
  form.days.forEach((day, weekday) => {
    if (!day.open) return;
    if (!TIME.test(day.opens) || !TIME.test(day.closes) || day.opens >= day.closes) errors.hours = 'shp.err.hours';
    else hours.push({ weekday, opens: day.opens, closes: day.closes });
  });
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, body: { nameAr, nameEn, address: form.address.trim(), phone: form.phone.trim(), active: form.active, hours } };
}

export interface SlotsForm {
  readonly kind: 'delivery' | 'pickup';
  readonly locationId: string;
  readonly date: string;
  readonly days: string;
  readonly starts: string;
  readonly ends: string;
  readonly capacity: string;
}

export const EMPTY_SLOTS: SlotsForm = { kind: 'delivery', locationId: '', date: '', days: '1', starts: '10:00', ends: '12:00', capacity: '5' };

const whole = (text: string, min: number, max: number): number | undefined => {
  const normal = normaliseNumber(text.trim());
  if (!/^\d{1,5}$/u.test(normal)) return undefined;
  const value = Number(normal);
  return value >= min && value <= max ? value : undefined;
};

export function slotsBody(form: SlotsForm): Made<SlotsBody, 'date' | 'window' | 'capacity' | 'days' | 'location'> {
  const errors: Partial<Record<'date' | 'window' | 'capacity' | 'days' | 'location', MessageKey>> = {};
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(form.date)) errors.date = 'shp.err.date';
  if (!TIME.test(form.starts) || !TIME.test(form.ends) || form.starts >= form.ends) errors.window = 'shp.err.window';
  const capacity = whole(form.capacity, 1, 1000);
  if (capacity === undefined) errors.capacity = 'shp.err.capacity';
  const days = whole(form.days, 1, 60);
  if (days === undefined) errors.days = 'shp.err.days';
  if (form.kind === 'pickup' && form.locationId === '') errors.location = 'shp.err.location';
  if (Object.keys(errors).length > 0 || capacity === undefined || days === undefined) return { ok: false, errors };
  return { ok: true, body: { kind: form.kind, locationId: form.kind === 'pickup' ? form.locationId : null, date: form.date, days, starts: form.starts, ends: form.ends, capacity } };
}

/** The parts of a parcel to split off: the lines with a quantity typed, each at most what the parcel holds. */
export function splitParts(typed: Readonly<Record<string, string>>, held: Readonly<Record<string, number>>): { readonly ok: true; readonly parts: readonly { readonly orderLineId: string; readonly quantity: number }[] } | { readonly ok: false; readonly error: MessageKey } {
  const parts: { orderLineId: string; quantity: number }[] = [];
  for (const [lineId, text] of Object.entries(typed)) {
    if (text.trim() === '') continue;
    const quantity = whole(text, 1, held[lineId] ?? 0);
    if (quantity === undefined) return { ok: false, error: 'shp.err.split.quantity' };
    parts.push({ orderLineId: lineId, quantity });
  }
  if (parts.length === 0) return { ok: false, error: 'shp.err.split.none' };
  const keepsSomething = Object.entries(held).some(([lineId, quantity]) => quantity > (parts.find((p) => p.orderLineId === lineId)?.quantity ?? 0));
  return keepsSomething ? { ok: true, parts } : { ok: false, error: 'shp.err.split.all' };
}

export function returnBody(typed: Readonly<Record<string, string>>, delivered: Readonly<Record<string, number>>, reason: string, refundShipping: boolean): { readonly ok: true; readonly body: ReturnBody } | { readonly ok: false; readonly error: MessageKey } {
  const lines: { lineId: string; quantity: number }[] = [];
  for (const [lineId, text] of Object.entries(typed)) {
    if (text.trim() === '') continue;
    const quantity = whole(text, 1, delivered[lineId] ?? 0);
    if (quantity === undefined) return { ok: false, error: 'rtn.err.quantity' };
    lines.push({ lineId, quantity });
  }
  if (lines.length === 0) return { ok: false, error: 'rtn.err.none' };
  return { ok: true, body: { lines, ...(reason.trim() === '' ? {} : { reason: reason.trim() }), ...(refundShipping ? { refundShipping: true } : {}) } };
}

export function receiveBody(typed: Readonly<Record<string, { readonly quantity: string; readonly disposition: 'restock' | 'write_off' }>>, asked: Readonly<Record<string, number>>): { readonly ok: true; readonly body: ReceiveBody } | { readonly ok: false; readonly error: MessageKey } {
  const lines: { lineId: string; receivedQuantity: number; disposition: 'restock' | 'write_off' }[] = [];
  for (const [lineId, max] of Object.entries(asked)) {
    const row = typed[lineId];
    const received = row === undefined ? undefined : row.quantity.trim() === '' ? 0 : whole(row.quantity, 0, max);
    if (row === undefined || received === undefined) return { ok: false, error: 'rtn.err.received' };
    lines.push({ lineId, receivedQuantity: received, disposition: row.disposition });
  }
  return { ok: true, body: { lines } };
}
