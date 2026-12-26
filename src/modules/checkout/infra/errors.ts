// What the database says when one of its rules refuses, turned into the module's
// own errors (the rules are migration 0016's; this gives each its code).
import { AppError } from '../../../kernel/errors.ts';

const UNIQUE_VIOLATION = '23505';
const FOREIGN_KEY_VIOLATION = '23503';
const CHECK_VIOLATION = '23514';

function field(error: object, name: 'code' | 'constraint'): string | undefined {
  const value: unknown = Reflect.get(error, name);
  return typeof value === 'string' ? value : undefined;
}

/** The module's error for a refusal by the database, or the error itself when it is not one. */
export function translate(error: unknown): unknown {
  if (error instanceof AppError || typeof error !== 'object' || error === null) return error;
  const code = field(error, 'code');
  const constraint = field(error, 'constraint');
  if (code === UNIQUE_VIOLATION && constraint === 'coupons_code_key') return new AppError('conflict', 'checkout.coupon_code_taken', { cause: error });
  if (code === FOREIGN_KEY_VIOLATION && constraint === 'coupons_segment_fkey') return new AppError('invalid', 'checkout.coupon_segment_invalid', { cause: error });
  // A coupon that orders hold, or held, is kept: their rows name it.
  if (code === FOREIGN_KEY_VIOLATION && (constraint === 'coupon_redemptions_coupon_fkey' || constraint === 'discount_uses_coupon_fkey')) return new AppError('conflict', 'checkout.coupon_in_use', { cause: error });
  // The variant was deleted between the lookup and the insert.
  if (code === FOREIGN_KEY_VIOLATION && constraint === 'cart_lines_variant_fkey') return new AppError('invalid', 'checkout.variant_unknown', { cause: error });
  if (code === CHECK_VIOLATION && constraint === 'cart_lines_quantity_check') return new AppError('invalid', 'checkout.quantity_invalid', { cause: error });
  return error;
}
