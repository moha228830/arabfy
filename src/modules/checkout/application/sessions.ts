// The checkout session (spec 10.2): made on the store host from the cart, opened and submitted on the checkout
// host by its token. The token is 128 random bits kept as its SHA-256; the session holds the cart's lines as they
// were (a variant and a quantity each, never a price), lives two hours, and makes at most one order: the
// submit is ONE transaction that locks the session row, asks orders to place the order (which joins this
// transaction), then marks the session used and empties the cart. A submit that fails leaves the session as it was.
import type { Clock } from '../../../kernel/clock.ts';
import { AppError } from '../../../kernel/errors.ts';
import { isCurrencyCode, type CurrencyCode } from '../../../kernel/money/currencies.ts';
import type { PlaceOrderInput, PlacedOrder } from '../../orders/index.ts';
import { computeQuote, type PricedLine } from '../domain/totals.ts';
import type { PaymentMethod } from '../domain/quote.ts';
import { hashToken, viewOf, type CartNotice } from './cart.ts';
import { previewCoupon } from './coupon-preview.ts';
import type { ErrorKind } from '../../../kernel/errors.ts';
import type { SessionRepository, SessionRecord, SessionTx, ShopFacts } from './session-ports.ts';
import type { StoreDirectory } from './ports.ts';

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
}

export interface PageLine {
  readonly variantId: string;
  readonly titleAr: string;
  readonly titleEn: string;
  readonly variantTitleAr: string;
  readonly variantTitleEn: string;
  readonly imageSrc: string | null;
  readonly quantity: number;
  readonly unitPriceMinor: string;
  readonly lineTotalMinor: string;
}

export interface PageZone {
  readonly id: string;
  readonly nameAr: string;
  readonly nameEn: string;
  readonly feeMinor: string;
}

export interface PageTotals {
  readonly discountMinor: string;
  readonly subtotalMinor: string;
  readonly deliveryMinor: string;
  readonly codFeeMinor: string;
  readonly totalMinor: string;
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
}

export interface Selection {
  readonly zoneId?: string | undefined;
  readonly method?: string | undefined;
  readonly coupon?: string | undefined;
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
  readonly method: string;
  readonly coupon: string;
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
      lines: view.lines.map((l) => ({ variantId: l.variantId, quantity: l.quantity })),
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

/** Manual payment is offered when the merchant wrote instructions in either language. */
function manualUnavailable(facts: Pick<ShopFacts, 'manualInstructionsAr' | 'manualInstructionsEn'>): boolean {
  return facts.manualInstructionsAr.trim() === '' && facts.manualInstructionsEn.trim() === '';
}

async function viewFor(tx: SessionTx, session: SessionRecord, subdomain: string, selection: Selection, now: Date): Promise<CheckoutView> {
  const facts = await tx.shopFacts();
  if (facts.currency === undefined || !isCurrencyCode(facts.currency)) throw new AppError('internal', 'checkout.store_currency_missing');
  const currency = facts.currency;
  const found = new Map((await tx.variants(session.lines.map((l) => l.variantId))).map((f) => [f.variantId, f]));
  const lines: PageLine[] = [];
  const priced: PricedLine[] = [];
  const notices: CartNotice[] = [];
  for (const line of session.lines) {
    const f = found.get(line.variantId);
    if (f === undefined) continue;
    if (!f.published) notices.push({ code: 'checkout.cart_line_removed_unavailable', variantId: f.variantId, titleAr: f.titleAr, titleEn: f.titleEn });
    else if (f.available === 0) notices.push({ code: 'checkout.cart_line_removed_sold_out', variantId: f.variantId, titleAr: f.titleAr, titleEn: f.titleEn });
    else {
      lines.push({
        variantId: f.variantId,
        titleAr: f.titleAr,
        titleEn: f.titleEn,
        variantTitleAr: f.variantTitleAr,
        variantTitleEn: f.variantTitleEn,
        imageSrc: f.imageSrc,
        quantity: line.quantity,
        unitPriceMinor: f.priceMinor.toString(),
        lineTotalMinor: (f.priceMinor * BigInt(line.quantity)).toString(),
      });
      priced.push({ variantId: f.variantId, productId: f.productId, quantity: line.quantity, unitPriceMinor: f.priceMinor, titleAr: f.titleAr, titleEn: f.titleEn, variantTitleAr: f.variantTitleAr, variantTitleEn: f.variantTitleEn, sku: f.sku });
    }
  }
  const zones = await tx.activeZones();
  const methods: PaymentMethod[] = manualUnavailable(facts) ? ['cod'] : ['cod', 'manual'];
  const zone = zones.find((z) => z.id === selection.zoneId?.toLowerCase()) ?? zones[0];
  const method = methods.find((m) => m === selection.method) ?? 'cod';
  const coupon = await previewCoupon(tx, selection.coupon, now);
  const totals =
    zone === undefined || priced.length === 0
      ? undefined
      : computeQuote({ currency, lines: priced, zone: { id: zone.id, feeMinor: zone.feeMinor, freeThresholdMinor: zone.freeThresholdMinor }, coupon: coupon.kind === 'applied' ? coupon.coupon : undefined, paymentMethod: method, cod: await tx.codSettings() });
  return {
    subdomain,
    shop: { nameAr: facts.nameAr, nameEn: facts.nameEn },
    currency,
    lines,
    notices,
    zones: zones.map((z) => ({ id: z.id, nameAr: z.nameAr, nameEn: z.nameEn, feeMinor: z.feeMinor.toString() })),
    methods,
    zoneId: zone?.id,
    method,
    totals:
      totals === undefined
        ? undefined
        : { discountMinor: totals.discountMinor.toString(), subtotalMinor: totals.subtotalMinor.toString(), deliveryMinor: totals.deliveryMinor.toString(), codFeeMinor: totals.codFeeMinor.toString(), totalMinor: totals.totalMinor.toString() },
    formKey: session.formKey,
    whatsapp: facts.whatsappNumber,
    couponError: coupon.kind === 'refused' ? { kind: coupon.error.kind, code: coupon.error.code } : undefined,
  };
}

/** The checkout page of a session that is still open. A token that is unknown, expired or used is `not_found`. */
export async function openCheckout(ctx: SessionsContext, token: string, selection: Selection = {}): Promise<CheckoutView> {
  const { storeId, subdomain, hash } = await findStore(ctx, token);
  return ctx.sessions.inStore(storeId, async (tx) => {
    const session = await tx.lockSession(hash);
    if (!isOpen(session, ctx.clock.now())) throw notFound();
    return viewFor(tx, session, subdomain, selection, ctx.clock.now());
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
    const method = form.method === 'cod' || form.method === 'manual' ? form.method : undefined;
    if (method === undefined) throw new AppError('invalid', 'orders.payment_method_invalid');
    if (!used) {
      if (await tx.storePaused()) throw new AppError('conflict', 'checkout.store_paused');
      if ((await tx.activeZones()).length === 0) throw new AppError('invalid', 'checkout.no_zones');
      if (method === 'manual' && manualUnavailable(await tx.shopFacts())) throw new AppError('invalid', 'pages.manual_unavailable');
      // What the shopper saw is what they pay: the same quote, now. A total they saw that is not this one stops the order.
      const quote = await viewFor(tx, session, subdomain, { zoneId: form.zoneId, method, coupon: form.coupon }, now);
      if (form.seenTotal !== '' && quote.couponError === undefined && quote.zoneId === form.zoneId.toLowerCase() && quote.totals !== undefined && quote.totals.totalMinor !== form.seenTotal) {
        throw new AppError('conflict', 'pages.total_changed');
      }
    }
    const order = await ctx.placeOrder({
      storeId,
      checkoutSession: session.id,
      idempotencyKey: key,
      ip: request.ip,
      channel: 'online_store',
      language: request.language,
      customer: { name: form.name, phone: form.phone, email: form.email },
      address: { city: form.city, line1: form.line1, line2: form.line2, notes: form.notes },
      request: { lines: session.lines, zoneId: form.zoneId, paymentMethod: method, ...(form.coupon.trim() === '' ? {} : { couponCode: form.coupon.trim() }) },
    });
    if (!used) {
      await tx.consumeSession(session.id, key, now);
      if (session.cartId !== null) await tx.clearCart(session.cartId);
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
