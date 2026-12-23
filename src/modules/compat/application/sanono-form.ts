// The page's start form, checked before anything is created (nobel's
// `parseSanonoForm`). A refusal here has made nothing. `owner` is never read:
// the account that signed in is the login of the store's panel, so the e-mail
// and the password the page still sends are not looked at, kept or echoed.
import { asciiDigits, normalizePhoneFor } from '../../../kernel/phone.ts';
import { paletteOf, COUNTRY_CURRENCY, THEME_OWN, type Palette } from '../domain/palettes.ts';
import * as words from '../domain/start-messages.ts';
import { isCurrencyCode, type CurrencyCode } from '../../../kernel/money/currencies.ts';
import { Refusal } from './refusal.ts';
import type { Body } from './input.ts';

export const LOGO_MAX_BYTES = 1024 * 1024;
const OPERATION_ID = /^[A-Za-z0-9_-]{1,56}$/u;
const CONTROL = /\p{Cc}/gu;
const LETTERS = new Intl.Segmenter('ar', { granularity: 'grapheme' });
const NAME_MAX = 60;
const HOURS_MAX = 80;
const LINK_MAX = 300;

export interface Logo {
  readonly bytes: Uint8Array;
  readonly contentType: 'image/png' | 'image/jpeg' | 'image/webp';
  readonly filename: string;
}

export interface StartForm {
  readonly operationId: string;
  readonly storeName: { readonly ar: string; readonly en?: string };
  /** Absent: the merchant kept the theme's own colours. */
  readonly palette?: Palette;
  /** A language's font; absent when the merchant kept the theme's own. */
  readonly fonts: { readonly ar?: string; readonly en?: string };
  readonly defaultLanguage: 'ar' | 'en';
  readonly currency: CurrencyCode;
  readonly whatsapp: string;
  readonly hours?: { readonly ar: string; readonly en?: string };
  readonly logo?: Logo;
  /** The merchant said yes to replacing a live design with a draft of the theme; only a literal `true` counts. */
  readonly confirmReplace: boolean;
}

function bad(message: string): Refusal {
  return new Refusal(400, message);
}

function recordOf(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {};
}

function text(value: unknown, field: string, max: number, mustHave: boolean): string | undefined {
  if (value === undefined || value === null || value === '') {
    if (mustHave) throw bad(words.required(field));
    return undefined;
  }
  if (typeof value !== 'string') throw bad(words.invalid(field));
  const clean = value.replaceAll(CONTROL, ' ').trim();
  if (clean === '') {
    if (mustHave) throw bad(words.required(field));
    return undefined;
  }
  // Counted as a reader counts letters: a composed character is one.
  if ([...LETTERS.segment(clean)].length > max) throw bad(words.tooLong(field, max));
  return clean;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T, field: string): T {
  if (value === undefined || value === null || value === '') return fallback;
  const found = typeof value === 'string' ? allowed.find((one) => one === value) : undefined;
  if (found === undefined) throw bad(words.unavailable(field));
  return found;
}

function httpsLink(value: unknown): void {
  const link = text(value, 'رابط سنونو', LINK_MAX, false);
  if (link === undefined) return;
  try {
    if (new URL(link).protocol === 'https:') return;
  } catch {
    // Falls through to the refusal below.
  }
  throw bad(words.SNOONU_LINK);
}

function startsWith(bytes: Uint8Array, at: number, expected: readonly number[]): boolean {
  return expected.every((byte, index) => bytes[at + index] === byte);
}

/** The logo's own bytes decide its type, never the name the page gave: SVG is refused (a document that can carry script). */
export function logoOf(value: unknown): Logo | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string') throw bad(words.invalid('الشعار'));
  const match = /^data:image\/[a-z+.-]{1,20};base64,([A-Za-z0-9+/]+=*)$/u.exec(value);
  const encoded = match?.[1];
  if (encoded === undefined) throw bad(words.LOGO_TYPE);
  if (Math.floor((encoded.length * 3) / 4) > LOGO_MAX_BYTES + 3) throw bad(words.LOGO_TOO_BIG);
  const bytes = Uint8Array.from(Buffer.from(encoded, 'base64'));
  if (bytes.length === 0) throw bad(words.LOGO_EMPTY);
  if (bytes.length > LOGO_MAX_BYTES) throw bad(words.LOGO_TOO_BIG);
  if (startsWith(bytes, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { bytes, contentType: 'image/png', filename: 'logo.png' };
  if (startsWith(bytes, 0, [0xff, 0xd8, 0xff])) return { bytes, contentType: 'image/jpeg', filename: 'logo.jpg' };
  if (startsWith(bytes, 0, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, 8, [0x57, 0x45, 0x42, 0x50])) return { bytes, contentType: 'image/webp', filename: 'logo.webp' };
  throw bad(words.LOGO_TYPE);
}

function hoursOf(value: unknown): StartForm['hours'] {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'object' || Array.isArray(value)) throw bad(words.invalid('ساعات العمل'));
  const record = recordOf(value);
  const ar = text(record['ar'], 'ساعات العمل', HOURS_MAX, false);
  const en = text(record['en'], 'ساعات العمل', HOURS_MAX, false);
  if (ar === undefined) return en === undefined ? undefined : { ar: en, en };
  return { ar, ...(en === undefined ? {} : { en }) };
}

export function parseStartForm(body: Body, fonts: { readonly ar: readonly string[]; readonly en: readonly string[] }): StartForm {
  const given = body['operationId'];
  if (typeof given !== 'string' || !OPERATION_ID.test(given)) throw bad(words.OPERATION_REQUIRED);
  const names = recordOf(body['storeName']);
  const ar = text(names['ar'], 'اسم المتجر', NAME_MAX, true);
  const en = text(names['en'], 'الاسم بالإنجليزية', NAME_MAX, false);
  if (ar === undefined) throw bad(words.required('اسم المتجر'));
  const palette = body['palette'] === THEME_OWN ? undefined : paletteOf(body['palette']);
  if (palette === undefined && body['palette'] !== THEME_OWN) throw bad(words.invalid('الألوان'));
  const chosen = recordOf(body['fonts']);
  const [firstAr] = fonts.ar;
  const [firstEn] = fonts.en;
  if (firstAr === undefined || firstEn === undefined) throw new Refusal(503, words.START_UNAVAILABLE);
  const font = (value: unknown, allowed: readonly string[], fallback: string, field: string): string | undefined => (value === THEME_OWN ? undefined : oneOf(value, allowed, fallback, field));
  const fontAr = font(chosen['ar'], fonts.ar, firstAr, 'الخط العربي');
  const fontEn = font(chosen['en'], fonts.en, firstEn, 'الخط الإنجليزي');
  httpsLink(body['snoonuUrl']);
  const countryCode = oneOf(body['country'], Object.keys(COUNTRY_CURRENCY), 'QA', 'الدولة');
  const currency = COUNTRY_CURRENCY[countryCode];
  if (currency === undefined || !isCurrencyCode(currency)) throw bad(words.unavailable('الدولة'));
  const rawPhone = body['whatsapp'];
  if (typeof rawPhone !== 'string' || asciiDigits(rawPhone).trim() === '') throw bad(words.WHATSAPP_REQUIRED);
  const whatsapp = normalizePhoneFor(rawPhone, currency);
  if (whatsapp === null) throw bad(words.WHATSAPP_INVALID);
  const hours = hoursOf(body['hours']);
  const logo = logoOf(body['logo']);
  return {
    operationId: given,
    storeName: { ar, ...(en === undefined ? {} : { en }) },
    ...(palette === undefined ? {} : { palette }),
    fonts: { ...(fontAr === undefined ? {} : { ar: fontAr }), ...(fontEn === undefined ? {} : { en: fontEn }) },
    defaultLanguage: oneOf(body['defaultLanguage'], ['ar', 'en'] as const, 'ar', 'اللغة'),
    currency,
    whatsapp,
    confirmReplace: body['confirmReplace'] === true,
    ...(hours === undefined ? {} : { hours }),
    ...(logo === undefined ? {} : { logo }),
  };
}
