// The checks a checkout request passes before the transaction opens. Whatever the
// shopper typed is cleaned or refused here; what reaches the database is already
// the shape its CHECK constraints expect.
import { AppError } from '../../../kernel/errors.ts';
import type { CurrencyCode } from '../../../kernel/money/currencies.ts';
import { normalizePhoneFor } from '../../../kernel/phone.ts';
import { isChannel, type AddressInput, type Channel, type CustomerInput, type Language } from '../domain/types.ts';
import type { QuoteRequest, RequestedLine } from './checkout.ts';
import { isUuid } from './context.ts';

export const MAX_LINES = 100;

function invalid(code: string, details?: Record<string, unknown>): AppError {
  return new AppError('invalid', code, details === undefined ? {} : { details });
}

function clean(text: string | undefined): string {
  return (text ?? '').trim();
}

export function requireChannel(value: string): Channel {
  if (!isChannel(value)) throw invalid('orders.channel_invalid');
  return value;
}

export function requireLanguage(value: string): Language {
  if (value !== 'ar' && value !== 'en') throw invalid('orders.language_invalid');
  return value;
}

export function requireKey(session: string, key: string): void {
  if (session.length < 1 || session.length > 200 || key.length < 1 || key.length > 255) throw invalid('orders.key_invalid');
}

export function requireIp(ip: string): string {
  const value = clean(ip);
  if (value.length < 3 || value.length > 64) throw invalid('orders.ip_invalid');
  return value;
}

export interface CleanCustomer {
  readonly name: string;
  readonly phone: string;
  readonly email: string;
}

export function cleanCustomer(customer: CustomerInput, currency: CurrencyCode): CleanCustomer {
  const name = clean(customer.name);
  if (name === '' || name.length > 120) throw invalid('orders.name_invalid');
  const phone = normalizePhoneFor(customer.phone, currency);
  if (phone === null) throw invalid('orders.phone_invalid');
  const email = clean(customer.email);
  if (email.length > 254 || (email !== '' && !/^[^\s@]+@[^\s@]+$/u.test(email))) throw invalid('orders.email_invalid');
  return { name, phone, email };
}

/** The zone (or the address that finds it, or a pickup location), the method and the slot, as ids: what the hold checks against the store follows. */
export function requireDelivery(request: QuoteRequest): void {
  if (request.pickup !== undefined) {
    if (!isUuid(request.pickup.locationId)) throw invalid('orders.pickup_invalid');
  } else if (request.zoneId === '' && request.address !== undefined) {
    if ([request.address.country, request.address.region, request.address.city].some((v) => (v ?? '').length > 120)) throw invalid('orders.address_invalid');
  } else if (!isUuid(request.zoneId)) throw invalid('orders.zone_invalid');
  if (request.methodId !== undefined && request.methodId !== '' && !isUuid(request.methodId)) throw invalid('orders.method_invalid');
  if (request.slotId !== undefined && !isUuid(request.slotId)) throw invalid('orders.slot_invalid');
}

export function cleanAddress(address: AddressInput): Required<AddressInput> {
  const city = clean(address.city);
  const line1 = clean(address.line1);
  const line2 = clean(address.line2);
  const notes = clean(address.notes);
  if (city === '' || line1 === '' || city.length > 120 || line1.length > 300 || line2.length > 300 || notes.length > 1000) throw invalid('orders.address_invalid');
  return { city, line1, line2, notes };
}

/** The option ids of a line as a set: lower case, once each, in one order. */
function idsOf(line: RequestedLine): readonly string[] {
  return [...new Set((line.addonOptionIds ?? []).map((id) => id.toLowerCase()))].toSorted();
}

/**
 * The same variant with the same add-ons and note named twice is one line of the sum; each quantity is a whole number of one or more.
 * The same variant with other add-ons or another note is another line (spec 18.5).
 */
export function mergeLines(lines: readonly RequestedLine[]): readonly RequestedLine[] {
  if (lines.length === 0 || lines.length > MAX_LINES) throw invalid('orders.lines_invalid');
  const sums = new Map<string, { variantId: string; ids: readonly string[]; note: string; quantity: number; ceiling: number | undefined }>();
  for (const line of lines) {
    if (!Number.isSafeInteger(line.quantity) || line.quantity < 1 || !isUuid(line.variantId)) throw invalid('orders.lines_invalid');
    const variantId = line.variantId.toLowerCase();
    const ids = idsOf(line);
    const note = (line.note ?? '').trim();
    if (ids.some((id) => !isUuid(id)) || note.length > 1000) throw invalid('orders.lines_invalid');
    const key = `${variantId}|${ids.join(',')}|${note}`;
    const there = sums.get(key);
    const ceiling = there?.ceiling === undefined ? line.ceiling : Math.max(there.ceiling, line.ceiling ?? 0);
    sums.set(key, { variantId, ids, note, quantity: (there?.quantity ?? 0) + line.quantity, ceiling });
  }
  return [...sums.entries()]
    .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, l]) => ({ variantId: l.variantId, quantity: l.quantity, ...(l.ids.length === 0 ? {} : { addonOptionIds: l.ids }), ...(l.note === '' ? {} : { note: l.note }), ...(l.ceiling === undefined ? {} : { ceiling: l.ceiling }) }));
}
