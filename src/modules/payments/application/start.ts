// Starting a payment (spec 18.3). Placing an order with a method paid through a gateway makes no order. In ONE
// transaction it takes the stock and the coupon use under the order's id (fixed now) and writes the hold; then, outside
// any transaction, the provider is asked to start the payment and the shopper is sent where it says. If the provider
// cannot start, the hold fails at once and gives back what it took.
import { AppError } from '../../../kernel/errors.ts';
import { MAX_ORDERS_PER_IP_PER_HOUR, MAX_PENDING_PER_PHONE, holdPrepared, isPaymentMethod, paidOnline, prepareOnline, type PlaceOrderInput, type Who } from '../../orders/index.ts';
import type { Hold } from '../domain/holds.ts';
import { isAwaiting, isPastTime } from '../domain/holds.ts';
import type { PaymentsContext } from './context.ts';
import { endUnpaid } from './settle.ts';

export type StartPaymentInput = PlaceOrderInput & {
  /** Where the shopper comes back to after the provider's page. */
  readonly returnUrl: string;
};

export type PaymentStarted =
  /** Send the shopper to `url`; the order is made when the money arrives. */
  | { readonly kind: 'redirect'; readonly orderId: string; readonly url: string }
  /** The same form was submitted again after the payment went through: the order exists. */
  | { readonly kind: 'paid'; readonly orderId: string };

const SHOPPER: Who = { kind: 'shopper', id: 'checkout' };

type Phase = { readonly kind: 'fresh'; readonly hold: Hold } | { readonly kind: 'again'; readonly hold: Hold } | { readonly kind: 'paid'; readonly hold: Hold };

/** The hold of a form's key is one hold: a second submit finds it, and a submit with other content is refused. */
function startKeyOf(input: PlaceOrderInput): string {
  return `${input.checkoutSession}:${input.idempotencyKey}`;
}

async function begin(ctx: PaymentsContext, input: PlaceOrderInput): Promise<Phase> {
  const at = ctx.clock.now();
  return ctx.repository.inStore(input.storeId, { who: SHOPPER, at }, async (tx) => {
    const prepared = await prepareOnline(ctx, tx, input, at);
    const startKey = startKeyOf(input);
    await tx.lockStartKey(startKey);
    const existing = await tx.holdByStartKey(startKey);
    if (existing !== undefined) {
      if (existing.requestHash !== prepared.hash) throw new AppError('unprocessable', 'orders.idempotency_mismatch');
      if (existing.status === 'paid') return { kind: 'paid', hold: existing };
      if (!isAwaiting(existing) || isPastTime(existing, at)) throw new AppError('conflict', 'payments.hold_over');
      return { kind: 'again', hold: existing };
    }
    // The holds count against the caps like orders waiting for the merchant do, or one phone could lock up all the stock.
    const held = await holdPrepared(tx, prepared, async (who) => {
      const counts = await tx.awaitingFor(who);
      if (counts.byPhone >= MAX_PENDING_PER_PHONE) throw new AppError('limit', 'orders.phone_pending_cap');
      if (counts.byIp >= MAX_ORDERS_PER_IP_PER_HOUR) throw new AppError('limit', 'orders.ip_cap', { details: { retryAfterSeconds: ctx.holdMinutes * 60 } });
    });
    if (held.totalMinor <= 0n) throw new AppError('invalid', 'payments.nothing_to_pay');
    const hold = {
      orderId: held.orderId,
      method: prepared.placement.request.paymentMethod,
      amountMinor: held.totalMinor,
      currency: held.currency,
      snapshot: held.snapshot,
      startKey,
      requestHash: prepared.hash,
      expiresAt: new Date(at.getTime() + ctx.holdMinutes * 60_000),
      createdAt: at,
    };
    await tx.insertHold(hold);
    const stored = await tx.lockHold(held.orderId);
    if (stored === undefined) throw new AppError('internal', 'payments.hold_vanished');
    return { kind: 'fresh', hold: stored };
  });
}

/** The hold fails because the provider could not start it: what it took goes back at once. */
async function failStart(ctx: PaymentsContext, hold: Hold, reason: string): Promise<void> {
  const at = ctx.clock.now();
  await ctx.repository.inStore(hold.storeId, { who: SHOPPER, at }, async (tx) => {
    const current = await tx.lockHold(hold.orderId);
    if (current !== undefined && isAwaiting(current)) await endUnpaid(tx, current, 'failed', reason, at);
  });
}

async function remember(ctx: PaymentsContext, hold: Hold, providerRef: string, redirectUrl: string): Promise<void> {
  const at = ctx.clock.now();
  await ctx.repository.inStore(hold.storeId, { who: SHOPPER, at }, async (tx) => {
    const current = await tx.lockHold(hold.orderId);
    // A notification that came before this answer may have ended it already: then there is nothing to write.
    if (current !== undefined && isAwaiting(current) && current.providerRef === null) await tx.saveProviderRef(hold.orderId, providerRef, redirectUrl);
  });
}

export async function startPayment(ctx: PaymentsContext, input: StartPaymentInput): Promise<PaymentStarted> {
  const method = input.request.paymentMethod;
  if (!isPaymentMethod(method) || !paidOnline(method)) throw new AppError('invalid', 'orders.payment_method_invalid');
  const provider = await ctx.providers.forMethod(input.storeId, method, 'new');
  if (provider === undefined) throw new AppError('invalid', 'payments.method_unavailable');

  const phase = await begin(ctx, input);
  if (phase.kind === 'paid') return { kind: 'paid', orderId: phase.hold.orderId };
  const { hold } = phase;
  // The same form again: the shopper goes to the page the first submit sent them to. A hosted page cannot be asked for again from
  // its reference, and a second payment for one order would be a second way to pay it.
  if (phase.kind === 'again' && hold.providerRef !== null && hold.redirectUrl !== null) return { kind: 'redirect', orderId: hold.orderId, url: hold.redirectUrl };
  try {
    // The key makes a repeat of the same form ask the provider for the same payment, not a second one.
    const started = await provider.start({
      storeId: hold.storeId,
      orderId: hold.orderId,
      amountMinor: hold.amountMinor,
      currency: hold.currency,
      returnUrl: input.returnUrl,
      idempotencyKey: hold.startKey,
    });
    if (started.kind !== 'redirect') throw new AppError('internal', 'payments.start_not_online');
    await remember(ctx, hold, started.providerRef, started.url);
    return { kind: 'redirect', orderId: hold.orderId, url: started.url };
  } catch (error) {
    if (phase.kind === 'fresh') await failStart(ctx, hold, 'start_failed');
    throw error instanceof AppError ? error : new AppError('unavailable', 'payments.provider_unavailable', { cause: error });
  }
}
