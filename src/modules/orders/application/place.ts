// Placing an order (spec 10.2), in ONE transaction and in a fixed order:
//   1 the idempotency row (a second request waits for the first and takes its answer)
//   2 the abuse caps  3 the block list
//   4 the stock (by variant id)  5 the price and the coupon (checkout)  6 the order number
//   7 the order  8 the event  9 auto-confirm.
// The locks are taken in that order and no other, so two orders crossing cannot deadlock.
import { createHash } from 'node:crypto';
import { AppError } from '../../../kernel/errors.ts';
import { textIn } from '../../../kernel/localized-text.ts';
import { isPaymentMethod, paymentMethodRule, showsInstructions } from '../domain/payment-methods.ts';
import type { PlacedOrder, Who } from '../domain/types.ts';
import { applyAction } from './actions.ts';
import type { Quote, QuoteRequest } from './checkout.ts';
import { cleanAddress, cleanCustomer, mergeLines, requireChannel, requireIp, requireKey, requireLanguage } from './input.ts';
import type { OrdersContext } from './context.ts';
import { isUuid } from './context.ts';
import type { OrdersTransaction } from './ports.ts';
import type { AddressInput, CustomerInput } from '../domain/types.ts';

/** The caps of spec 10.2. The quantity cap and the timeout are the merchant's own settings. */
export const MAX_PENDING_PER_PHONE = 3;
/** One device (an address AND a number together) may place five orders an hour; one address, whoever orders from it, thirty. */
export const MAX_ORDERS_PER_DEVICE_PER_HOUR = 5;
export const MAX_ORDERS_PER_IP_PER_HOUR = 30;
export const IDEMPOTENCY_HOURS = 24;
const HOUR_MS = 60 * 60 * 1000;

export interface PlaceOrderInput {
  readonly storeId: string;
  /** The checkout session (spec 10.2): the scope of the idempotency key. */
  readonly checkoutSession: string;
  readonly idempotencyKey: string;
  /** The shopper's address, for the hourly cap. Never stored beyond the order. */
  readonly ip: string;
  readonly channel: string;
  readonly language: string;
  readonly customer: CustomerInput;
  readonly address: AddressInput;
  readonly request: QuoteRequest;
}

const SHOPPER: Who = { kind: 'shopper', id: 'checkout' };
const AUTO_CONFIRM: Who = { kind: 'system', id: 'auto_confirm' };

/** The same request, written one way: sorted keys, so the hash does not depend on how the caller built the object. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined).toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function trackingToken(random: (size: number) => Uint8Array): string {
  return Buffer.from(random(16)).toString('base64url');
}

/** What checkout returned must be what orders asked for: the same variants and quantities, and sums that add up. */
function assertQuote(quote: Quote, wanted: readonly { readonly variantId: string; readonly quantity: number }[], currency: string): void {
  const sums = quote.lines.reduce((sum, l) => sum + l.lineTotalMinor, 0n);
  const sameLines =
    quote.lines.length === wanted.length &&
    quote.lines.every((l, i) => l.variantId.toLowerCase() === wanted[i]?.variantId && l.quantity === wanted[i].quantity && l.lineTotalMinor === l.unitPriceMinor * BigInt(l.quantity));
  const total = quote.subtotalMinor - quote.discountMinor + quote.deliveryMinor + quote.codFeeMinor;
  const sound =
    sameLines &&
    quote.currency === currency &&
    sums === quote.subtotalMinor &&
    total === quote.totalMinor &&
    [quote.subtotalMinor, quote.discountMinor, quote.deliveryMinor, quote.codFeeMinor, quote.totalMinor].every((m) => m >= 0n) &&
    isUuid(quote.zoneId);
  if (!sound) throw new AppError('internal', 'orders.quote_invalid');
}

function placedOf(order: Awaited<ReturnType<OrdersTransaction['order']>>, instructions: string): PlacedOrder {
  if (order === undefined) throw new AppError('internal', 'orders.vanished');
  return {
    orderId: order.id,
    number: order.number,
    trackingToken: '',
    status: order.status,
    fulfilmentStatus: order.fulfilmentStatus,
    paymentStatus: order.paymentStatus,
    paymentMethod: order.paymentMethod,
    currency: order.currency,
    totalMinor: order.totalMinor,
    paymentInstructions: showsInstructions(order.paymentMethod) && instructions !== '' ? instructions : null,
  };
}

/** Seconds until the oldest of `placed` leaves the hour, so one place is free again. */
function secondsUntilFree(placed: readonly Date[], cap: number, at: Date): number {
  const oldestToLeave = placed[placed.length - cap] ?? at;
  return Math.max(1, Math.ceil((oldestToLeave.getTime() + HOUR_MS - at.getTime()) / 1000));
}

/** ORD-16: the device's cap first (it is the tighter one), then the address's ceiling. The refusal says how long to wait. */
async function requireWithinHourlyCaps(tx: OrdersTransaction, who: { readonly ip: string; readonly phone: string; readonly at: Date }): Promise<void> {
  const since = new Date(who.at.getTime() - HOUR_MS);
  for (const [phone, cap] of [[who.phone, MAX_ORDERS_PER_DEVICE_PER_HOUR], [undefined, MAX_ORDERS_PER_IP_PER_HOUR]] as const) {
    const placed = await tx.placedTimes(who.ip, phone, since);
    if (placed.length >= cap) throw new AppError('limit', 'orders.ip_cap', { details: { retryAfterSeconds: secondsUntilFree(placed, cap, who.at) } });
  }
}

export async function placeOrder(ctx: OrdersContext, input: PlaceOrderInput): Promise<PlacedOrder> {
  requireKey(input.checkoutSession, input.idempotencyKey);
  const channel = requireChannel(input.channel);
  const language = requireLanguage(input.language);
  const ip = requireIp(input.ip);
  const lines = mergeLines(input.request.lines);
  if (!isUuid(input.request.zoneId)) throw new AppError('invalid', 'orders.zone_invalid');
  if (!isPaymentMethod(input.request.paymentMethod)) throw new AppError('invalid', 'orders.payment_method_invalid');
  const at = ctx.clock.now();
  const orderId = ctx.newId();
  const token = trackingToken(ctx.random);

  return ctx.repository.inStore(input.storeId, { who: SHOPPER, at }, async (tx) => {
    const currency = await tx.currency();
    const customer = cleanCustomer(input.customer, currency);
    const address = cleanAddress(input.address);
    // The hash covers everything the shopper asked for, in the form the order will keep (the phone as normalised).
    const hash = createHash('sha256')
      .update(canonical({ channel, language, customer, address, request: { ...input.request, lines } }))
      .digest('hex');

    // 1. The idempotency row, before any work.
    const claim = await tx.claimKey({ session: input.checkoutSession, key: input.idempotencyKey, hash, expiresAt: new Date(at.getTime() + IDEMPOTENCY_HOURS * HOUR_MS) });
    if (claim.kind === 'replay') return claim.response;
    if (claim.kind === 'mismatch') throw new AppError('unprocessable', 'orders.idempotency_mismatch');

    // 2. The abuse caps, counted under the shopper's own turn so two orders at once cannot both pass.
    const settings = await tx.settings();
    await tx.lockShopper(customer.phone, ip);
    if ((await tx.pendingFor(customer.phone)) >= MAX_PENDING_PER_PHONE) throw new AppError('limit', 'orders.phone_pending_cap');
    await requireWithinHourlyCaps(tx, { ip, phone: customer.phone, at });
    if (lines.some((l) => l.quantity > settings.lineQuantityCap)) throw new AppError('invalid', 'orders.quantity_cap', { details: { cap: settings.lineQuantityCap } });

    // 3. The block list.
    if (await tx.isBlocked(customer.phone)) throw new AppError('forbidden', 'orders.phone_blocked');

    // 4. The stock, the variants in the order of their id.
    await tx.reserve({ orderId, variantIds: lines.map((l) => l.variantId), quantities: lines.map((l) => l.quantity) });

    // 5. The price and the coupon, by checkout, on this transaction.
    const quote = await ctx.checkout.priceAndHold(tx.tx, input.storeId, orderId, { ...input.request, lines });
    assertQuote(quote, lines, currency);

    // 6 and 7. The number, last of the locks, then the order.
    const number = await tx.nextNumber();
    await tx.insertOrder({
      id: orderId,
      number,
      channel,
      paymentMethod: input.request.paymentMethod,
      quote,
      paymentMethodName: paymentMethodRule(input.request.paymentMethod).name,
      phone: customer.phone,
      name: customer.name,
      email: customer.email,
      language,
      address,
      ip,
      trackingToken: token,
      confirmDeadline: new Date(at.getTime() + settings.confirmTimeoutHours * HOUR_MS),
      lineIds: quote.lines.map(() => ctx.newId()),
    });

    // 8. The event.
    const total = Number(quote.totalMinor);
    await tx.announce({
      type: 'order.created',
      entityType: 'order',
      entityId: orderId,
      entityVersion: 1,
      payload: { channel, itemCount: quote.lines.length, ...(Number.isSafeInteger(total) ? { total } : {}) },
    });

    // 9. Auto-confirm, unless this number has had an order returned (ORD-21).
    if (settings.autoConfirm && (await tx.phoneReturns(customer.phone)) === 0) {
      const created = await tx.order(orderId);
      if (created === undefined) throw new AppError('internal', 'orders.vanished');
      await applyAction(ctx, tx, input.storeId, created, 'confirm', { reason: 'auto_confirm' }, at, AUTO_CONFIRM);
    }

    const response: PlacedOrder = { ...placedOf(await tx.order(orderId), textIn(language, settings.manualPaymentInstructions, settings.manualPaymentInstructionsEn)), trackingToken: token };
    await tx.finishKey(input.checkoutSession, input.idempotencyKey, orderId, response);
    return response;
  });
}
