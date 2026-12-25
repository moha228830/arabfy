// Placing an order (spec 10.2), in ONE transaction and in a fixed order (the steps are in place-steps.ts):
//   1 the idempotency row (a second request waits for the first and takes its answer)
//   2 the abuse caps  3 the block list
//   4 the stock (by variant id)  5 the price and the coupon (checkout)  6 the order number and the order
//   7 the event  8 auto-confirm  9 the answer under the key.
// This file cleans what the shopper sent and runs the steps; the rules are the steps'.
import { createHash } from 'node:crypto';
import { AppError } from '../../../kernel/errors.ts';
import { isPaymentMethod } from '../domain/payment-methods.ts';
import type { PlacedOrder, Who } from '../domain/types.ts';
import type { QuoteRequest } from './checkout.ts';
import { isUuid, type OrdersContext } from './context.ts';
import { cleanAddress, cleanCustomer, mergeLines, requireChannel, requireIp, requireKey, requireLanguage } from './input.ts';
import type { AddressInput, CustomerInput } from '../domain/types.ts';
import { announceCreated, autoConfirm, checkCaps, checkNotBlocked, claimKey, finishKey, insertOrder, priceAndHold, reserveStock, type Placement } from './place-steps.ts';

export { IDEMPOTENCY_HOURS, MAX_ORDERS_PER_DEVICE_PER_HOUR, MAX_ORDERS_PER_IP_PER_HOUR, MAX_PENDING_PER_PHONE } from './place-steps.ts';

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

export async function placeOrder(ctx: OrdersContext, input: PlaceOrderInput): Promise<PlacedOrder> {
  requireKey(input.checkoutSession, input.idempotencyKey);
  const channel = requireChannel(input.channel);
  const language = requireLanguage(input.language);
  const ip = requireIp(input.ip);
  const lines = mergeLines(input.request.lines);
  if (!isUuid(input.request.zoneId)) throw new AppError('invalid', 'orders.zone_invalid');
  if (!isPaymentMethod(input.request.paymentMethod)) throw new AppError('invalid', 'orders.payment_method_invalid');
  const at = ctx.clock.now();

  return ctx.repository.inStore(input.storeId, { who: SHOPPER, at }, async (tx) => {
    const currency = await tx.currency();
    const customer = cleanCustomer(input.customer, currency);
    const address = cleanAddress(input.address);
    const placement: Placement = {
      storeId: input.storeId,
      orderId: ctx.newId(),
      trackingToken: trackingToken(ctx.random),
      at,
      session: input.checkoutSession,
      key: input.idempotencyKey,
      channel,
      language,
      ip,
      customer,
      address,
      request: { ...input.request, lines },
    };
    // The hash covers everything the shopper asked for, in the form the order will keep (the phone as normalised).
    const hash = createHash('sha256').update(canonical({ channel, language, customer, address, request: placement.request })).digest('hex');

    const claim = await claimKey(tx, placement, hash);
    if (claim.kind === 'replay') return claim.response;
    if (claim.kind === 'mismatch') throw new AppError('unprocessable', 'orders.idempotency_mismatch');
    const settings = await checkCaps(tx, placement);
    await checkNotBlocked(tx, customer.phone);
    await reserveStock(tx, placement);
    const quote = await priceAndHold(tx, placement, currency);
    await insertOrder(tx, ctx, placement, quote, settings);
    await announceCreated(tx, placement, quote);
    await autoConfirm(ctx, tx, placement, settings);
    return finishKey(tx, placement, settings);
  });
}
