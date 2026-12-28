// The checkout session (spec 10.2): made on the store host from the cart, opened and submitted on the checkout
// host by its token. The token is 128 random bits kept as its SHA-256; the session holds the cart's lines as they
// were (a variant and a quantity each, never a price), lives two hours, and makes at most one order: the
// submit is ONE transaction that locks the session row, asks orders to place the order (which joins this
// transaction), then marks the session used and empties the cart. A submit that fails leaves the session as it was.
import type { Clock } from '../../../kernel/clock.ts';
import { AppError } from '../../../kernel/errors.ts';
import type { CurrencyCode } from '../../../kernel/money/currencies.ts';
import type { PlaceOrderInput, PlacedOrder } from '../../orders/index.ts';
import { isPaymentMethod, showsInstructions } from '../../orders/index.ts';
import type { PaymentMethod } from '../domain/quote.ts';
import { hashToken, viewOf, type CartNotice } from './cart.ts';
import { previewQuote, type PageDelivery, type PageLine, type PageTotals, type PageZone, type Selection } from './quote-preview.ts';
import type { ErrorKind } from '../../../kernel/errors.ts';
import type { SessionRepository, SessionRecord, SessionTx } from './session-ports.ts';
import type { StoreDirectory } from './ports.ts';
import type { CodeAttempts, VerifiedShopper } from './tenders.ts';

export const SESSION_HOURS = 2;
const HOUR_MS = 60 * 60 * 1000;
const TOKEN = /^[A-Za-z0-9_-]{22}$/u;
const SERVED: ReadonlySet<string> = new Set(['active', 'pending_review']);

export interface SessionsContext {
  readonly clock: Clock;
  readonly newId: () => string;
  readonly random: (size: number) => Uint8Array;
  readonly sessions: SessionRepository;
  readonly stores: StoreDirectory;
  readonly placeOrder: (input: PlaceOrderInput) => Promise<PlacedOrder>;
  /** Who may spend points, and the limit on wrong gift card codes (spec 18.14). */
  readonly shoppers: VerifiedShopper;
  readonly codeAttempts?: CodeAttempts | undefined;
}

/** What the checkout page prints. Every number is the server's; none was sent by a browser. */
export interface CheckoutView {
  /** The store the session belongs to: where the page sends the shopper back to. */
  readonly subdomain: string;
  readonly shop: { readonly nameAr: string; readonly nameEn: string };
  readonly currency: CurrencyCode;
  readonly lines: readonly PageLine[];
  readonly notices: readonly CartNotice[];
  readonly zones: readonly PageZone[];
  /** The ways to get the goods: the zone's methods, the pickup locations, the windows (spec 18.7). */
  readonly delivery: PageDelivery;
  readonly methods: readonly PaymentMethod[];
  /** The zone and the method the totals are for. */
  readonly zoneId: string | undefined;
  readonly method: PaymentMethod;
  /** Absent when there is nothing to buy or nowhere to deliver. */
  readonly totals: PageTotals | undefined;
  readonly formKey: string;
  /** The merchant's WhatsApp number, '' when none. */
  readonly whatsapp: string;
  /** Why the typed coupon does not apply (the totals are then without it); absent when none was typed or it applies. */
  readonly couponError: { readonly kind: ErrorKind; readonly code: string } | undefined;
  readonly giftError: { readonly kind: ErrorKind; readonly code: string } | undefined;
  /** The gift cards cover the total: the page asks for no payment method (spec 18.14). */
  readonly paidByGift: boolean;
}

/** What the shopper typed. Orders cleans and checks every field of it. */
export interface PlaceForm {
  readonly name: string;
  readonly phone: string;
  readonly email: string;
  readonly city: string;
  readonly line1: string;
  readonly line2: string;
  readonly notes: string;
  readonly zoneId: string;
  /** The zone's delivery method ('' is its own), the pickup location ('' is delivery) and the window ('' is none). */
  readonly methodId: string;
  readonly pickupId: string;
  readonly slotId: string;
  readonly method: string;
  readonly coupon: string;
  /** Gift card codes and points to spend, when typed (spec 18.14). */
  readonly giftCodes?: readonly string[] | undefined;
  readonly redeemPoints?: string | undefined;
  /** The consent box (spec 18.15): ticked is the only way a shopper says yes to marketing mail. */
  readonly marketingConsent?: boolean | undefined;
  /** The total the page showed, in minor units. Compared with the server's, never charged. */
  readonly seenTotal: string;
}

export interface PlaceRequest {
  readonly token: string;
  readonly idempotencyKey: string;
  readonly ip: string;
  readonly language: 'ar' | 'en';
  readonly form: PlaceForm;
}

export interface PlacedPage {
  readonly subdomain: string;
  readonly order: PlacedOrder;
}

/** The page's quote was made for the delivery the form carries: the same zone and method, or the same pickup location. */
function sameDelivery(quote: CheckoutView, form: PlaceForm): boolean {
  return quote.delivery.mode === 'pickup' ? quote.delivery.pickupId === form.pickupId.toLowerCase() : quote.zoneId === form.zoneId.toLowerCase() && quote.delivery.methodId === form.methodId.toLowerCase();
}

const notFound = (): AppError => new AppError('not_found', 'checkout.session_not_found');

function randomToken(ctx: SessionsContext): string {
  return Buffer.from(ctx.random(16)).toString('base64url');
}

/** Makes the session of the cart named by the cookie; undefined when there is no cart or it has nothing to buy. */
export async function startCheckout(ctx: SessionsContext, input: { readonly subdomain: string; readonly cartToken: string | undefined }): Promise<{ readonly token: string } | undefined> {
  const store = await ctx.stores.resolve(input.subdomain);
  if (store === undefined || !SERVED.has(store.status)) throw new AppError('not_found', 'store.not_found');
  if (input.cartToken === undefined || !TOKEN.test(input.cartToken)) return undefined;
  const cartToken = input.cartToken;
  return ctx.sessions.inStore(store.id, async (tx) => {
    if (await tx.storePaused()) throw new AppError('conflict', 'checkout.store_paused');
    const cart = await tx.lockCart(hashToken(cartToken));
    if (cart === undefined) return undefined;
    // Lines whose product went away or sold out are dropped here, as the cart page does.
    const at = ctx.clock.now();
    const view = await viewOf(tx, cart.id, at);
    if (view.lines.length === 0) return undefined;
    const token = randomToken(ctx);
    await tx.deleteOpenSessions(cart.id);
    await tx.insertSession({
      id: ctx.newId(),
      cartId: cart.id,
      tokenHash: hashToken(token),
      formKey: randomToken(ctx),
      lines: view.lines.map((l) => ({
        variantId: l.variantId,
        quantity: l.quantity,
        ...(l.addonOptionIds.length === 0 ? {} : { addonOptionIds: l.addonOptionIds }),
        ...(l.note === '' ? {} : { note: l.note }),
        ceiling: l.maxQuantity,
      })),
      at,
      expiresAt: new Date(at.getTime() + SESSION_HOURS * HOUR_MS),
    });
    return { token };
  });
}

interface Found {
  readonly storeId: string;
  readonly subdomain: string;
}

async function findStore(ctx: SessionsContext, token: string): Promise<Found & { readonly hash: string }> {
  if (!TOKEN.test(token)) throw notFound();
  const hash = hashToken(token);
  const found = await ctx.sessions.storeOfSession(hash);
  if (found === undefined || !SERVED.has(found.status)) throw notFound();
  return { storeId: found.storeId, subdomain: found.subdomain, hash };
}

function isOpen(session: SessionRecord | undefined, now: Date): session is SessionRecord {
  return session !== undefined && session.consumedAt === null && session.expiresAt.getTime() > now.getTime();
}

/** The page of a session: the preview of its lines for a selection, with the session's own form key. */
async function viewFor(tx: SessionTx, session: SessionRecord, subdomain: string, selection: Selection, now: Date): Promise<CheckoutView> {
  const preview = await previewQuote(tx, session.lines, selection, now);
  return {
    subdomain,
    shop: preview.shop,
    currency: preview.currency,
    lines: preview.lines,
    notices: preview.notices,
    zones: preview.zones,
    delivery: preview.delivery,
    methods: preview.methods,
    zoneId: preview.zone?.id,
    method: preview.method,
    totals: preview.totals,
    formKey: session.formKey,
    whatsapp: preview.whatsapp,
    couponError: preview.couponError,
    giftError: preview.giftError,
    paidByGift: preview.paidByGift,
  };
}

/** The points typed, when this request is proven to be a shopper's; anyone else is refused. */
async function redeemOf(ctx: SessionsContext, storeId: string, sessionId: string, typed: string | undefined): Promise<Selection['redeem']> {
  const text = (typed ?? '').trim();
  if (text === '' || text === '0') return undefined;
  const shopper = await ctx.shoppers.verified({ storeId, sessionId });
  if (shopper === undefined) throw new AppError('forbidden', 'loyalty.not_verified');
  if (!/^\d{1,12}$/u.test(text)) throw new AppError('invalid', 'loyalty.nothing_to_redeem');
  return { customerId: shopper.customerId, points: BigInt(text) };
}

const typedCodes = (codes: readonly string[] | undefined): readonly string[] => (codes ?? []).map((c) => c.trim()).filter((c) => c !== '');

const TOO_MANY = { kind: 'limit', code: 'giftcards.too_many_attempts' } as const;

/** The quote for a selection, behind the limit on wrong codes: past it no code is even looked at. */
async function guardedView(ctx: SessionsContext, tx: SessionTx, storeId: string, session: SessionRecord, subdomain: string, selection: Selection): Promise<CheckoutView> {
  const who = { cart: `${storeId}:${session.cartId ?? session.id}`, ip: selection.ip ?? '' };
  const hasCodes = typedCodes(selection.giftCodes).length > 0;
  const blocked = hasCodes && ctx.codeAttempts?.blocked(who) === true;
  const redeem = await redeemOf(ctx, storeId, session.id, selection.redeemPoints);
  const view = await viewFor(tx, session, subdomain, { ...selection, redeem, ...(blocked ? { giftCodes: [] } : {}) }, ctx.clock.now());
  if (view.giftError?.code === 'giftcards.code_invalid') ctx.codeAttempts?.failed(who);
  return blocked ? { ...view, giftError: TOO_MANY } : view;
}

/** The checkout page of a session that is still open. A token that is unknown, expired or used is `not_found`. */
export async function openCheckout(ctx: SessionsContext, token: string, selection: Selection = {}): Promise<CheckoutView> {
  const { storeId, subdomain, hash } = await findStore(ctx, token);
  return ctx.sessions.inStore(storeId, async (tx) => {
    const session = await tx.lockSession(hash);
    if (!isOpen(session, ctx.clock.now())) throw notFound();
    return guardedView(ctx, tx, storeId, session, subdomain, selection);
  });
}

/**
 * Places the order of the session, once. The same idempotency key asked again (a double click, a reload of the
 * answer) gets the same order; another key on a session that made its order, or any key on one that expired, is
 * `not_found`.
 */
export async function placeFromSession(ctx: SessionsContext, request: PlaceRequest): Promise<PlacedPage> {
  const { storeId, subdomain, hash } = await findStore(ctx, request.token);
  const key = request.idempotencyKey;
  const form = request.form;
  return ctx.sessions.inStore(storeId, async (tx) => {
    const now = ctx.clock.now();
    const session = await tx.lockSession(hash);
    if (session === undefined) throw notFound();
    const used = session.consumedAt !== null;
    if (used ? session.consumedKey !== key : !isOpen(session, now)) throw notFound();
    const method = isPaymentMethod(form.method) ? form.method : undefined;
    if (method === undefined) throw new AppError('invalid', 'orders.payment_method_invalid');
    if (!used) {
      if (await tx.storePaused()) throw new AppError('conflict', 'checkout.store_paused');
      if ((await tx.activeZones()).length === 0 && (await tx.pickupLocations()).length === 0) throw new AppError('invalid', 'checkout.no_zones');
      // What the shopper saw is what they pay: the same quote, now. A method the store does not offer for this total is refused; a total they saw that is not this one stops the order.
      const quote = await guardedView(ctx, tx, storeId, session, subdomain, { zoneId: form.zoneId, methodId: form.methodId, pickupId: form.pickupId, slotId: form.slotId, method, coupon: form.coupon, phone: form.phone, giftCodes: form.giftCodes, redeemPoints: form.redeemPoints, ip: request.ip });
      // A code that does not apply stops the order: the shopper is never charged what they meant a card to pay.
      if (quote.giftError !== undefined) throw new AppError(quote.giftError.kind, quote.giftError.code);
      if (!quote.paidByGift && !quote.methods.includes(method)) throw new AppError('invalid', showsInstructions(method) ? 'pages.manual_unavailable' : 'pages.method_unavailable');
      if (form.seenTotal !== '' && quote.couponError === undefined && sameDelivery(quote, form) && quote.totals !== undefined && quote.totals.totalMinor !== form.seenTotal) {
        throw new AppError('conflict', 'pages.total_changed');
      }
    }
    // The order takes the visit session of this cart (spec 18.11): the database copies it from this name.
    await tx.attributeOrder(session.cartId);
    const codes = typedCodes(form.giftCodes);
    const redeem = await redeemOf(ctx, storeId, session.id, form.redeemPoints);
    const order = await ctx.placeOrder({
      storeId,
      checkoutSession: session.id,
      idempotencyKey: key,
      ip: request.ip,
      channel: 'online_store',
      language: request.language,
      customer: { name: form.name, phone: form.phone, email: form.email },
      address: { city: form.city, line1: form.line1, line2: form.line2, notes: form.notes },
      request: {
        lines: session.lines,
        zoneId: form.zoneId,
        paymentMethod: method,
        ...(form.coupon.trim() === '' ? {} : { couponCode: form.coupon.trim() }),
        ...(form.pickupId === '' ? (form.methodId === '' ? {} : { methodId: form.methodId }) : { pickup: { locationId: form.pickupId } }),
        ...(form.slotId === '' ? {} : { slotId: form.slotId }),
        ...(codes.length === 0 ? {} : { giftCardCodes: codes }),
        ...(redeem === undefined ? {} : { redeem }),
      },
    });
    if (form.marketingConsent === true) await tx.recordMarketingConsent(order.orderId, now);
    if (!used) {
      await tx.consumeSession(session.id, key, now);
      if (session.cartId !== null) {
        await tx.clearCart(session.cartId);
        // An order made of a cart that was brought back from a recovery link is counted for the link (spec 18.6).
        await tx.markRecoveredOrder(session.cartId, order.orderId);
      }
    }
    return { subdomain, order };
  });
}

/** Deletes the sessions that ended before now. Unscheduled: the worker will call it, like the cart sweeper. */
export async function sweepSessions(ctx: SessionsContext): Promise<number> {
  const before = ctx.clock.now();
  let removed = 0;
  for (const storeId of await ctx.sessions.storesWithExpiredSessions(before)) removed += await ctx.sessions.inStore(storeId, (tx) => tx.deleteExpiredSessions(before));
  return removed;
}
