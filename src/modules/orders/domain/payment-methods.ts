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

/** The method whose fee the order keeps (`cod_fee_minor`): the one rule with `carriesCodFee`. */
export const COD_METHOD: PaymentMethod = 'cod';

/** What an order paid wholly by gift cards is recorded as: no method was chosen, and nothing is left to collect (spec 18.14). */
export const GIFT_ONLY_METHOD: PaymentMethod = 'manual';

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

/** What a store set for one method (spec 18.3, table store_payment_methods): on or off, the totals it is offered for, and its fee. */
export interface MethodTerms {
  readonly method: PaymentMethod;
  readonly enabled: boolean;
  /** The smallest and the largest order total (before this method's fee) the method is offered for; null is no limit. */
  readonly minTotalMinor: bigint | null;
  readonly maxTotalMinor: bigint | null;
  /** Only cash on delivery carries a fee: the database refuses one on another method. */
  readonly feeMinor: bigint;
}

/** What a store that never set a method gets: every method on, except the card, which waits for a gateway (m20); no limits, no fee. */
export function defaultTerms(method: PaymentMethod): MethodTerms {
  return { method, enabled: method !== 'card', minTotalMinor: null, maxTotalMinor: null, feeMinor: 0n };
}

/** What the merchant has set up, as far as the methods' rules need to know. */
export interface PaymentSetup {
  readonly hasInstructions: boolean;
  /** A payment gateway is installed and on (m20); until then a method shown `with_gateway` is never offered. */
  readonly hasGateway: boolean;
  /** The store's rows of store_payment_methods; a method with no row has its default. Absent: every method has its default. */
  readonly terms?: readonly MethodTerms[];
}

/** The terms the store has for a method. */
export function termsFor(setup: PaymentSetup, method: PaymentMethod): MethodTerms {
  return setup.terms?.find((t) => t.method === method) ?? defaultTerms(method);
}

/** The methods the registry lets a shopper see for this setup, in the registry's order (the limits and the switches are `methodsOffered`). */
export function methodsShown(setup: PaymentSetup): readonly PaymentMethod[] {
  return PAYMENT_METHOD_RULES.filter((rule) => rule.shown === 'always' || (rule.shown === 'with_instructions' ? setup.hasInstructions : setup.hasGateway)).map(
    (rule) => rule.id,
  );
}

/**
 * The one decision of what a shopper may pay with: the registry shows the method, the store has it on, and the order's
 * total before the method's own fee lies inside the method's limits (both ends included). With no total yet (an empty
 * cart), only the switches count.
 */
export function methodsOffered(setup: PaymentSetup, totalBeforeFeeMinor: bigint | undefined): readonly PaymentMethod[] {
  return methodsShown(setup).filter((method) => {
    const t = termsFor(setup, method);
    return t.enabled && (totalBeforeFeeMinor === undefined || ((t.minTotalMinor === null || totalBeforeFeeMinor >= t.minTotalMinor) && (t.maxTotalMinor === null || totalBeforeFeeMinor <= t.maxTotalMinor)));
  });
}

/** Whether the shopper pays through a gateway before the order exists (spec 18.3: the order waits for payment in a hold). */
export function paidOnline(id: PaymentMethod): boolean {
  return paymentMethodRule(id).shown === 'with_gateway';
}

/** Whether the shopper is told how to pay (the instructions) once they have placed an order this way. */
export function showsInstructions(id: PaymentMethod): boolean {
  return paymentMethodRule(id).shown === 'with_instructions';
}
