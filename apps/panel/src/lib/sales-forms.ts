// What a merchant types on the sales settings, made into the bodies /v1 takes, or refused in their own words
// before the server is asked (spec 10.1, 10.2). The server holds the same rules and checks again. Money is typed in
// the unit the merchant knows and travels as minor-unit text; nothing is added or multiplied here.
import type { CouponBody, OrderSettingsChange, ZoneBody } from '../api/api.ts';
import type { MessageKey } from './i18n.ts';
import { digitsOf, majorToMinor, normaliseNumber } from './money.ts';

export type Made<T, K extends string> = { readonly ok: true; readonly body: T } | { readonly ok: false; readonly errors: Readonly<Partial<Record<K, MessageKey>>> };

const MAX_MINOR_DIGITS = 15;

/** A price in a store's currency as minor-unit text, `undefined` when it is not one the server would take. */
export function priceOf(text: string, currency: string): string | undefined {
  const minor = majorToMinor(text, digitsOf(currency));
  return minor === undefined || minor.length > MAX_MINOR_DIGITS ? undefined : minor;
}

const isZero = (minor: string): boolean => /^0+$/u.test(minor);

export interface CouponForm {
  readonly code: string;
  readonly kind: 'percent' | 'fixed';
  readonly percent: string;
  readonly amount: string;
  readonly maxUses: string;
  /** A day, `YYYY-MM-DD`: the coupon works through the end of it. */
  readonly expires: string;
}

const CODE = /^[\p{L}\p{N}_.-]{1,40}$/u;
const PERCENT = /^(\d{1,3})(?:\.(\d{1,4}))?$/u;
const DAY = /^\d{4}-\d{2}-\d{2}$/u;
const MAX_USES = 100_000_000;
const BASIS_POINTS_IN_FULL = 1_000_000;

/** A percent the server keeps with four decimals («10.0000»), as a person writes it («10»). */
export function percentText(value: string): string {
  return value.includes('.') ? value.replace(/\.?0+$/u, '') : value;
}

export function percentOf(text: string): string | undefined {
  const normal = normaliseNumber(text);
  const match = PERCENT.exec(normal);
  if (match === null) return undefined;
  const basisPoints = Number(match[1]) * 10_000 + Number((match[2] ?? '').padEnd(4, '0'));
  return basisPoints > 0 && basisPoints <= BASIS_POINTS_IN_FULL ? normal : undefined;
}

export function endOfDay(day: string): string | undefined {
  if (!DAY.test(day)) return undefined;
  const at = new Date(`${day}T23:59:59.000Z`);
  return Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== day ? undefined : at.toISOString();
}

export function couponBody(form: CouponForm, currency: string): Made<CouponBody, 'code' | 'value' | 'maxUses' | 'expires'> {
  const errors: Partial<Record<'code' | 'value' | 'maxUses' | 'expires', MessageKey>> = {};
  const code = form.code.trim();
  if (!CODE.test(code)) errors.code = 'coupons.err.code';
  const percent = form.kind === 'percent' ? percentOf(form.percent) : undefined;
  const amount = form.kind === 'fixed' ? priceOf(form.amount, currency) : undefined;
  if (form.kind === 'percent' && percent === undefined) errors.value = 'coupons.err.percent';
  if (form.kind === 'fixed' && (amount === undefined || isZero(amount))) errors.value = 'coupons.err.amount';
  let maxUses: number | null = null;
  if (form.maxUses.trim() !== '') {
    const text = normaliseNumber(form.maxUses);
    maxUses = /^\d+$/u.test(text) ? Number(text) : Number.NaN;
    if (!Number.isSafeInteger(maxUses) || maxUses < 1 || maxUses > MAX_USES) errors.maxUses = 'coupons.err.maxUses';
  }
  let expiresAt: string | null = null;
  if (form.expires.trim() !== '') {
    const at = endOfDay(form.expires.trim());
    if (at === undefined) errors.expires = 'coupons.err.expires';
    else expiresAt = at;
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, body: { code, kind: form.kind, percent: percent ?? null, amountMinor: amount ?? null, maxUses, expiresAt } };
}

export interface ZoneForm {
  readonly nameAr: string;
  readonly nameEn: string;
  readonly fee: string;
  readonly freeThreshold: string;
  readonly active: boolean;
}

const NAME_MAX = 100;

export function zoneBody(form: ZoneForm, currency: string): Made<ZoneBody, 'name' | 'fee' | 'freeThreshold'> {
  const errors: Partial<Record<'name' | 'fee' | 'freeThreshold', MessageKey>> = {};
  const nameAr = form.nameAr.trim();
  const nameEn = form.nameEn.trim();
  if ((nameAr === '' && nameEn === '') || nameAr.length > NAME_MAX || nameEn.length > NAME_MAX) errors.name = 'zones.err.name';
  const fee = priceOf(form.fee, currency);
  if (fee === undefined) errors.fee = 'zones.err.fee';
  const threshold = form.freeThreshold.trim() === '' ? null : priceOf(form.freeThreshold, currency);
  if (threshold === undefined) errors.freeThreshold = 'zones.err.threshold';
  if (Object.keys(errors).length > 0 || fee === undefined || threshold === undefined) return { ok: false, errors };
  return { ok: true, body: { ...(nameAr === '' ? {} : { nameAr }), ...(nameEn === '' ? {} : { nameEn }), feeMinor: fee, freeThresholdMinor: threshold, active: form.active } };
}

export function codBody(form: { readonly enabled: boolean; readonly fee: string }, currency: string): Made<{ readonly codFeeEnabled: boolean; readonly codFeeMinor: string }, 'fee'> {
  if (!form.enabled && form.fee.trim() === '') return { ok: true, body: { codFeeEnabled: false, codFeeMinor: '0' } };
  const fee = priceOf(form.fee, currency);
  if (fee === undefined) return { ok: false, errors: { fee: 'cod.err.fee' } };
  return { ok: true, body: { codFeeEnabled: form.enabled, codFeeMinor: fee } };
}

export interface OrderSettingsForm {
  readonly confirmTimeoutHours: string;
  readonly lineQuantityCap: string;
  readonly autoConfirm: boolean;
  readonly manualPaymentInstructions: string;
  readonly manualPaymentInstructionsEn: string;
  readonly whatsappButton: boolean;
  readonly whatsappNumber: string;
}

const TIMEOUT = { min: 6, max: 168 } as const;
const CAP = { min: 1, max: 1000 } as const;
const INSTRUCTIONS_MAX = 2000;

function wholeIn(text: string, min: number, max: number): number | undefined {
  const normal = normaliseNumber(text);
  if (!/^\d+$/u.test(normal)) return undefined;
  const value = Number(normal);
  return value >= min && value <= max ? value : undefined;
}

export function orderSettingsBody(form: OrderSettingsForm): Made<Required<OrderSettingsChange>, 'timeout' | 'cap' | 'instructions' | 'whatsapp'> {
  const errors: Partial<Record<'timeout' | 'cap' | 'instructions' | 'whatsapp', MessageKey>> = {};
  const hours = wholeIn(form.confirmTimeoutHours, TIMEOUT.min, TIMEOUT.max);
  const cap = wholeIn(form.lineQuantityCap, CAP.min, CAP.max);
  const number = form.whatsappNumber.trim();
  if (hours === undefined) errors.timeout = 'osettings.err.timeout';
  if (cap === undefined) errors.cap = 'osettings.err.cap';
  if (form.manualPaymentInstructions.length > INSTRUCTIONS_MAX || form.manualPaymentInstructionsEn.length > INSTRUCTIONS_MAX) errors.instructions = 'osettings.err.instructions';
  if (form.whatsappButton && number === '') errors.whatsapp = 'osettings.err.whatsapp';
  if (Object.keys(errors).length > 0 || hours === undefined || cap === undefined) return { ok: false, errors };
  return {
    ok: true,
    body: { confirmTimeoutHours: hours, lineQuantityCap: cap, autoConfirm: form.autoConfirm, manualPaymentInstructions: form.manualPaymentInstructions, manualPaymentInstructionsEn: form.manualPaymentInstructionsEn, whatsappButton: form.whatsappButton, whatsappNumber: number },
  };
}

const REASON_MAX = 300;

export function blockBody(form: { readonly phone: string; readonly reason: string }): Made<{ readonly phone: string; readonly reason?: string }, 'phone' | 'reason'> {
  const phone = form.phone.trim();
  const reason = form.reason.trim();
  const errors: Partial<Record<'phone' | 'reason', MessageKey>> = {};
  if (phone === '') errors.phone = 'block.err.phone';
  if (reason.length > REASON_MAX) errors.reason = 'block.err.reason';
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, body: { phone, ...(reason === '' ? {} : { reason }) } };
}
