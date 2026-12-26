// Money at MyFatoorah's door. Inside this program money is whole minor units (`bigint`); MyFatoorah's API speaks decimals in the
// currency's own number of digits (three for KWD, BHD, OMR and JOD, two for the rest of the countries it serves). The change
// happens here and nowhere else, so no decimal ever reaches the rest of the code.
import { minorAsNumber } from '../common.ts';

/** How many digits follow the point in each currency MyFatoorah serves. */
const DIGITS: Readonly<Record<string, number>> = { KWD: 3, BHD: 3, OMR: 3, JOD: 3, SAR: 2, AED: 2, QAR: 2, EGP: 2 };

export function digitsOf(currency: string): number | undefined {
  return Object.hasOwn(DIGITS, currency) ? DIGITS[currency] : undefined;
}

/** The number MyFatoorah's JSON wants for an amount: `12345n` KWD is `12.345`. Refuses what a number cannot hold exactly. */
export function toDecimalNumber(minor: bigint, currency: string): number {
  const digits = digitsOf(currency);
  if (digits === undefined) throw new RangeError('currency not served');
  minorAsNumber(minor);
  const text = minor.toString().padStart(digits + 1, '0');
  return Number(digits === 0 ? text : `${text.slice(0, -digits)}.${text.slice(-digits)}`);
}

/**
 * The minor units of an amount MyFatoorah wrote, as a number or as text ("10", "0.1", "12.345"). Undefined when it is not an
 * amount, is negative, or has more digits than the currency has (a half minor unit is not an amount we can hold).
 */
export function fromDecimal(value: unknown, currency: string): bigint | undefined {
  const digits = digitsOf(currency);
  if (digits === undefined) return undefined;
  let text: string;
  if (typeof value === 'number') {
    // The shortest text that reads back as the same number: "12.345", never an exponent for the amounts a shop sells for.
    if (!Number.isFinite(value) || value < 0 || value > Number.MAX_SAFE_INTEGER / 10 ** digits) return undefined;
    text = String(value);
  } else if (typeof value === 'string') {
    text = value.trim();
  } else {
    return undefined;
  }
  const match = /^(\d{1,15})(?:\.(\d{1,12}))?$/u.exec(text);
  if (match === null) return undefined;
  const [, whole = '', fraction = ''] = match;
  if (fraction.length > digits && /[1-9]/u.test(fraction.slice(digits))) return undefined;
  return BigInt(whole + fraction.slice(0, digits).padEnd(digits, '0'));
}
