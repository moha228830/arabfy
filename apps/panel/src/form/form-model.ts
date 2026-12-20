// CNT-1 in the panel: the form of a content type is drawn from the description the API sends (spec 9.4,
// "no code per type"), and what the form holds is turned back into the plain values the API takes.
// This file is the pure part: empty values, reading an entry back into the form, checking what a person
// typed, and writing the payload. What a person types is text (a price as 12.50, a number in Arabic
// digits), so every field's value is held as typed and only converted on the way out.
import type { FormDescription, FormField, ItemType, Validation, Widget } from '../api/schemas.ts';
import { majorToMinor, minorToMajor, normaliseNumber } from '../lib/money.ts';
import { assertNever } from '../lib/never.ts';

export type UiValue =
  | { readonly kind: 'bilingual'; readonly ar: string; readonly en: string }
  | { readonly kind: 'text'; readonly value: string }
  | { readonly kind: 'bool'; readonly value: boolean }
  | { readonly kind: 'image'; readonly src: string; readonly altAr: string; readonly altEn: string; readonly width: number; readonly height: number }
  | { readonly kind: 'list'; readonly items: readonly UiValue[] };

export type FormValues = Readonly<Record<string, UiValue>>;

export type FieldErrorCode = 'required' | 'too_long' | 'not_a_number' | 'not_money' | 'not_a_date' | 'not_a_url' | 'not_an_id' | 'too_many_items';
/** Keyed by the field key, or `key.index` for an item of a list. */
export type FormErrors = Readonly<Record<string, FieldErrorCode>>;

export interface FormContext {
  /** Digits after the decimal mark in the store's currency: how a typed price becomes the smallest unit. */
  readonly digits: number;
}

/** What a control needs to know about one field, or about the items of a list. */
export interface ControlSpec {
  readonly widget: Widget;
  readonly validation: Validation;
  readonly required: boolean;
  readonly item?: { readonly type: ItemType; readonly widget: Widget; readonly validation: Validation };
}

export const specOf = (field: FormField): ControlSpec => ({ widget: field.widget, validation: field.validation, required: field.required, ...(field.item === undefined ? {} : { item: field.item }) });

export const itemSpecOf = (spec: ControlSpec): ControlSpec =>
  spec.item === undefined ? { widget: 'text', validation: {}, required: false } : { widget: spec.item.widget, validation: spec.item.validation, required: false };

type Kind = UiValue['kind'];

export function kindOf(widget: Widget): Kind {
  switch (widget) {
    case 'text':
    case 'textarea':
    case 'rich_text':
      return 'bilingual';
    case 'checkbox':
      return 'bool';
    case 'image':
      return 'image';
    case 'list':
      return 'list';
    case 'number':
    case 'money':
    case 'date':
    case 'url':
    case 'product_picker':
    case 'collection_picker':
    case 'entry_picker':
      return 'text';
  }
  return assertNever(widget);
}

export function emptyValue(spec: ControlSpec): UiValue {
  const kind = kindOf(spec.widget);
  switch (kind) {
    case 'bilingual':
      return { kind: 'bilingual', ar: '', en: '' };
    case 'bool':
      return { kind: 'bool', value: false };
    case 'image':
      return { kind: 'image', src: '', altAr: '', altEn: '', width: 0, height: 0 };
    case 'list':
      return { kind: 'list', items: [] };
    case 'text':
      return { kind: 'text', value: '' };
  }
  return assertNever(kind);
}

export function emptyValues(form: FormDescription): FormValues {
  return Object.fromEntries(form.fields.map((field) => [field.key, emptyValue(specOf(field))]));
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === 'object' && value !== null && !Array.isArray(value);
const str = (value: unknown): string => (typeof value === 'string' ? value : '');
const num = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);

/** One stored value as the form holds it. A value of the wrong shape (the type changed under it) is an empty field. */
function fromStored(spec: ControlSpec, stored: unknown, ctx: FormContext): UiValue {
  const kind = kindOf(spec.widget);
  switch (kind) {
    case 'bilingual':
      return isRecord(stored) ? { kind: 'bilingual', ar: str(stored['ar']), en: str(stored['en']) } : emptyValue(spec);
    case 'bool':
      return { kind: 'bool', value: stored === true };
    case 'image':
      return isRecord(stored) && typeof stored['src'] === 'string'
        ? { kind: 'image', src: stored['src'], altAr: str(stored['altAr']), altEn: str(stored['altEn']), width: num(stored['width']), height: num(stored['height']) }
        : emptyValue(spec);
    case 'list': {
      if (!Array.isArray(stored)) return emptyValue(spec);
      const items: readonly unknown[] = stored;
      return { kind: 'list', items: items.map((item) => fromStored(itemSpecOf(spec), item, ctx)) };
    }
    case 'text':
      if (spec.widget === 'number') return { kind: 'text', value: typeof stored === 'number' && Number.isFinite(stored) ? String(stored) : '' };
      if (spec.widget === 'money') return { kind: 'text', value: typeof stored === 'string' && /^\d+$/u.test(stored) ? minorToMajor(stored, ctx.digits) : '' };
      return { kind: 'text', value: str(stored) };
  }
  return assertNever(kind);
}

export function initialValues(form: FormDescription, stored: Readonly<Record<string, unknown>> | undefined, ctx: FormContext): FormValues {
  return Object.fromEntries(form.fields.map((field) => [field.key, fromStored(specOf(field), stored === undefined ? undefined : stored[field.key], ctx)]));
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const NUMBER = /^-?\d+(?:\.\d+)?$/u;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/u;

function isRealDay(day: string): boolean {
  const match = DATE.exec(day);
  if (match === null) return false;
  const [year, month, date] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const probe = new Date(Date.UTC(year, month - 1, date));
  return probe.getUTCFullYear() === year && probe.getUTCMonth() === month - 1 && probe.getUTCDate() === date;
}

function isWebAddress(text: string, schemes: readonly string[]): boolean {
  try {
    return schemes.includes(new URL(text).protocol.replace(/:$/u, ''));
  } catch {
    return false;
  }
}

function isBlank(value: UiValue): boolean {
  switch (value.kind) {
    case 'bilingual':
      return value.ar.trim() === '' && value.en.trim() === '';
    case 'text':
      return value.value.trim() === '';
    case 'bool':
      return false;
    case 'image':
      return value.src === '';
    case 'list':
      return value.items.length === 0;
  }
  return assertNever(value);
}

function checkText(spec: ControlSpec, text: string, ctx: FormContext): FieldErrorCode | undefined {
  const max = spec.validation.maxLength;
  if (max !== undefined && text.length > max) return 'too_long';
  switch (spec.widget) {
    case 'number':
      return NUMBER.test(normaliseNumber(text)) ? undefined : 'not_a_number';
    case 'money': {
      const minor = majorToMinor(text, ctx.digits);
      return minor !== undefined && new RegExp(spec.validation.pattern ?? '.*', 'u').test(minor) ? undefined : 'not_money';
    }
    case 'date':
      return isRealDay(text) ? undefined : 'not_a_date';
    case 'url':
      return isWebAddress(text, spec.validation.schemes ?? ['http', 'https']) ? undefined : 'not_a_url';
    case 'product_picker':
    case 'collection_picker':
    case 'entry_picker':
      return UUID.test(text) ? undefined : 'not_an_id';
    case 'text':
    case 'textarea':
    case 'rich_text':
    case 'checkbox':
    case 'image':
    case 'list':
      return undefined;
  }
  return assertNever(spec.widget);
}

function check(spec: ControlSpec, value: UiValue, ctx: FormContext, path: string, into: Record<string, FieldErrorCode>): void {
  if (spec.required && isBlank(value)) {
    into[path] = 'required';
    return;
  }
  switch (value.kind) {
    case 'bilingual': {
      const max = spec.validation.maxLength;
      if (max !== undefined && (value.ar.length > max || value.en.length > max)) into[path] = 'too_long';
      return;
    }
    case 'text': {
      const text = value.value.trim();
      const code = text === '' ? undefined : checkText(spec, text, ctx);
      if (code !== undefined) into[path] = code;
      return;
    }
    case 'list': {
      const limit = spec.validation.maxItems;
      if (limit !== undefined && value.items.length > limit) {
        into[path] = 'too_many_items';
        return;
      }
      value.items.forEach((item, index) => check(itemSpecOf(spec), item, ctx, `${path}.${String(index)}`, into));
      return;
    }
    case 'bool':
    case 'image':
      return;
  }
}

export function validateForm(form: FormDescription, values: FormValues, ctx: FormContext): FormErrors {
  const errors: Record<string, FieldErrorCode> = {};
  for (const field of form.fields) {
    const value = values[field.key];
    if (value !== undefined) check(specOf(field), value, ctx, field.key, errors);
  }
  return errors;
}

/** One value as the API reads it, or undefined when there is nothing to send. */
function payloadOf(spec: ControlSpec, value: UiValue, ctx: FormContext): unknown {
  switch (value.kind) {
    case 'bilingual':
      return isBlank(value) && !spec.required ? undefined : { ar: value.ar, en: value.en };
    case 'bool':
      return value.value;
    case 'image':
      return value.src === '' ? undefined : { src: value.src, altAr: value.altAr, altEn: value.altEn, width: value.width, height: value.height };
    case 'list': {
      const items = value.items.map((item) => payloadOf(itemSpecOf(spec), item, ctx)).filter((item) => item !== undefined);
      return items.length === 0 && !spec.required ? undefined : items;
    }
    case 'text': {
      const text = value.value.trim();
      if (text === '') return undefined;
      if (spec.widget === 'number') return Number(normaliseNumber(text));
      if (spec.widget === 'money') return majorToMinor(text, ctx.digits);
      return text;
    }
  }
  return assertNever(value);
}

export function toPayload(form: FormDescription, values: FormValues, ctx: FormContext): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  for (const field of form.fields) {
    const value = values[field.key];
    const written = value === undefined ? undefined : payloadOf(specOf(field), value, ctx);
    if (written !== undefined) payload[field.key] = written;
  }
  return payload;
}
