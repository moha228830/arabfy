// What a merchant may write for a coupon, a delivery zone and the cash-on-delivery
// fee, checked before it reaches the database (which holds the same floor). Amounts
// arrive as text of whole minor units, like the catalog's prices: `"4500"` is 45.00
// in a two-decimal currency. A percent is decimal text with at most four decimals.
import { AppError } from '../../../kernel/errors.ts';
import type { DiscountKind, DiscountScope } from './discounts.ts';
import { isUuid } from './refs.ts';

export interface CouponInput {
  /** The code the shopper types; none for an automatic discount. */
  readonly code?: string | null | undefined;
  readonly title?: string | undefined;
  readonly kind: string;
  readonly percent?: string | null | undefined;
  readonly amountMinor?: string | null | undefined;
  readonly buyQuantity?: number | null | undefined;
  readonly getQuantity?: number | null | undefined;
  readonly getPercent?: string | null | undefined;
  readonly scope?: string | undefined;
  readonly scopeIds?: readonly string[] | undefined;
  readonly combinable?: boolean | undefined;
  readonly automatic?: boolean | undefined;
  readonly active?: boolean | undefined;
  readonly maxUses?: number | null | undefined;
  readonly startsAt?: string | null | undefined;
  readonly expiresAt?: string | null | undefined;
  readonly minSubtotalMinor?: string | null | undefined;
  readonly minQuantity?: number | null | undefined;
  readonly firstOrderOnly?: boolean | undefined;
  readonly segmentId?: string | null | undefined;
  readonly perCustomerLimit?: number | null | undefined;
}

/** A discount as it is written: every field of the row, checked. */
export interface ParsedCoupon {
  readonly code: string | null;
  readonly title: string;
  readonly kind: DiscountKind;
  readonly percent: string | null;
  readonly amountMinor: bigint | null;
  readonly buyQuantity: number | null;
  readonly getQuantity: number | null;
  readonly getPercent: string | null;
  readonly scope: DiscountScope;
  readonly scopeIds: readonly string[];
  readonly combinable: boolean;
  readonly automatic: boolean;
  readonly active: boolean;
  readonly maxUses: number | null;
  readonly startsAt: Date | null;
  readonly expiresAt: Date | null;
  readonly minSubtotalMinor: bigint | null;
  readonly minQuantity: number | null;
  readonly firstOrderOnly: boolean;
  readonly segmentId: string | null;
  readonly perCustomerLimit: number | null;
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
const BXGY_MAX = 1000;
const SCOPE_MAX = 100;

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

function positiveInt(value: number | null | undefined, max: number, code: string): number | null {
  if (value === null || value === undefined) return null;
  if (!Number.isSafeInteger(value) || value < 1 || value > max) throw invalid(code);
  return value;
}

function parseMoment(text: string | null | undefined, code: string): Date | null {
  if (text === null || text === undefined || text === '') return null;
  const at = new Date(text);
  if (Number.isNaN(at.getTime())) throw invalid(code);
  return at;
}

/** The kind's own figures, and none of the others'. */
const given = (value: unknown): boolean => value !== null && value !== undefined;

function parseKind(input: CouponInput): Pick<ParsedCoupon, 'kind' | 'percent' | 'amountMinor' | 'buyQuantity' | 'getQuantity' | 'getPercent'> {
  const none = { percent: null, amountMinor: null, buyQuantity: null, getQuantity: null, getPercent: null };
  const noOthers = (...names: (keyof CouponInput)[]): void => {
    if (names.some((name) => given(input[name]))) throw invalid('checkout.coupon_value_invalid');
  };
  if (input.kind === 'percent') {
    noOthers('amountMinor', 'buyQuantity', 'getQuantity', 'getPercent');
    if (!given(input.percent)) throw invalid('checkout.coupon_value_invalid');
    return { ...none, kind: 'percent', percent: parsePercent(input.percent ?? '') };
  }
  if (input.kind === 'fixed') {
    noOthers('percent', 'buyQuantity', 'getQuantity', 'getPercent');
    if (!given(input.amountMinor)) throw invalid('checkout.coupon_value_invalid');
    const amountMinor = parseMinor(input.amountMinor ?? '', 'checkout.coupon_value_invalid');
    if (amountMinor === 0n) throw invalid('checkout.coupon_value_invalid');
    return { ...none, kind: 'fixed', amountMinor };
  }
  if (input.kind === 'free_shipping') {
    noOthers('percent', 'amountMinor', 'buyQuantity', 'getQuantity', 'getPercent');
    return { ...none, kind: 'free_shipping' };
  }
  if (input.kind === 'buy_x_get_y') {
    noOthers('percent', 'amountMinor');
    const buyQuantity = positiveInt(input.buyQuantity, BXGY_MAX, 'checkout.coupon_bxgy_invalid');
    const getQuantity = positiveInt(input.getQuantity, BXGY_MAX, 'checkout.coupon_bxgy_invalid');
    if (buyQuantity === null || getQuantity === null) throw invalid('checkout.coupon_bxgy_invalid');
    // What is given is free unless the merchant says a part of its price.
    return { ...none, kind: 'buy_x_get_y', buyQuantity, getQuantity, getPercent: parsePercent(input.getPercent ?? '100') };
  }
  throw invalid('checkout.coupon_kind_invalid');
}

export function parseCoupon(input: CouponInput): ParsedCoupon {
  const automatic = input.automatic === true;
  const title = (input.title ?? '').trim();
  if (title.length > NAME_MAX) throw invalid('checkout.coupon_title_invalid');
  const typed = (input.code ?? '').trim();
  if (automatic && typed !== '') throw invalid('checkout.coupon_code_invalid');
  // An automatic discount has no code to name it, so the merchant names it.
  if (automatic && title === '') throw invalid('checkout.coupon_title_invalid');
  if (!automatic && !CODE.test(typed)) throw invalid('checkout.coupon_code_invalid');
  const scope = input.scope ?? 'order';
  if (scope !== 'order' && scope !== 'collections' && scope !== 'products') throw invalid('checkout.coupon_scope_invalid');
  const scopeIds = [...new Set((input.scopeIds ?? []).map((id) => id.toLowerCase()))];
  if (scope === 'order' ? scopeIds.length > 0 : scopeIds.length < 1 || scopeIds.length > SCOPE_MAX || !scopeIds.every(isUuid)) throw invalid('checkout.coupon_scope_invalid');
  const segmentId = input.segmentId ?? null;
  if (segmentId !== null && !isUuid(segmentId)) throw invalid('checkout.coupon_segment_invalid');
  const startsAt = parseMoment(input.startsAt, 'checkout.coupon_start_invalid');
  const expiresAt = parseMoment(input.expiresAt, 'checkout.coupon_expiry_invalid');
  if (startsAt !== null && expiresAt !== null && startsAt.getTime() >= expiresAt.getTime()) throw invalid('checkout.coupon_window_invalid');
  const minSubtotal = input.minSubtotalMinor ?? null;
  return {
    ...parseKind(input),
    code: automatic ? null : typed,
    title,
    scope,
    scopeIds: scope === 'order' ? [] : scopeIds,
    combinable: input.combinable === true,
    automatic,
    active: input.active !== false,
    maxUses: positiveInt(input.maxUses, MAX_USES_MAX, 'checkout.coupon_max_uses_invalid'),
    startsAt,
    expiresAt,
    minSubtotalMinor: minSubtotal === null ? null : parseMinor(minSubtotal, 'checkout.coupon_min_invalid'),
    minQuantity: positiveInt(input.minQuantity, MAX_USES_MAX, 'checkout.coupon_min_invalid'),
    firstOrderOnly: input.firstOrderOnly === true,
    segmentId,
    perCustomerLimit: positiveInt(input.perCustomerLimit, MAX_USES_MAX, 'checkout.coupon_customer_limit_invalid'),
  };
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
