// What a merchant may write for a coupon, a delivery zone and the cash-on-delivery
// fee, checked before it reaches the database (which holds the same floor). Amounts
// arrive as text of whole minor units, like the catalog's prices: `"4500"` is 45.00
// in a two-decimal currency. A percent is decimal text with at most four decimals.
import { AppError } from '../../../kernel/errors.ts';

export interface CouponInput {
  readonly code: string;
  readonly kind: string;
  readonly percent?: string | null | undefined;
  readonly amountMinor?: string | null | undefined;
  readonly maxUses?: number | null | undefined;
  readonly expiresAt?: string | null | undefined;
}

export interface ParsedCoupon {
  readonly code: string;
  readonly kind: 'percent' | 'fixed';
  readonly percent: string | null;
  readonly amountMinor: bigint | null;
  readonly maxUses: number | null;
  readonly expiresAt: Date | null;
}

export interface ZoneInput {
  readonly nameAr?: string | undefined;
  readonly nameEn?: string | undefined;
  readonly feeMinor: string;
  readonly freeThresholdMinor?: string | null | undefined;
  readonly active?: boolean | undefined;
}

export interface ParsedZone {
  readonly nameAr: string;
  readonly nameEn: string;
  readonly feeMinor: bigint;
  readonly freeThresholdMinor: bigint | null;
  readonly active: boolean;
}

const CODE = /^[\p{L}\p{N}_.-]{1,40}$/u;
const PERCENT = /^(\d{1,3})(?:\.(\d{1,4}))?$/u;
const MINOR = /^\d{1,15}$/u;
const NAME_MAX = 100;
const MAX_USES_MAX = 100_000_000;

function invalid(code: string): AppError {
  return new AppError('invalid', code);
}

/** An amount in whole minor units, never negative, within what a store's money can hold. */
export function parseMinor(text: string, code = 'checkout.amount_invalid'): bigint {
  if (!MINOR.test(text)) throw invalid(code);
  return BigInt(text);
}

function parsePercent(text: string): string {
  const match = PERCENT.exec(text);
  if (match === null) throw invalid('checkout.coupon_value_invalid');
  const [, whole = '', fraction = ''] = match;
  const basisPoints = BigInt(whole) * 10_000n + BigInt(fraction.padEnd(4, '0'));
  if (basisPoints <= 0n || basisPoints > 1_000_000n) throw invalid('checkout.coupon_value_invalid');
  return fraction === '' ? whole : `${whole}.${fraction}`;
}

function parseExpiry(text: string | null | undefined): Date | null {
  if (text === null || text === undefined) return null;
  const at = new Date(text);
  if (Number.isNaN(at.getTime())) throw invalid('checkout.coupon_expiry_invalid');
  return at;
}

export function parseCoupon(input: CouponInput): ParsedCoupon {
  const code = input.code.trim();
  if (!CODE.test(code)) throw invalid('checkout.coupon_code_invalid');
  const maxUses = input.maxUses ?? null;
  if (maxUses !== null && (!Number.isSafeInteger(maxUses) || maxUses < 1 || maxUses > MAX_USES_MAX)) throw invalid('checkout.coupon_max_uses_invalid');
  const expiresAt = parseExpiry(input.expiresAt);
  const percent = input.percent ?? null;
  const amount = input.amountMinor ?? null;
  if (input.kind === 'percent') {
    if (percent === null || amount !== null) throw invalid('checkout.coupon_value_invalid');
    return { code, kind: 'percent', percent: parsePercent(percent), amountMinor: null, maxUses, expiresAt };
  }
  if (input.kind === 'fixed') {
    if (amount === null || percent !== null) throw invalid('checkout.coupon_value_invalid');
    const amountMinor = parseMinor(amount, 'checkout.coupon_value_invalid');
    if (amountMinor === 0n) throw invalid('checkout.coupon_value_invalid');
    return { code, kind: 'fixed', percent: null, amountMinor, maxUses, expiresAt };
  }
  throw invalid('checkout.coupon_kind_invalid');
}

export function parseZone(input: ZoneInput): ParsedZone {
  const nameAr = (input.nameAr ?? '').trim();
  const nameEn = (input.nameEn ?? '').trim();
  if (nameAr === '' && nameEn === '') throw invalid('checkout.zone_name_required');
  if (nameAr.length > NAME_MAX || nameEn.length > NAME_MAX) throw invalid('checkout.zone_name_too_long');
  const threshold = input.freeThresholdMinor ?? null;
  return {
    nameAr,
    nameEn,
    feeMinor: parseMinor(input.feeMinor),
    freeThresholdMinor: threshold === null ? null : parseMinor(threshold),
    active: input.active ?? true,
  };
}
