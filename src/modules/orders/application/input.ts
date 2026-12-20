// The checks a checkout request passes before the transaction opens. Whatever the
// shopper typed is cleaned or refused here; what reaches the database is already
// the shape its CHECK constraints expect.
import { AppError } from '../../../kernel/errors.ts';
import type { CurrencyCode } from '../../../kernel/money/currencies.ts';
import { normalizePhoneFor } from '../../../kernel/phone.ts';
import { isChannel, type AddressInput, type Channel, type CustomerInput, type Language } from '../domain/types.ts';
import type { RequestedLine } from './checkout.ts';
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

export function cleanAddress(address: AddressInput): Required<AddressInput> {
  const city = clean(address.city);
  const line1 = clean(address.line1);
  const line2 = clean(address.line2);
  const notes = clean(address.notes);
  if (city === '' || line1 === '' || city.length > 120 || line1.length > 300 || line2.length > 300 || notes.length > 1000) throw invalid('orders.address_invalid');
  return { city, line1, line2, notes };
}

/** The same variant named twice is one line of the sum; each quantity is a whole number of one or more. */
export function mergeLines(lines: readonly RequestedLine[]): readonly RequestedLine[] {
  if (lines.length === 0 || lines.length > MAX_LINES) throw invalid('orders.lines_invalid');
  const sums = new Map<string, number>();
  for (const line of lines) {
    if (!Number.isSafeInteger(line.quantity) || line.quantity < 1 || !isUuid(line.variantId)) throw invalid('orders.lines_invalid');
    const id = line.variantId.toLowerCase();
    sums.set(id, (sums.get(id) ?? 0) + line.quantity);
  }
  return [...sums].toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([variantId, quantity]) => ({ variantId, quantity }));
}
