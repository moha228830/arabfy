// A text setting a merchant fills in (spec 11.4.1): one string for both languages (the old form), or
// `{ "ar"?: string, "en"?: string }`, one value per language. The renderer reads the value of the page's own
// language; a language with nothing typed is blank, so a theme's `| default:` falls back to its translated line.
import { LOCALIZED_SETTING_TYPES, LOCALES, type Locale } from './contract.ts';

export type LocalizedText = Readonly<Partial<Record<Locale, string>>>;

/** A setting type whose value is words a visitor reads, so it may be written once per language. */
export function isLocalizedType(type: string): boolean {
  return (LOCALIZED_SETTING_TYPES as readonly string[]).includes(type);
}

/** `{ar?, en?}` with nothing but those two keys, each a string: the per-language form of a text value. */
export function isLocalizedText(value: unknown): value is LocalizedText {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  return entries.every(([key, text]) => (LOCALES as readonly string[]).includes(key) && typeof text === 'string');
}

/** The text a page in `locale` shows: a plain string as it is, a per-language value its own language's (blank when absent). */
export function textFor(value: unknown, locale: Locale): unknown {
  if (!isLocalizedText(value)) return value;
  return value[locale] ?? '';
}
