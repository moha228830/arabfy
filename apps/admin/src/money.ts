// Money as the console shows it: a currency's minor units as text, in that currency, with no float in between
// (the number is made as a decimal string and the formatter reads the string). One currency at a time, never summed.
// An Arabic screen holds no currency code (UI-1): the currency is spelled out in Arabic there.
import type { Lang } from './i18n.ts';

const isNumeric = (text: string): text is `${number}` => Number.isFinite(Number(text));

export function minorMoney(minor: string, currency: string, lang: Lang): string {
  const formatter = new Intl.NumberFormat(lang === 'ar' ? 'ar-u-nu-latn' : 'en', { style: 'currency', currency, currencyDisplay: lang === 'ar' ? 'name' : 'code' });
  const digits = formatter.resolvedOptions().maximumFractionDigits ?? 2;
  const padded = minor.padStart(digits + 1, '0');
  const whole = padded.slice(0, padded.length - digits);
  const decimal = digits === 0 ? whole : `${whole}.${padded.slice(padded.length - digits)}`;
  return isNumeric(decimal) ? formatter.format(decimal) : minor;
}

/** The currency's name in the screen's language; English adds the code beside it. */
export function currencyName(currency: string, lang: Lang): string {
  const name = new Intl.DisplayNames(lang === 'ar' ? 'ar' : 'en', { type: 'currency' }).of(currency) ?? currency;
  return lang === 'ar' ? name : `${name} (${currency})`;
}
