// The coupon as the preview page uses it: looked up and checked like the order's pricing does (hold.ts), but never
// counted: nothing is held, so a shopper may try codes as often as they like and no order is touched. The row is
// read without a lock: the order's lock order (stock, coupon, number) is the order's alone.
import { AppError, isAppError } from '../../../kernel/errors.ts';
import { typedCouponCode } from '../domain/refs.ts';
import type { CouponTerms } from '../domain/totals.ts';
import type { CheckoutTx } from './ports.ts';

export type CouponPreview =
  | { readonly kind: 'none' }
  | { readonly kind: 'applied'; readonly coupon: { readonly id: string; readonly terms: CouponTerms } }
  | { readonly kind: 'refused'; readonly error: AppError };

export async function previewCoupon(tx: Pick<CheckoutTx, 'couponByCode' | 'heldUses'>, typed: string | undefined, now: Date): Promise<CouponPreview> {
  const code = typedCouponCode(typed);
  if (code === undefined) return { kind: 'none' };
  try {
    const coupon = await tx.couponByCode(code);
    if (coupon === undefined) throw new AppError('invalid', 'checkout.coupon_unknown');
    if (coupon.expiresAt !== null && coupon.expiresAt.getTime() <= now.getTime()) throw new AppError('conflict', 'checkout.coupon_expired');
    if (coupon.maxUses !== null && (await tx.heldUses(coupon.id)) >= coupon.maxUses) throw new AppError('conflict', 'checkout.coupon_used_up');
    if (coupon.kind === 'percent' && coupon.percent !== null) return { kind: 'applied', coupon: { id: coupon.id, terms: { kind: 'percent', percent: coupon.percent } } };
    if (coupon.kind === 'fixed' && coupon.amountMinor !== null) return { kind: 'applied', coupon: { id: coupon.id, terms: { kind: 'fixed', amountMinor: coupon.amountMinor } } };
    throw new AppError('internal', 'checkout.coupon_malformed');
  } catch (error) {
    if (isAppError(error) && error.kind !== 'internal') return { kind: 'refused', error };
    throw error;
  }
}
