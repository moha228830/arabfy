// What a merchant types on the payment methods, made into the body /v1 takes, or refused in their own words before the
// server is asked (spec 18.3). The server holds the same rules and checks again. Money is typed in the unit the
// merchant knows and travels as minor-unit text; an empty limit is no limit, and an empty fee is none.
import type { PaymentMethod, PaymentMethodBody } from '../api/payments-api.ts';
import type { MessageKey } from './i18n.ts';
import { digitsOf, majorToMinor, minorToMajor } from './money.ts';

export interface MethodForm {
  readonly method: string;
  readonly enabled: boolean;
  readonly min: string;
  readonly max: string;
  readonly fee: string;
}

export type MethodField = 'min' | 'max' | 'fee';
export type MethodErrors = Readonly<Record<string, Readonly<Partial<Record<MethodField, MessageKey>>>>>;

export function formOf(method: PaymentMethod, currency: string): MethodForm {
  const digits = digitsOf(currency);
  return {
    method: method.method,
    enabled: method.enabled,
    min: method.minTotalMinor === null ? '' : minorToMajor(method.minTotalMinor, digits),
    max: method.maxTotalMinor === null ? '' : minorToMajor(method.maxTotalMinor, digits),
    fee: method.feeMinor === '0' ? '' : minorToMajor(method.feeMinor, digits),
  };
}

const MAX_MINOR_DIGITS = 15;

function minorOf(text: string, currency: string): string | undefined {
  const minor = majorToMinor(text, digitsOf(currency));
  return minor === undefined || minor.length > MAX_MINOR_DIGITS ? undefined : minor;
}

/** The forms as the body of one save; the errors name the field of the method that is wrong. */
export function methodsBody(forms: readonly MethodForm[], currency: string): { readonly ok: true; readonly body: readonly PaymentMethodBody[] } | { readonly ok: false; readonly errors: MethodErrors } {
  const errors: Record<string, Partial<Record<MethodField, MessageKey>>> = {};
  const body: PaymentMethodBody[] = [];
  for (const form of forms) {
    const bad: Partial<Record<MethodField, MessageKey>> = {};
    const amount = (text: string, field: MethodField): string | null => {
      if (text.trim() === '') return null;
      const minor = minorOf(text, currency);
      if (minor === undefined) bad[field] = 'pmethods.err.amount';
      return minor ?? null;
    };
    const min = amount(form.min, 'min');
    const max = amount(form.max, 'max');
    const fee = amount(form.fee, 'fee');
    if (min !== null && max !== null && BigInt(min) > BigInt(max)) bad.max = 'pmethods.err.range';
    if (Object.keys(bad).length > 0) errors[form.method] = bad;
    body.push({ method: form.method, enabled: form.enabled, minTotalMinor: min, maxTotalMinor: max, feeMinor: fee ?? '0' });
  }
  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, body };
}
