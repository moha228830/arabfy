// What a product says about how much of it one line may hold (spec 18.5, CAT-18): the step (a weight sold in
// 250 g units), the least and the most. A product that says nothing about its most is held to the merchant's
// per-line cap; a weight product, which counts grams, to a ceiling of its own.
import { AppError } from '../../../kernel/errors.ts';

export const WEIGHT_DEFAULT_MAX = 100_000;

export interface QuantityRule {
  readonly soldByWeight: boolean;
  readonly step: number;
  readonly min: number;
  /** null: the product sets none. */
  readonly max: number | null;
}

/** The most one line of this product may hold. */
export function ceilingOf(rule: QuantityRule, cap: number): number {
  return rule.max ?? (rule.soldByWeight ? WEIGHT_DEFAULT_MAX : cap);
}

export function checkQuantity(rule: QuantityRule, quantity: number, cap: number): void {
  if (quantity < rule.min) throw new AppError('invalid', 'checkout.quantity_below_min', { details: { min: rule.min } });
  if (quantity % rule.step !== 0) throw new AppError('invalid', 'checkout.quantity_step', { details: { step: rule.step } });
  const max = ceilingOf(rule, cap);
  if (quantity > max) throw new AppError('invalid', 'checkout.quantity_above_max', { details: { max } });
}

/** The most a cart line or a quote line may ever hold of this product, whatever the merchant's cap: what a count of grams or a limit of its own needs. */
export function hardCeilingOf(rule: QuantityRule, plain: number): number {
  return rule.soldByWeight ? (rule.max ?? WEIGHT_DEFAULT_MAX) : Math.max(plain, rule.max ?? 0);
}
