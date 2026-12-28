// An order paid through a gateway before it exists (spec 18.3). The payments module owns the hold that waits for the
// money; this file is what it asks of orders, each on the one transaction it opened:
//   prepareOnline   the request cleaned, the order id fixed, the hash of what was asked
//   holdPrepared    the caps, the block list, the stock and the coupon use, as placing an order takes them (no order row)
//   createPaidOrder the order from the snapshot, confirmed and collected, when the money arrived
//   reserveAgain    the stock again, for money that came after the hold's time was up
// The three machines are not touched: the order is made, then confirmed and collected by the same actions as ever.
import { createHash } from 'node:crypto';
import { AppError } from '../../../kernel/errors.ts';
import { paidOnline } from '../domain/payment-methods.ts';
import type { OrderView, Who } from '../domain/types.ts';
import { applyAction } from './actions.ts';
import { type OrdersContext } from './context.ts';
import { cleanAddress, cleanCustomer, mergeLines, requireChannel, requireDelivery, requireIp, requireKey, requireLanguage } from './input.ts';
import type { OnlineTransaction } from './online-ports.ts';
import { quoteOf, requestDeliveryOf, requestLinesOf, snapshotOf, type OrderSnapshot } from './online-snapshot.ts';
import type { PlaceOrderInput } from './place.ts';
import { announceCreated, checkCaps, checkNotBlocked, insertOrder, priceAndHold, reserveStock, type Placement } from './place-steps.ts';
import { canonical } from './canonical.ts';

export type OnlineContext = Pick<OrdersContext, 'newId' | 'random'>;

const PAYMENT: Who = { kind: 'system', id: 'payment' };

export interface PreparedOnline {
  readonly placement: Placement;
  /** What was asked, hashed, so the same form submitted again with other content is told apart from a repeat. */
  readonly hash: string;
}

/** What a hold keeps and what the shopper is asked to pay. */
export interface HeldOrder {
  readonly orderId: string;
  readonly snapshot: OrderSnapshot;
  readonly totalMinor: bigint;
  readonly currency: string;
}

/** Cleans the request exactly as placing an order does; refuses a method that is not paid online. */
export async function prepareOnline(ctx: OnlineContext, tx: Pick<OnlineTransaction, 'currency'>, input: PlaceOrderInput, at: Date): Promise<PreparedOnline> {
  requireKey(input.checkoutSession, input.idempotencyKey);
  const channel = requireChannel(input.channel);
  const language = requireLanguage(input.language);
  const ip = requireIp(input.ip);
  const lines = mergeLines(input.request.lines);
  requireDelivery(input.request);
  const method = input.request.paymentMethod;
  if (!paidOnline(method)) throw new AppError('invalid', 'orders.payment_method_invalid');
  // Gift cards and points are not held while a gateway is paid: neither goes with a method paid online yet (spec 18.14).
  if ((input.request.giftCardCodes?.length ?? 0) > 0 || input.request.redeem !== undefined) throw new AppError('invalid', 'giftcards.not_online');
  const customer = cleanCustomer(input.customer, await tx.currency());
  const address = cleanAddress(input.address);
  const placement: Placement = {
    storeId: input.storeId,
    orderId: ctx.newId(),
    trackingToken: Buffer.from(ctx.random(16)).toString('base64url'),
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
  const hash = createHash('sha256').update(canonical({ channel, language, customer, address, request: placement.request })).digest('hex');
  return { placement, hash };
}

/**
 * Takes what the order will need, in the order placing an order takes it (the shopper's turn, the stock, the coupon),
 * and returns what the hold keeps. `afterCaps` runs once the shopper's turn is held: the holds count against the caps too.
 */
export async function holdPrepared(tx: OnlineTransaction, prepared: PreparedOnline, afterCaps: (who: { readonly phone: string; readonly ip: string }) => Promise<void>): Promise<HeldOrder> {
  const { placement } = prepared;
  const currency = await tx.currency();
  await checkCaps(tx, placement);
  await afterCaps({ phone: placement.customer.phone, ip: placement.ip });
  await checkNotBlocked(tx, placement.customer.phone);
  await reserveStock(tx, placement);
  const quote = await priceAndHold(tx, placement, currency);
  return { orderId: placement.orderId, snapshot: snapshotOf(placement, quote), totalMinor: quote.totalMinor, currency: quote.currency };
}

/**
 * Makes the order of a hold whose money arrived, confirms it and collects it: the stock and the coupon use are the
 * hold's already, so neither is taken here. `payment` is the gateway's reference and the key that makes the same capture
 * written once.
 */
export async function createPaidOrder(
  ctx: Pick<OrdersContext, 'newId'>,
  tx: OnlineTransaction,
  snapshot: OrderSnapshot,
  payment: { readonly providerRef: string; readonly idempotencyKey: string },
  at: Date,
  storeId: string,
): Promise<OrderView> {
  const quote = quoteOf(snapshot);
  const placement: Placement = {
    storeId,
    orderId: snapshot.orderId,
    trackingToken: snapshot.trackingToken,
    at,
    session: '',
    key: '',
    channel: snapshot.channel,
    language: snapshot.language,
    ip: snapshot.ip,
    customer: snapshot.customer,
    address: snapshot.address,
    request: { lines: requestLinesOf(snapshot), zoneId: snapshot.request.zoneId, paymentMethod: snapshot.request.paymentMethod, ...(snapshot.request.couponCode === undefined ? {} : { couponCode: snapshot.request.couponCode }), ...requestDeliveryOf(snapshot.request) },
  };
  await insertOrder(tx, ctx, placement, quote, await tx.settings());
  await announceCreated(tx, placement, quote);
  const created = await tx.order(placement.orderId);
  if (created === undefined) throw new AppError('internal', 'orders.vanished');
  const confirmed = await applyAction(ctx, tx, created, 'confirm', { reason: 'payment_received' }, at, PAYMENT);
  return applyAction(ctx, tx, confirmed, 'collect', { reason: 'payment_received', payment }, at, PAYMENT);
}

/** The stock of a hold's lines again; false when it is no longer there (nothing was taken). */
export function reserveAgain(tx: Pick<OnlineTransaction, 'reserveLate'>, snapshot: OrderSnapshot): Promise<boolean> {
  const lines = snapshot.request.lines;
  return tx.reserveLate({ orderId: snapshot.orderId, variantIds: lines.map((l) => l.variantId), quantities: lines.map((l) => l.quantity) }, PAYMENT);
}

