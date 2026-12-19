// Money = integer minor units + ISO 4217 code. Spec §6: no decimals for money
// anywhere, so there is no floating point and no `number` decimal input here.
//
// Minor units are `bigint`: exact at any size, and the arithmetic below never
// leaves integers. The range is held to signed 64 bits to match the database
// `bigint` column, so a value that parses here always fits there.
import { AppError } from '../errors.ts';
import { CURRENCIES, isCurrencyCode, type CurrencyCode } from './currencies.ts';

export interface Money {
  readonly minor: bigint;
  readonly currency: CurrencyCode;
}

// Only half-up exists today (spec §10.1); the explicit argument keeps every
// rounding site visible and lets another mode be added without silent changes.
export type Rounding = 'half-up';

const INT64_MAX = 9223372036854775807n;
const INT64_MIN = -9223372036854775808n;
const AMOUNT = /^(-)?(\d+)(?:\.(\d+))?$/;
const PERCENT = /^(\d+)(?:\.(\d{1,4}))?$/;
const PERCENT_SCALE = 10_000n;

function invalid(code: string, details?: Record<string, unknown>): AppError {
  return new AppError('invalid', code, details === undefined ? {} : { details });
}

function checked(minor: bigint, currency: CurrencyCode): Money {
  if (minor > INT64_MAX || minor < INT64_MIN) throw invalid('money.out_of_range');
  return { minor, currency };
}

function requireCurrency(code: string): CurrencyCode {
  if (!isCurrencyCode(code)) throw invalid('money.unknown_currency', { currency: code });
  return code;
}

export function money(minor: bigint, currency: CurrencyCode): Money {
  return checked(minor, currency);
}

export function zeroMoney(currency: CurrencyCode): Money {
  return { minor: 0n, currency };
}

export interface ParseOptions {
  readonly allowNegative?: boolean;
}

export function parseMoney(text: string, currencyCode: string, options: ParseOptions = {}): Money {
  const currency = requireCurrency(currencyCode);
  const match = AMOUNT.exec(text);
  if (match === null) throw invalid('money.malformed');
  const [, sign, whole = '', fraction = ''] = match;
  const digits = CURRENCIES[currency].digits;
  if (fraction.length > digits) throw invalid('money.too_many_digits', { currency, digits });
  const magnitude = BigInt(whole + fraction.padEnd(digits, '0'));
  if (sign === '-' && magnitude !== 0n && options.allowNegative !== true) {
    throw invalid('money.negative');
  }
  return checked(sign === '-' ? -magnitude : magnitude, currency);
}

export function formatMoney(value: Money): string {
  const digits = CURRENCIES[value.currency].digits;
  const negative = value.minor < 0n;
  const text = (negative ? -value.minor : value.minor).toString().padStart(digits + 1, '0');
  const cut = text.length - digits;
  const body = `${text.slice(0, cut)}.${text.slice(cut)}`;
  return negative ? `-${body}` : body;
}

function sameCurrency(a: Money, b: Money): void {
  if (a.currency !== b.currency) {
    throw invalid('money.currency_mismatch', { left: a.currency, right: b.currency });
  }
}

export function addMoney(a: Money, b: Money): Money {
  sameCurrency(a, b);
  return checked(a.minor + b.minor, a.currency);
}

export function subtractMoney(a: Money, b: Money): Money {
  sameCurrency(a, b);
  return checked(a.minor - b.minor, a.currency);
}

export function sumMoney(values: readonly Money[], currency: CurrencyCode): Money {
  return values.reduce(addMoney, zeroMoney(currency));
}

export function compareMoney(a: Money, b: Money): -1 | 0 | 1 {
  sameCurrency(a, b);
  if (a.minor === b.minor) return 0;
  return a.minor < b.minor ? -1 : 1;
}

export function minMoney(a: Money, b: Money): Money {
  return compareMoney(a, b) <= 0 ? a : b;
}

export function multiplyMoney(value: Money, quantity: number | bigint): Money {
  if (typeof quantity === 'number' && !Number.isSafeInteger(quantity)) {
    throw invalid('money.bad_quantity');
  }
  return checked(value.minor * BigInt(quantity), value.currency);
}

// Divides and rounds half away from zero, so a negative amount rounds as its
// mirror image does. Only the half-up mode exists, hence the single branch.
function divideRounded(numerator: bigint, denominator: bigint, mode: Rounding): bigint {
  mode satisfies Rounding; // a new mode must be handled here before it compiles
  const negative = numerator < 0n;
  const abs = negative ? -numerator : numerator;
  const rounded = (abs * 2n + denominator) / (2n * denominator);
  return negative ? -rounded : rounded;
}

// `percent` is a decimal string such as "10" or "12.5" (at most 4 fraction
// digits), never a number, so the rate is exact too.
export function percentOfMoney(value: Money, percent: string, mode: Rounding): Money {
  const match = PERCENT.exec(percent);
  if (match === null) throw invalid('money.bad_percent');
  const [, whole = '', fraction = ''] = match;
  const scaled = BigInt(whole + fraction.padEnd(4, '0'));
  return checked(divideRounded(value.minor * scaled, 100n * PERCENT_SCALE, mode), value.currency);
}
