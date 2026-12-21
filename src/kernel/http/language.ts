// The language a shopper chose with `?lang=` (spec 11.3): one of the two the platform writes, or nothing.
// The storefront limits it further to the store's enabled languages; the checkout host takes either.
import type { Language } from './messages.ts';

/** `ar` or `en` as the shopper wrote it; anything else is no choice. */
export function languageChoice(value: unknown): Language | undefined {
  return value === 'ar' || value === 'en' ? value : undefined;
}

/** The address with `lang=<language>` in its query, unless it already names one. A path with a query keeps it. */
export function withLanguage(address: string, language: Language | undefined): string {
  if (language === undefined) return address;
  const hash = address.indexOf('#');
  const base = hash === -1 ? address : address.slice(0, hash);
  const tail = hash === -1 ? '' : address.slice(hash);
  const at = base.indexOf('?');
  if (at !== -1 && /(?:^|&)lang=/u.test(base.slice(at + 1))) return address;
  return `${base}${at === -1 ? '?' : '&'}lang=${language}${tail}`;
}
