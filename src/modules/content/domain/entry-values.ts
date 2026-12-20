// An entry's values against its type (spec 9.4). A caller sends and reads plain
// values ("city": {"ar": "..", "en": ".."}); the table keeps each one tagged
// with its type, the shape the storefront reader decodes (see
// themes/infra/data/postgres-fields.ts). `toStored` validates and tags;
// `toApi` untags. Pure.
//
// What is checked, per field type:
//   text, rich_text   { ar?, en? } strings, at most 500 (text) or 20000 (rich_text) characters each
//   number            a finite number
//   money             a string of digits, the amount in the smallest unit of the store's currency
//   boolean           true or false
//   date              "YYYY-MM-DD", a real calendar day
//   url               an http(s) address
//   image             { src, altAr?, altEn?, width, height }; src is an http(s) address or a path on the store
//   *_ref             the id of a product, collection or entry. Whether it points at something
//                     published is decided when the page is read, not here (a draft reads as empty).
//   list              an array of at most 50 values of the item type
import { AppError } from '../../../kernel/errors.ts';
import { LIMITS, type FieldDef, type ItemType } from './field-defs.ts';

export type Json = string | number | boolean | null | readonly Json[] | { readonly [key: string]: Json };
export type Stored = { readonly [key: string]: Json };

const TEXT_MAX = 500;
const RICH_MAX = 20_000;
const URL_MAX = 2000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/u;
const MINOR_UNITS = /^[0-9]{1,18}$/u;
const ALT_MAX = 300;
const IMAGE_SIDE_MAX = 20_000;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function invalid(field: string, reason: string): AppError {
  return new AppError('invalid', 'content.value_invalid', { details: { field, reason } });
}

function onlyKeys(field: string, value: Readonly<Record<string, unknown>>, allowed: readonly string[]): void {
  for (const key of Object.keys(value)) if (!allowed.includes(key)) throw invalid(field, 'unknown_property');
}

function isRealDay(day: string): boolean {
  const m = DATE.exec(day);
  if (m === null) return false;
  const [year, month, dayOfMonth] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(year, month - 1, dayOfMonth));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === dayOfMonth;
}

function webAddress(field: string, value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > URL_MAX) throw invalid(field, 'not_a_url');
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw invalid(field, 'not_a_url');
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw invalid(field, 'not_a_url');
  }
  return value;
}

function imageSource(field: string, value: unknown): string {
  // A path on the store ("/media/..") is as good as an address, but never "//host" (that leaves the store).
  if (typeof value === 'string' && value.startsWith('/') && !value.startsWith('//') && value.length <= URL_MAX && !/[\s\\]/u.test(value)) return value;
  return webAddress(field, value);
}

function text(field: string, value: unknown, max: number): Stored {
  if (!isRecord(value)) throw invalid(field, 'not_text');
  onlyKeys(field, value, ['ar', 'en']);
  const read = (lang: 'ar' | 'en'): string => {
    const v = value[lang];
    if (v === undefined) return '';
    if (typeof v !== 'string' || v.length > max) throw invalid(field, 'text_too_long');
    return v;
  };
  return { t: 'text', ar: read('ar'), en: read('en') };
}

function altText(field: string, value: unknown): string {
  if (value === undefined) return '';
  if (typeof value !== 'string' || value.length > ALT_MAX) throw invalid(field, 'alt_too_long');
  return value;
}

function side(field: string, value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > IMAGE_SIDE_MAX) throw invalid(field, 'bad_image_size');
  return value;
}

function image(field: string, value: unknown): Stored {
  if (!isRecord(value)) throw invalid(field, 'not_an_image');
  onlyKeys(field, value, ['src', 'altAr', 'altEn', 'width', 'height']);
  return {
    t: 'image',
    src: imageSource(field, value['src']),
    alt_ar: altText(field, value['altAr']),
    alt_en: altText(field, value['altEn']),
    width: side(field, value['width']),
    height: side(field, value['height']),
  };
}

type Reader = (field: string, value: unknown) => Stored;

function reference(tag: 'product' | 'collection' | 'entry'): Reader {
  return (field, value) => {
    if (typeof value !== 'string' || !UUID.test(value)) throw invalid(field, 'not_an_id');
    return { t: tag, id: value };
  };
}

/** How each field type reads a plain value into its stored, tagged form. */
const READERS: Readonly<Record<ItemType, Reader>> = {
  text: (field, value) => text(field, value, TEXT_MAX),
  rich_text: (field, value) => text(field, value, RICH_MAX),
  number: (field, value) => {
    if (typeof value !== 'number' || !Number.isFinite(value)) throw invalid(field, 'not_a_number');
    return { t: 'number', v: value };
  },
  money: (field, value) => {
    if (typeof value !== 'string' || !MINOR_UNITS.test(value)) throw invalid(field, 'not_money');
    return { t: 'money', v: value };
  },
  boolean: (field, value) => {
    if (typeof value !== 'boolean') throw invalid(field, 'not_a_boolean');
    return { t: 'bool', v: value };
  },
  date: (field, value) => {
    if (typeof value !== 'string' || !isRealDay(value)) throw invalid(field, 'not_a_date');
    return { t: 'date', v: value };
  },
  url: (field, value) => ({ t: 'url', v: webAddress(field, value) }),
  image,
  product_ref: reference('product'),
  collection_ref: reference('collection'),
  entry_ref: reference('entry'),
};

function isEmpty(value: Stored): boolean {
  if (value['t'] === 'text') return value['ar'] === '' && value['en'] === '';
  return false;
}

function convert(def: FieldDef, value: unknown): Stored {
  if (def.type !== 'list') return READERS[def.type](def.key, value);
  if (!Array.isArray(value) || value.length > LIMITS.listItems) throw invalid(def.key, 'bad_list');
  const itemType: ItemType = def.itemType ?? 'text';
  const items: readonly unknown[] = value;
  return { t: 'list', items: items.map((item) => READERS[itemType](def.key, item)) };
}

/**
 * The stored form of an entry's values. Every key must be a field of the type; a
 * required field must be present and not empty. An absent optional field is
 * simply not stored.
 */
export function toStored(defs: readonly FieldDef[], input: Readonly<Record<string, unknown>>): Stored {
  const byKey = new Map(defs.map((d) => [d.key, d]));
  for (const key of Object.keys(input)) {
    if (!byKey.has(key)) throw new AppError('invalid', 'content.field_unknown', { details: { field: key } });
  }
  const stored: [string, Stored][] = [];
  for (const def of defs) {
    const given = Object.hasOwn(input, def.key) ? input[def.key] : undefined;
    if (given === undefined || given === null) {
      if (def.required && !def.hidden) throw invalid(def.key, 'required');
      continue;
    }
    const value = convert(def, given);
    const empty = Array.isArray(given) ? given.length === 0 : isEmpty(value);
    if (def.required && !def.hidden && empty) throw invalid(def.key, 'required');
    stored.push([def.key, value]);
  }
  // fromEntries defines own properties, so a key such as "__proto__" would stay plain data.
  return Object.fromEntries(stored);
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number => (typeof v === 'number' ? v : 0);

function scalar(v: unknown): Json {
  return typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? v : null;
}

function plain(value: unknown): Json {
  if (!isRecord(value)) return null;
  switch (value['t']) {
    case 'text':
      return { ar: str(value['ar']), en: str(value['en']) };
    case 'bool':
    case 'number':
    case 'money':
    case 'date':
    case 'url':
      return scalar(value['v']);
    case 'image':
      return { src: str(value['src']), altAr: str(value['alt_ar']), altEn: str(value['alt_en']), width: num(value['width']), height: num(value['height']) };
    case 'product':
    case 'collection':
    case 'entry':
      return str(value['id']);
    case 'list': {
      const items: unknown = value['items'];
      return Array.isArray(items) ? items.map(plain) : [];
    }
    default:
      return null;
  }
}

/** The plain values of a stored entry, for the panel. A value of a field the type no longer has is left out. */
export function toApi(defs: readonly FieldDef[], stored: Readonly<Record<string, unknown>>): Readonly<Record<string, Json>> {
  const out: [string, Json][] = [];
  for (const def of defs) {
    const value = Object.hasOwn(stored, def.key) ? stored[def.key] : undefined;
    if (isRecord(value)) out.push([def.key, plain(value)]);
  }
  return Object.fromEntries(out);
}
