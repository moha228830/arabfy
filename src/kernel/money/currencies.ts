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
