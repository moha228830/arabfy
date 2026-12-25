// What a merchant types on the discounts screen, made into the body /v1 takes, or refused in their own words before
// the server is asked (spec 10.2, 18.6). It rests on the plain coupon form (code, percent or amount, uses, end day)
// and adds what a discount may also be: free shipping, buy X get Y, automatic, with conditions, a scope and a
// start day. Only what differs from the server's default is sent, so a plain coupon travels as it always did.
import type { CouponBody } from '../api/api.ts';
import type { MessageKey } from './i18n.ts';
import { couponBody, endOfDay, percentOf, priceOf, type Made } from './sales-forms.ts';
import { normaliseNumber } from './money.ts';

export const DISCOUNT_KINDS = ['percent', 'fixed', 'free_shipping', 'buy_x_get_y'] as const;
export type DiscountKind = (typeof DISCOUNT_KINDS)[number];
export const DISCOUNT_SCOPES = ['order', 'collections', 'products'] as const;
export type DiscountScope = (typeof DISCOUNT_SCOPES)[number];

export interface DiscountForm {
  readonly code: string;
  readonly title: string;
  readonly kind: DiscountKind;
  readonly percent: string;
  readonly amount: string;
  readonly buyQuantity: string;
  readonly getQuantity: string;
  readonly getPercent: string;
  readonly scope: DiscountScope;
  readonly scopeIds: readonly string[];
  readonly automatic: boolean;
  readonly combinable: boolean;
  readonly active: boolean;
  readonly maxUses: string;
  /** A day, `YYYY-MM-DD`: the discount works from the start of it. */
  readonly starts: string;
  /** A day, `YYYY-MM-DD`: the discount works through the end of it. */
  readonly expires: string;
  readonly minSubtotal: string;
  readonly minQuantity: string;
  readonly firstOrderOnly: boolean;
  readonly segmentId: string;
  readonly perCustomerLimit: string;
}

export type DiscountField = 'code' | 'title' | 'value' | 'buy' | 'get' | 'getPercent' | 'scope' | 'maxUses' | 'starts' | 'expires' | 'minSubtotal' | 'minQuantity' | 'perCustomerLimit';

export const EMPTY_DISCOUNT: DiscountForm = {
  code: '', title: '', kind: 'percent', percent: '', amount: '', buyQuantity: '', getQuantity: '', getPercent: '', scope: 'order', scopeIds: [],
  automatic: false, combinable: false, active: true, maxUses: '', starts: '', expires: '', minSubtotal: '', minQuantity: '', firstOrderOnly: false, segmentId: '', perCustomerLimit: '',
};

const MAX_COUNT = 100_000_000;
const MAX_BXGY = 1000;

function wholeNumber(text: string, max: number): number | undefined {
  const normal = normaliseNumber(text.trim());
  if (!/^\d+$/u.test(normal)) return undefined;
  const n = Number(normal);
  return Number.isSafeInteger(n) && n >= 1 && n <= max ? n : undefined;
}

export function discountBody(form: DiscountForm, currency: string): Made<CouponBody, DiscountField> {
  const errors: Partial<Record<DiscountField, MessageKey>> = {};
  const valued = form.kind === 'percent' || form.kind === 'fixed';
  // The plain part (code, value, uses, end day) is checked by the coupon form; what it does not need is given a stand-in it accepts.
  const plain = couponBody({ code: form.automatic ? 'AUTO' : form.code, kind: form.kind === 'fixed' ? 'fixed' : 'percent', percent: valued ? form.percent : '1', amount: form.kind === 'fixed' ? form.amount : '', maxUses: form.maxUses, expires: form.expires }, currency);
  if (!plain.ok) Object.assign(errors, plain.errors);
  if (form.automatic && form.title.trim() === '') errors.title = 'discounts.err.title';

  let startsAt: string | undefined;
  if (form.starts.trim() !== '') {
    const day = form.starts.trim();
    const end = endOfDay(day);
    if (end === undefined) errors.starts = 'discounts.err.starts';
    else startsAt = `${day}T00:00:00.000Z`;
  }
  if (startsAt !== undefined && form.expires.trim() !== '' && errors.expires === undefined && form.expires.trim() < form.starts.trim()) errors.expires = 'discounts.err.window';

  let buy: number | undefined;
  let get: number | undefined;
  let getPercent: string | undefined;
  if (form.kind === 'buy_x_get_y') {
    buy = wholeNumber(form.buyQuantity, MAX_BXGY);
    get = wholeNumber(form.getQuantity, MAX_BXGY);
    if (buy === undefined) errors.buy = 'discounts.err.buy';
    if (get === undefined) errors.get = 'discounts.err.get';
    if (form.getPercent.trim() !== '') {
      getPercent = percentOf(form.getPercent);
      if (getPercent === undefined) errors.getPercent = 'coupons.err.percent';
    }
  }

  let minSubtotal: string | undefined;
  if (form.minSubtotal.trim() !== '') {
    minSubtotal = priceOf(form.minSubtotal, currency);
    if (minSubtotal === undefined) errors.minSubtotal = 'coupons.err.amount';
  }
  const minQuantity = form.minQuantity.trim() === '' ? undefined : wholeNumber(form.minQuantity, MAX_COUNT);
  if (form.minQuantity.trim() !== '' && minQuantity === undefined) errors.minQuantity = 'discounts.err.count';
  const perCustomer = form.perCustomerLimit.trim() === '' ? undefined : wholeNumber(form.perCustomerLimit, MAX_COUNT);
  if (form.perCustomerLimit.trim() !== '' && perCustomer === undefined) errors.perCustomerLimit = 'discounts.err.count';
  if (form.scope !== 'order' && form.scopeIds.length === 0) errors.scope = 'discounts.err.scope';

  if (!plain.ok || Object.keys(errors).length > 0) return { ok: false, errors };
  const body: { -readonly [K in keyof CouponBody]: CouponBody[K] } = {
    ...plain.body,
    code: form.automatic ? null : plain.body.code,
    kind: form.kind,
    percent: form.kind === 'percent' ? plain.body.percent : null,
    amountMinor: form.kind === 'fixed' ? plain.body.amountMinor : null,
  };
  if (form.title.trim() !== '') body.title = form.title.trim();
  if (form.kind === 'buy_x_get_y' && buy !== undefined && get !== undefined) {
    body.buyQuantity = buy;
    body.getQuantity = get;
    if (getPercent !== undefined) body.getPercent = getPercent;
  }
  if (form.scope !== 'order') {
    body.scope = form.scope;
    body.scopeIds = form.scopeIds;
  }
  if (form.automatic) body.automatic = true;
  if (form.combinable) body.combinable = true;
  if (!form.active) body.active = false;
  if (startsAt !== undefined) body.startsAt = startsAt;
  if (minSubtotal !== undefined) body.minSubtotalMinor = minSubtotal;
  if (minQuantity !== undefined) body.minQuantity = minQuantity;
  if (form.firstOrderOnly) body.firstOrderOnly = true;
  if (form.segmentId !== '') body.segmentId = form.segmentId;
  if (perCustomer !== undefined) body.perCustomerLimit = perCustomer;
  return { ok: true, body };
}
