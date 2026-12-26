// What a merchant types for a segment of customers (spec 18.6), made into the rule /v1 takes, or refused in their
// own words first. Every condition left empty is not sent; the server holds the same rules and checks again.
import type { SegmentBody, SegmentRules } from '../api/customers-api.ts';
import type { MessageKey } from './i18n.ts';
import { digitsOf, minorToMajor, normaliseNumber } from './money.ts';
import { endOfDay, priceOf, type Made } from './sales-forms.ts';

export interface SegmentForm {
  readonly name: string;
  readonly ordersMin: string;
  readonly ordersMax: string;
  readonly spentMin: string;
  readonly spentMax: string;
  readonly lastBefore: string;
  readonly lastAfter: string;
  readonly tag: string;
  readonly city: string;
}
export type SegmentField = keyof SegmentForm;

export const EMPTY_SEGMENT: SegmentForm = { name: '', ordersMin: '', ordersMax: '', spentMin: '', spentMax: '', lastBefore: '', lastAfter: '', tag: '', city: '' };

const MAX_ORDERS = 1_000_000;

function countOf(text: string): number | undefined {
  const normal = normaliseNumber(text.trim());
  if (!/^\d+$/u.test(normal)) return undefined;
  const n = Number(normal);
  return n <= MAX_ORDERS ? n : undefined;
}

export function segmentBody(form: SegmentForm, currency: string): Made<SegmentBody, SegmentField> {
  const errors: Partial<Record<SegmentField, MessageKey>> = {};
  const rules: { -readonly [K in keyof SegmentRules]: SegmentRules[K] } = {};
  if (form.name.trim() === '') errors.name = 'segments.err.name';
  for (const field of ['ordersMin', 'ordersMax'] as const) {
    if (form[field].trim() === '') continue;
    const n = countOf(form[field]);
    if (n === undefined) errors[field] = 'segments.err.number';
    else rules[field] = n;
  }
  for (const [field, key] of [['spentMin', 'spentMinMinor'], ['spentMax', 'spentMaxMinor']] as const) {
    if (form[field].trim() === '') continue;
    const minor = priceOf(form[field], currency);
    if (minor === undefined) errors[field] = 'segments.err.amount';
    else rules[key] = minor;
  }
  for (const [field, key] of [['lastBefore', 'lastOrderBefore'], ['lastAfter', 'lastOrderAfter']] as const) {
    const day = form[field].trim();
    if (day === '') continue;
    if (endOfDay(day) === undefined) errors[field] = 'segments.err.day';
    else rules[key] = `${day}T00:00:00.000Z`;
  }
  if (form.tag.trim() !== '') rules.tag = form.tag.trim();
  if (form.city.trim() !== '') rules.city = form.city.trim();
  if (rules.ordersMin !== undefined && rules.ordersMax !== undefined && rules.ordersMin > rules.ordersMax) errors.ordersMax = 'segments.err.number';
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, body: { name: form.name.trim(), rules } };
}

/** The form of a stored segment: what the merchant would have typed. */
export function formOfSegment(name: string, rules: SegmentRules, currency: string): SegmentForm {
  const digits = digitsOf(currency);
  return {
    name,
    ordersMin: rules.ordersMin === undefined ? '' : String(rules.ordersMin),
    ordersMax: rules.ordersMax === undefined ? '' : String(rules.ordersMax),
    spentMin: rules.spentMinMinor === undefined ? '' : minorToMajor(rules.spentMinMinor, digits),
    spentMax: rules.spentMaxMinor === undefined ? '' : minorToMajor(rules.spentMaxMinor, digits),
    lastBefore: rules.lastOrderBefore?.slice(0, 10) ?? '',
    lastAfter: rules.lastOrderAfter?.slice(0, 10) ?? '',
    tag: rules.tag ?? '',
    city: rules.city ?? '',
  };
}
