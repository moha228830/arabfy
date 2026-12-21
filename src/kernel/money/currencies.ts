// Minor-unit digits per ISO 4217 currency. The `currencies` table (spec §6)
// is seeded from this constant, so the code and the database cannot disagree.

export const CURRENCIES = {
  KWD: { digits: 3 },
  BHD: { digits: 3 },
  OMR: { digits: 3 },
  QAR: { digits: 2 },
  SAR: { digits: 2 },
  AED: { digits: 2 },
  EGP: { digits: 2 },
  USD: { digits: 2 },
} as const;

export type CurrencyCode = keyof typeof CURRENCIES;

export function isCurrencyCode(value: string): value is CurrencyCode {
  return Object.hasOwn(CURRENCIES, value);
}

export const CURRENCY_CODES: readonly CurrencyCode[] = Object.keys(CURRENCIES).filter(isCurrencyCode);

/** The short form of each currency in Arabic (spec §11.3 shows `125.00 ر.ق`): an Arabic screen holds no Latin letters. */
export const ARABIC_SYMBOLS: Readonly<Record<CurrencyCode, string>> = {
  QAR: 'ر.ق', SAR: 'ر.س', AED: 'د.إ', KWD: 'د.ك', BHD: 'د.ب', OMR: 'ر.ع', EGP: 'ج.م', USD: '$',
};

/** How a currency is named to a reader: its Arabic short form in Arabic, its code otherwise (and for an unknown code). */
export function currencyLabel(code: string, locale: 'ar' | 'en'): string {
  return locale === 'ar' && isCurrencyCode(code) ? ARABIC_SYMBOLS[code] : code;
}
