// How a shopper may pay, defined once (spec 18.2, ORD-30). Everything that depends on the
// method reads its rule from here: the order's machine (when money may be collected), the
// checkout totals (the fee), the checkout page (which methods are offered, and their names)
// and the tracking page. The migration (0017_orders.sql) and docs/spec/order-model.py hold
// copies that test/orders/payment-methods.test.ts holds to this registry.

export const PAYMENT_METHOD_IDS = ['cod', 'manual', 'card'] as const;
export type PaymentMethod = (typeof PAYMENT_METHOD_IDS)[number];

/**
 * When the method may be offered to a shopper: always, once the merchant wrote how to pay, or once a payment gateway that
 * takes it is installed (m20).
 */
export type Shown = 'always' | 'with_instructions' | 'with_gateway';
/** When the money may be collected: only once the package is delivered, or at any point after confirmation. */
export type Collect = 'once_delivered' | 'any_time';

export interface PaymentMethodRule {
  readonly id: PaymentMethod;
  /** The name the order keeps, so it reads the same after the method is renamed. */
  readonly name: { readonly ar: string; readonly en: string };
  /** Whether the merchant's cash-on-delivery fee applies to an order paid this way. */
  readonly carriesCodFee: boolean;
  /** `with_instructions`: the merchant must have written what the shopper follows to pay. */
  readonly shown: Shown;
  readonly collect: Collect;
}

export const PAYMENT_METHOD_RULES: readonly PaymentMethodRule[] = [
  { id: 'cod', name: { ar: 'الدفع عند الاستلام', en: 'Cash on delivery' }, carriesCodFee: true, shown: 'always', collect: 'once_delivered' },
  { id: 'manual', name: { ar: 'دفع يدوي (تحويل)', en: 'Manual payment (transfer)' }, carriesCodFee: false, shown: 'with_instructions', collect: 'any_time' },
  { id: 'card', name: { ar: 'بطاقة', en: 'Card' }, carriesCodFee: false, shown: 'with_gateway', collect: 'any_time' },
];

/** The method a shopper gets when they pick none (or one that is not offered). */
export const DEFAULT_PAYMENT_METHOD: PaymentMethod = 'cod';

export function isPaymentMethod(value: string): value is PaymentMethod {
  return PAYMENT_METHOD_RULES.some((rule) => rule.id === value);
}

export function paymentMethodRule(id: PaymentMethod): PaymentMethodRule {
  const rule = PAYMENT_METHOD_RULES.find((r) => r.id === id);
  if (rule === undefined) throw new RangeError(`no payment method ${id}`);
  return rule;
}

/** The methods whose money is collected under this rule. */
export function methodsCollecting(collect: Collect): readonly PaymentMethod[] {
  return PAYMENT_METHOD_RULES.filter((rule) => rule.collect === collect).map((rule) => rule.id);
}

/** What the merchant has set up, as far as the methods' rules need to know. */
export interface PaymentSetup {
  readonly hasInstructions: boolean;
  /** A payment gateway is installed and on (m20); until then a method shown `with_gateway` is never offered. */
  readonly hasGateway: boolean;
}

/** The methods a shopper is offered, in the registry's order. */
export function methodsShown(setup: PaymentSetup): readonly PaymentMethod[] {
  return PAYMENT_METHOD_RULES.filter((rule) => rule.shown === 'always' || (rule.shown === 'with_instructions' ? setup.hasInstructions : setup.hasGateway)).map(
    (rule) => rule.id,
  );
}

/** Whether the shopper pays through a gateway before the order exists (spec 18.3: the order waits for payment in a hold). */
export function paidOnline(id: PaymentMethod): boolean {
  return paymentMethodRule(id).shown === 'with_gateway';
}

/** Whether the shopper is told how to pay (the instructions) once they have placed an order this way. */
export function showsInstructions(id: PaymentMethod): boolean {
  return paymentMethodRule(id).shown === 'with_instructions';
}
