// Money in the panel. The API holds a price as a string of digits in the smallest unit of the store's
// currency (spec 6: a 64-bit value does not fit a JSON number), and a merchant types it in the unit
// they know. These two functions are the only place that changes one into the other. No floating
// point is ever involved: a price is cut apart and put back as text.
import type { Lang } from './lang.ts';

/** The smallest-unit digits of each currency. A copy of the server's table: test/panel/money.test.ts holds the two together. */
export const CURRENCY_DIGITS: Readonly<Record<string, number>> = {
  KWD: 3,
  BHD: 3,
  OMR: 3,
  QAR: 2,
  SAR: 2,
  AED: 2,
  EGP: 2,
  USD: 2,
};

const DEFAULT_DIGITS = 2;

export function digitsOf(currency: string): number {
  return CURRENCY_DIGITS[currency] ?? DEFAULT_DIGITS;
}

const ARABIC_INDIC_ZERO = 0x0660;
const EXTENDED_ARABIC_INDIC_ZERO = 0x06f0;

/**
 * Eastern Arabic and Persian digits as Western ones, the Arabic decimal mark as a point, spaces gone. A comma is left
 * alone, so a price with one is refused: «1,200» is a thousand and two hundred to one reader and 1.2 to another.
 */
export function normaliseNumber(text: string): string {
  let out = '';
  for (const char of text.normalize('NFKC')) {
    const code = char.codePointAt(0) ?? 0;
    if (code >= ARABIC_INDIC_ZERO && code <= ARABIC_INDIC_ZERO + 9) out += String(code - ARABIC_INDIC_ZERO);
    else if (code >= EXTENDED_ARABIC_INDIC_ZERO && code <= EXTENDED_ARABIC_INDIC_ZERO + 9) out += String(code - EXTENDED_ARABIC_INDIC_ZERO);
    else if (char === '٫') out += '.';
    else if (!/\s/u.test(char)) out += char;
  }
  return out;
}

const AMOUNT = /^(\d+)(?:\.(\d+))?$/u;

/** What a merchant typed as the smallest-unit string the API wants, or undefined when it is not a price of that currency. */
export function majorToMinor(input: string, digits: number): string | undefined {
  const match = AMOUNT.exec(normaliseNumber(input));
  if (match === null) return undefined;
  const whole = match[1] ?? '';
  const fraction = match[2] ?? '';
  if (fraction.length > digits) return undefined;
  const minor = `${whole}${fraction.padEnd(digits, '0')}`.replace(/^0+(?=\d)/u, '');
  return minor;
}

/** A smallest-unit string as the price a person reads: `14999` is `149.99`. */
export function minorToMajor(minor: string, digits: number): string {
  if (digits === 0) return minor;
  const padded = minor.padStart(digits + 1, '0');
  return `${padded.slice(0, -digits)}.${padded.slice(-digits)}`;
}

/** The short form of each currency in Arabic, as the storefront writes it: an Arabic screen holds no Latin letters. A copy of the server's table: test/panel/money.test.ts holds the two together. */
export const ARABIC_SYMBOLS: Readonly<Record<string, string>> = { QAR: 'ر.ق', SAR: 'ر.س', AED: 'د.إ', KWD: 'د.ك', BHD: 'د.ب', OMR: 'ر.ع', EGP: 'ج.م', USD: '$' };

/** How a currency is written to a reader of `lang`: its code in English, its Arabic short form in Arabic. */
export function currencyName(lang: Lang, currency: string): string {
  return lang === 'ar' ? (ARABIC_SYMBOLS[currency] ?? currency) : currency;
}

/** One form everywhere (the storefront's and the checkout's too): «149.99 ر.س» in Arabic, «SAR 149.99» in English. */
export function formatMinor(minor: string, currency: string, lang: Lang = 'en'): string {
  const amount = minorToMajor(minor, digitsOf(currency));
  return lang === 'ar' ? `${amount} ${currencyName(lang, currency)}` : `${currencyName(lang, currency)} ${amount}`;
}
