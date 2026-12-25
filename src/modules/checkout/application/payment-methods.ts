// The merchant's payment methods (spec 18.3, PAY-1): which methods the store takes, the order totals each is offered
// for, and the fee of cash on delivery. Scope `write_settings` to change, `read_settings` to look. Amounts go out as
// text of minor units, like every price. A method the store never set has the registry's default, so the answer always
// lists every method of the registry, in its order.
import type { Actor } from '../../../kernel/actor.ts';
import { AppError } from '../../../kernel/errors.ts';
import { PAYMENT_METHOD_RULES, defaultTerms, isPaymentMethod, paidOnline, paymentMethodRule, type MethodTerms } from '../../orders/index.ts';
import { parseMinor } from '../domain/merchant-input.ts';
import { asActor, type CheckoutContext } from './context.ts';
import type { CheckoutTx, MethodRow } from './ports.ts';

export interface PaymentMethodView {
  readonly method: string;
  readonly enabled: boolean;
  readonly minTotalMinor: string | null;
  readonly maxTotalMinor: string | null;
  readonly feeMinor: string;
  /** Paid through a payment gateway, and the store has none switched on (spec 18.4): the method cannot be switched on. */
  readonly needsGateway: boolean;
  /** Counts the saves of this method's row; 0 for a method that was never saved. */
  readonly version: number;
}

export interface PaymentMethodsView {
  readonly methods: readonly PaymentMethodView[];
}

export interface PaymentMethodInput {
  readonly method: string;
  readonly enabled: boolean;
  readonly minTotalMinor: string | null;
  readonly maxTotalMinor: string | null;
  readonly feeMinor: string;
}

export interface PaymentMethodsInput {
  readonly methods: readonly PaymentMethodInput[];
}

async function viewIn(tx: CheckoutTx): Promise<PaymentMethodsView> {
  const rows = await tx.paymentMethodRows();
  const { hasGateway } = await tx.paymentSetup();
  return {
    methods: PAYMENT_METHOD_RULES.map((rule) => {
      const row: MethodTerms & { readonly version?: number } = rows.find((r) => r.method === rule.id) ?? defaultTerms(rule.id);
      return {
        method: rule.id,
        enabled: row.enabled,
        minTotalMinor: row.minTotalMinor?.toString() ?? null,
        maxTotalMinor: row.maxTotalMinor?.toString() ?? null,
        feeMinor: row.feeMinor.toString(),
        needsGateway: paidOnline(rule.id) && !hasGateway,
        version: row.version ?? 0,
      };
    }),
  };
}

function parseRow(input: PaymentMethodInput): Omit<MethodRow, 'version'> {
  if (!isPaymentMethod(input.method)) throw new AppError('invalid', 'checkout.method_unknown');
  const minTotalMinor = input.minTotalMinor === null ? null : parseMinor(input.minTotalMinor);
  const maxTotalMinor = input.maxTotalMinor === null ? null : parseMinor(input.maxTotalMinor);
  if (minTotalMinor !== null && maxTotalMinor !== null && minTotalMinor > maxTotalMinor) throw new AppError('invalid', 'checkout.method_limits_invalid');
  const feeMinor = parseMinor(input.feeMinor);
  // The order keeps one fee, the cash-on-delivery fee: no other method may carry one (the database refuses it too).
  if (feeMinor > 0n && !paymentMethodRule(input.method).carriesCodFee) throw new AppError('invalid', 'checkout.method_fee_invalid');
  return { method: input.method, enabled: input.enabled, minTotalMinor, maxTotalMinor, feeMinor };
}

export async function getPaymentMethods(ctx: CheckoutContext, actor: Actor | undefined): Promise<PaymentMethodsView> {
  return asActor(ctx, actor, 'read_settings', viewIn);
}

/** Saves the methods given, each whole (a method left out is left as it is); the answer lists them all. */
export async function savePaymentMethods(ctx: CheckoutContext, actor: Actor | undefined, input: PaymentMethodsInput): Promise<PaymentMethodsView> {
  const rows = input.methods.map(parseRow);
  if (new Set(rows.map((r) => r.method)).size !== rows.length) throw new AppError('invalid', 'checkout.method_unknown');
  return asActor(ctx, actor, 'write_settings', async (tx) => {
    // A method paid through a gateway is switched on only while the store has a gateway switched on (spec 18.4).
    if (rows.some((r) => r.enabled && paidOnline(r.method)) && !(await tx.paymentSetup()).hasGateway) throw new AppError('invalid', 'checkout.method_needs_gateway');
    await tx.savePaymentMethods(rows, ctx.clock.now());
    return viewIn(tx);
  });
}
