// Phone numbers, one rule per country the shop can be set up in. Ported from
// nobel (examples-src/_kit-store/lib/phone.ts) with its behaviour unchanged.
//
// A number is accepted when it is a number of the shop's own country, written
// locally ("5000 1234", Egypt's "0101 234 5678") or with the country code
// ("+974 5000 1234", "00974...", "974..."); it is stored in one form,
// `+<code><national number>`. A number of another country, a string of the right
// length that no operator issues, and a bare run of digits are all refused.
//
// The store's country is the one its currency says: a store counts in the
// currency of the country it sells in (see CURRENCY_CALLING_CODE).
import type { CurrencyCode } from './money/currencies.ts';

/** Digits of any script as ASCII digits. */
export function asciiDigits(text: string): string {
  return text
    .replaceAll(/[٠-٩]/gu, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replaceAll(/[۰-۹]/gu, (digit) => String(digit.charCodeAt(0) - 0x06f0));
}

interface CountryPhone {
  /** The national significant numbers the country issues (without the country code and without a trunk 0). */
  readonly national: RegExp;
  /** Whether a number is written locally with a leading 0 that the country code replaces. */
  readonly trunkZero: boolean;
}

const PHONES: Readonly<Record<string, CountryPhone>> = {
  // Qatar: 8 digits; mobiles 3, 5, 6, 7; fixed lines 4.
  '974': { national: /^[3-7]\d{7}$/u, trunkZero: false },
  // Saudi Arabia: mobiles 5xxxxxxxx; fixed lines 1xxxxxxxx.
  '966': { national: /^(?:5\d{8}|1[1-7]\d{7})$/u, trunkZero: true },
  // UAE: mobiles 5xxxxxxxx; fixed lines 8 digits.
  '971': { national: /^(?:5\d{8}|[2-4679]\d{7})$/u, trunkZero: true },
  // Kuwait: 8 digits; mobiles 5, 6, 9; fixed lines 2.
  '965': { national: /^[2569]\d{7}$/u, trunkZero: false },
  // Bahrain: 8 digits; mobiles 3, 6; fixed lines 1, 7.
  '973': { national: /^[1367]\d{7}$/u, trunkZero: false },
  // Oman: 8 digits; mobiles 7, 9; fixed lines 2.
  '968': { national: /^[279]\d{7}$/u, trunkZero: false },
  // Egypt: mobiles 1[0125]xxxxxxxx (written 01...); Cairo and Giza fixed lines 2xxxxxxxx.
  '20': { national: /^(?:1[0125]\d{8}|2\d{8})$/u, trunkZero: true },
};

/** The calling codes this file has a rule for. */
export const PHONE_COUNTRIES: readonly string[] = Object.keys(PHONES);

/** The country a store sells in, by the currency it counts in (USD has no home country: the plain 8 to 15 digit reading). */
export const CURRENCY_CALLING_CODE: Readonly<Record<CurrencyCode, string>> = {
  SAR: '966',
  AED: '971',
  KWD: '965',
  QAR: '974',
  BHD: '973',
  OMR: '968',
  EGP: '20',
  USD: '1',
};

/**
 * The number in its stored form, `+<code><national>`, or `null` when it is not a number of
 * this country. `callingCode` is the shop's ("974" and "+974" both read). A code with no
 * rule here falls back to "8 to 15 digits".
 */
export function normalizeLocalPhone(raw: string, callingCode: string): string | null {
  const code = callingCode.replaceAll(/\D/gu, '');
  const text = asciiDigits(raw).trim();
  if (!/^\+?[\d\s\-().]+$/u.test(text)) return null;
  const international = text.startsWith('+');
  let digits = text.replaceAll(/\D/gu, '');
  const rule = PHONES[code];
  if (rule === undefined) {
    if (digits.startsWith('00')) digits = digits.slice(2);
    if (digits.length === 8 && !international) digits = `${code}${digits}`;
    return digits.length >= 10 && digits.length <= 15 ? `+${digits}` : null;
  }
  let national: string | undefined;
  if (international) {
    if (digits.startsWith(code)) national = digits.slice(code.length);
  } else if (digits.startsWith('00')) {
    if (digits.slice(2).startsWith(code)) national = digits.slice(2 + code.length);
  } else if (digits.startsWith(code) && rule.national.test(digits.slice(code.length))) {
    // "97450001234": the code typed without a plus.
    national = digits.slice(code.length);
  } else if (rule.trunkZero && digits.startsWith('0')) {
    national = digits.slice(1);
  } else if (!digits.startsWith('0') || !rule.trunkZero) {
    national = digits;
  }
  // The trunk 0 may follow the code too: "+20 010..." is how some people write it.
  if (national !== undefined && rule.trunkZero && national.startsWith('0') && international) national = national.slice(1);
  if (national === undefined || !rule.national.test(national)) return null;
  return `+${code}${national}`;
}

/** The store's own reading of a typed number: its currency says the country. */
export function normalizePhoneFor(raw: string, currency: CurrencyCode): string | null {
  return normalizeLocalPhone(raw, CURRENCY_CALLING_CODE[currency]);
}
