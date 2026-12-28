// The steps of placing an order (spec 10.2), each a function on the part of the transaction it uses, in the
// order place.ts runs them: 1 the idempotency row, 2 the abuse caps, 3 the block list, 4 the stock, 5 the price
// and the coupon, 6 the order number and the order with its snapshot, 7 the event, 8 auto-confirm, 9 the answer.
// The locks are taken in that order and no other, so two orders crossing cannot deadlock.
import { AppError } from '../../../kernel/errors.ts';
import { textIn } from '../../../kernel/localized-text.ts';
import { isCollected } from '../domain/machines.ts';
import { GIFT_ONLY_METHOD, paymentMethodRule, showsInstructions } from '../domain/payment-methods.ts';
import type { AddressInput, Channel, Language, OrderSettings, PlacedOrder, Who } from '../domain/types.ts';
import { applyAction } from './actions.ts';
import type { HoldPort, Quote, QuoteRequest, RequestedLine } from './checkout.ts';
import { isUuid, type OrdersContext } from './context.ts';
import type { CleanCustomer } from './input.ts';
import type { EventSink, KeyClaim, MoveTransaction, OrderSettingsPort, OrderStore, PlacementGuards, StockPort } from './ports.ts';

/** The caps of spec 10.2. The quantity cap and the timeout are the merchant's own settings. */
export const MAX_PENDING_PER_PHONE = 3;
/** One device (an address AND a number together) may place five orders an hour; one address, whoever orders from it, thirty. */
export const MAX_ORDERS_PER_DEVICE_PER_HOUR = 5;
export const MAX_ORDERS_PER_IP_PER_HOUR = 30;
export const IDEMPOTENCY_HOURS = 24;
const HOUR_MS = 60 * 60 * 1000;

export const GIFT_METHOD_NAME = { ar: 'بطاقة هدية', en: 'Gift card' } as const;

const AUTO_CONFIRM: Who = { kind: 'system', id: 'auto_confirm' };

/** What one placement carries from step to step: the request as the shopper made it, cleaned. */
export interface Placement {
  readonly storeId: string;
  readonly orderId: string;
  readonly trackingToken: string;
  readonly at: Date;
  /** The checkout session and the idempotency key: the scope and the name of this placement's row. */
  readonly session: string;
  readonly key: string;
  readonly channel: Channel;
  readonly language: Language;
  readonly ip: string;
  readonly customer: CleanCustomer;
  readonly address: AddressInput;
  /** The lines merged by variant; the zone, the method and the coupon as typed. */
  readonly request: QuoteRequest;
}

/** 1. The idempotency row, before any work: a second request with the same key waits for the first and takes its answer. */
export function claimKey(tx: Pick<PlacementGuards, 'claimKey'>, placement: Placement, hash: string): Promise<KeyClaim> {
  return tx.claimKey({ session: placement.session, key: placement.key, hash, expiresAt: new Date(placement.at.getTime() + IDEMPOTENCY_HOURS * HOUR_MS) });
}

/** Seconds until the oldest of `placed` leaves the hour, so one place is free again. */
function secondsUntilFree(placed: readonly Date[], cap: number, at: Date): number {
  const oldestToLeave = placed[placed.length - cap] ?? at;
  return Math.max(1, Math.ceil((oldestToLeave.getTime() + HOUR_MS - at.getTime()) / 1000));
}

/** ORD-16: the device's cap first (it is the tighter one), then the address's ceiling. The refusal says how long to wait. */
export async function requireWithinHourlyCaps(tx: Pick<PlacementGuards, 'placedTimes'>, who: { readonly ip: string; readonly phone: string; readonly at: Date }): Promise<void> {
  const since = new Date(who.at.getTime() - HOUR_MS);
  for (const [phone, cap] of [[who.phone, MAX_ORDERS_PER_DEVICE_PER_HOUR], [undefined, MAX_ORDERS_PER_IP_PER_HOUR]] as const) {
    const placed = await tx.placedTimes(who.ip, phone, since);
    if (placed.length >= cap) throw new AppError('limit', 'orders.ip_cap', { details: { retryAfterSeconds: secondsUntilFree(placed, cap, who.at) } });
  }
}

/** 2. The abuse caps, counted under the shopper's own turn so two orders at once cannot both pass. Answers the merchant's settings it read. */
export async function checkCaps(tx: Pick<OrderSettingsPort, 'settings'> & PlacementGuards, placement: Placement): Promise<OrderSettings> {
  const settings = await tx.settings();
  await tx.lockShopper(placement.customer.phone, placement.ip);
  if ((await tx.pendingFor(placement.customer.phone)) >= MAX_PENDING_PER_PHONE) throw new AppError('limit', 'orders.phone_pending_cap');
  await requireWithinHourlyCaps(tx, { ip: placement.ip, phone: placement.customer.phone, at: placement.at });
  if (placement.request.lines.some((l) => l.quantity > Math.max(settings.lineQuantityCap, l.ceiling ?? 0))) throw new AppError('invalid', 'orders.quantity_cap', { details: { cap: settings.lineQuantityCap } });
  return settings;
}

/** 3. The block list. */
export async function checkNotBlocked(tx: Pick<PlacementGuards, 'isBlocked'>, phone: string): Promise<void> {
  if (await tx.isBlocked(phone)) throw new AppError('forbidden', 'orders.phone_blocked');
}

/** 4. The stock, the variants in the order of their id. */
export function reserveStock(tx: Pick<StockPort, 'reserve'>, placement: Placement): Promise<void> {
  const lines: readonly RequestedLine[] = placement.request.lines;
  return tx.reserve({ orderId: placement.orderId, variantIds: lines.map((l) => l.variantId), quantities: lines.map((l) => l.quantity) });
}

/** The add-ons a quote line carries are the ones the line asked for: the same options, no more and no fewer. */
function sameAddons(priced: Quote['lines'][number]['addons'], asked: readonly string[] | undefined): boolean {
  const have = (priced ?? []).map((a) => a.optionId.toLowerCase()).toSorted();
  const want = [...new Set((asked ?? []).map((id) => id.toLowerCase()))].toSorted();
  return have.length === want.length && have.every((id, i) => id === want[i]);
}

/** The tax a quote carries adds up: a share and a tax for each line, the parts make the whole, and only exclusive prices add it to the total. */
function taxSound(quote: Quote): boolean {
  const tax = quote.tax;
  if (tax === undefined) return true;
  return (
    tax.lines.length === quote.lines.length &&
    tax.taxMinor === tax.lines.reduce((sum, l) => sum + l.taxMinor, 0n) + tax.deliveryTaxMinor + tax.codFeeTaxMinor &&
    tax.taxAddedMinor === (tax.inclusive ? 0n : tax.taxMinor) &&
    tax.lines.reduce((sum, l) => sum + l.discountShareMinor, 0n) === quote.discountMinor &&
    tax.taxMinor <= quote.totalMinor
  );
}

/** What checkout returned must be what orders asked for: the same variants and quantities, and sums that add up. */
export function assertQuote(quote: Quote, wanted: readonly RequestedLine[], currency: string): void {
  const sums = quote.lines.reduce((sum, l) => sum + l.lineTotalMinor, 0n);
  const sameLines =
    quote.lines.length === wanted.length &&
    quote.lines.every(
      (l, i) =>
        l.variantId.toLowerCase() === wanted[i]?.variantId &&
        l.quantity === wanted[i].quantity &&
        sameAddons(l.addons, wanted[i].addonOptionIds) &&
        l.lineTotalMinor === l.unitPriceMinor * BigInt(l.quantity),
    );
  const total = quote.subtotalMinor - quote.discountMinor + quote.deliveryMinor + quote.codFeeMinor + (quote.tax?.taxAddedMinor ?? 0n);
  const zoneKept = (quote.zoneNameAr !== '' || quote.zoneNameEn !== '') && quote.zoneNameAr.length <= 100 && quote.zoneNameEn.length <= 100 && quote.zoneFeeMinor >= 0n;
  const sound =
    sameLines &&
    quote.currency === currency &&
    sums === quote.subtotalMinor &&
    total === quote.totalMinor &&
    [quote.subtotalMinor, quote.discountMinor, quote.deliveryMinor, quote.codFeeMinor, quote.totalMinor].every((m) => m >= 0n) &&
    (quote.giftMinor ?? 0n) >= 0n &&
    (quote.giftMinor ?? 0n) <= quote.totalMinor &&
    (isUuid(quote.zoneId) || (quote.delivery?.mode === 'pickup' && quote.zoneId === '')) &&
    zoneKept &&
    taxSound(quote);
  if (!sound) throw new AppError('internal', 'orders.quote_invalid');
}

/** 5. The price and the coupon, by checkout, on this transaction; checked against what was asked for. */
export async function priceAndHold(tx: HoldPort, placement: Placement, currency: string): Promise<Quote> {
  const quote = await tx.priceAndHold(placement.orderId, { ...placement.request, customerPhone: placement.customer.phone, shopper: placement.channel === 'online_store' });
  assertQuote(quote, placement.request.lines, currency);
  return quote;
}

/** 6. The number, last of the locks, then the order with its snapshot (the zone and the method as they are today). */
export async function insertOrder(tx: Pick<OrderStore, 'nextNumber' | 'insertOrder'>, ctx: Pick<OrdersContext, 'newId'>, placement: Placement, quote: Quote, settings: OrderSettings): Promise<number> {
  const number = await tx.nextNumber();
  // Cards that cover the whole order leave no method to choose: it is filed as a payment already made (spec 18.14).
  const method = quote.paidByGift === true ? GIFT_ONLY_METHOD : placement.request.paymentMethod;
  await tx.insertOrder({
    id: placement.orderId,
    number,
    channel: placement.channel,
    paymentMethod: method,
    quote,
    paymentMethodName: quote.paidByGift === true ? GIFT_METHOD_NAME : paymentMethodRule(method).name,
    phone: placement.customer.phone,
    name: placement.customer.name,
    email: placement.customer.email,
    language: placement.language,
    address: placement.address,
    ip: placement.ip,
    trackingToken: placement.trackingToken,
    confirmDeadline: new Date(placement.at.getTime() + settings.confirmTimeoutHours * HOUR_MS),
    lineIds: quote.lines.map(() => ctx.newId()),
  });
  return number;
}

/** 7. The event: it commits or rolls back with the order. */
export function announceCreated(tx: EventSink, placement: Placement, quote: Quote): Promise<void> {
  const total = Number(quote.totalMinor);
  return tx.announce({
    type: 'order.created',
    entityType: 'order',
    entityId: placement.orderId,
    entityVersion: 1,
    payload: { channel: placement.channel, itemCount: quote.lines.length, ...(Number.isSafeInteger(total) ? { total } : {}) },
  });
}

/** 8. Auto-confirm, unless this number has had an order returned (ORD-21). */
export async function autoConfirm(ctx: Pick<OrdersContext, 'newId'>, tx: MoveTransaction & Pick<PlacementGuards, 'phoneReturns'>, placement: Placement, settings: OrderSettings): Promise<void> {
  if (!settings.autoConfirm || (await tx.phoneReturns(placement.customer.phone)) !== 0) return;
  const created = await tx.order(placement.orderId);
  if (created === undefined) throw new AppError('internal', 'orders.vanished');
  await applyAction(ctx, tx, created, 'confirm', { reason: 'auto_confirm' }, placement.at, AUTO_CONFIRM);
}

/** 8, for an order gift cards paid whole: nothing is left to wait for, so it is confirmed and its money taken at once (spec 18.14). */
export async function settleByGift(ctx: Pick<OrdersContext, 'newId'>, tx: MoveTransaction, placement: Placement): Promise<void> {
  for (const action of ['confirm', 'collect'] as const) {
    const order = await tx.order(placement.orderId);
    if (order === undefined) throw new AppError('internal', 'orders.vanished');
    await applyAction(ctx, tx, order, action, { reason: 'gift_card' }, placement.at, { kind: 'system', id: 'gift_card' });
  }
}

/** What the shopper is told: the order as it now stands, and for a manual payment what the merchant wrote. */
export function placedOf(order: Awaited<ReturnType<OrderStore['order']>>, instructions: string, trackingToken: string): PlacedOrder {
  if (order === undefined) throw new AppError('internal', 'orders.vanished');
  return {
    orderId: order.id,
    number: order.number,
    trackingToken,
    status: order.status,
    fulfilmentStatus: order.fulfilmentStatus,
    paymentStatus: order.paymentStatus,
    paymentMethod: order.paymentMethod,
    currency: order.currency,
    totalMinor: order.totalMinor,
    paymentInstructions: showsInstructions(order.paymentMethod) && instructions !== '' ? instructions : null,
  };
}

/** 9. The answer, kept under the key so a second request gets the same one. */
export async function finishKey(tx: Pick<OrderStore, 'order'> & Pick<PlacementGuards, 'finishKey'>, placement: Placement, settings: OrderSettings): Promise<PlacedOrder> {
  const instructions = textIn(placement.language, settings.manualPaymentInstructions, settings.manualPaymentInstructionsEn);
  const order = await tx.order(placement.orderId);
  // An order gift cards paid has nothing left for the shopper to do.
  const response = placedOf(order, order !== undefined && isCollected(order.paymentStatus) ? '' : instructions, placement.trackingToken);
  await tx.finishKey(placement.session, placement.key, placement.orderId, response);
  return response;
}
