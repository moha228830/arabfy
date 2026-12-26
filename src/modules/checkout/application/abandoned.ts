// Abandoned carts (spec 18.6, ABN-1..4). A shopper who gives a phone or an e-mail at the store's cart door and then
// leaves is reachable by the merchant: after an hour of silence the cart is marked abandoned, with a recovery link.
// The link puts the lines back into the cart of whoever opens it (a copy: the link never opens the cart itself and
// never shows who the shopper is). An order that comes of a recovered cart is counted.
//
// The marking is a background job. Every store gets a small batch in turn, round after round, so a store with
// thousands of carts never makes a small store wait for its turn; a time budget ends a run that has too much to do,
// and the rest is left for the next.
import { AppError } from '../../../kernel/errors.ts';
import { isCurrencyCode } from '../../../kernel/money/currencies.ts';
import { normalizePhoneFor } from '../../../kernel/phone.ts';
import { asActor, type CheckoutContext } from './context.ts';
import { hashToken, withCart, type CartResult, type CartRequest } from './cart.ts';
import type { AbandonedCart, AbandonedSummary } from './ports.ts';

/** How long a cart with a contact must lie untouched before it counts as abandoned. */
export const ABANDON_AFTER_MS = 60 * 60 * 1000;
/** Carts marked per store in one round. */
export const ABANDON_BATCH = 50;
/** The most a run works for before it hands the rest to the next. */
export const ABANDON_BUDGET_MS = 20_000;
const MAX_ROUNDS = 1000;

export interface DetectOptions {
  readonly batch?: number;
  readonly budgetMs?: number;
  readonly olderThanMs?: number;
}

export interface Detected {
  readonly stores: number;
  readonly carts: number;
  readonly rounds: number;
  /** The run stopped for its time, with stores still to do. */
  readonly partial: boolean;
}

export async function detectAbandonedCarts(ctx: CheckoutContext, options: DetectOptions = {}): Promise<Detected> {
  const batch = options.batch ?? ABANDON_BATCH;
  const started = ctx.clock.now().getTime();
  const budgetMs = options.budgetMs ?? ABANDON_BUDGET_MS;
  const before = new Date(started - (options.olderThanMs ?? ABANDON_AFTER_MS));
  const stores = await ctx.repository.storesWithAbandonableCarts(before);
  let pending = [...stores];
  let carts = 0;
  let rounds = 0;
  while (pending.length > 0 && rounds < MAX_ROUNDS) {
    if (rounds > 0 && ctx.clock.now().getTime() - started >= budgetMs) return { stores: stores.length, carts, rounds, partial: true };
    rounds += 1;
    const still: string[] = [];
    for (const storeId of pending) {
      const marked = await ctx.repository.inStore(storeId, (tx) => tx.markAbandoned(before, batch, () => Buffer.from(ctx.random(16)).toString('base64url'), ctx.clock.now()));
      carts += marked;
      // A store that gave a full batch may have more: it takes its turn again after the others.
      if (marked >= batch) still.push(storeId);
    }
    pending = still;
  }
  return { stores: stores.length, carts, rounds, partial: pending.length > 0 };
}

export interface ContactInput extends CartRequest {
  readonly phone?: string | undefined;
  readonly email?: string | undefined;
}

const EMAIL = /^[^\s@]+@[^\s@]+$/u;

/** The contact a shopper leaves at the cart door: a phone (made the same as an order's) or an e-mail. Anything else is refused. */
export async function saveCartContact(ctx: CheckoutContext, input: ContactInput): Promise<void> {
  const phoneText = (input.phone ?? '').trim();
  const emailText = (input.email ?? '').trim().toLowerCase();
  if (phoneText === '' && emailText === '') throw new AppError('invalid', 'checkout.contact_required');
  if (emailText !== '' && (emailText.length > 254 || !EMAIL.test(emailText))) throw new AppError('invalid', 'checkout.contact_email_invalid');
  await withCart(ctx, input, async (tx, found, at) => {
    if (found.cartId === undefined) throw new AppError('conflict', 'checkout.contact_no_cart');
    const currency = await tx.currency();
    if (currency === undefined || !isCurrencyCode(currency)) throw new AppError('internal', 'checkout.store_currency_missing');
    const phone = phoneText === '' ? undefined : normalizePhoneFor(phoneText, currency);
    if (phone === null) throw new AppError('invalid', 'checkout.contact_phone_invalid');
    await tx.saveContact(found.cartId, { phone, email: emailText === '' ? undefined : emailText }, at);
    return found;
  });
}

export interface RecoverInput extends CartRequest {
  /** The token of the link. */
  readonly recovery: string;
}

const RECOVERY = /^[A-Za-z0-9_-]{22}$/u;

/** Brings the lines of an abandoned cart into the visitor's cart (made if they have none), the same lines however often the link is opened. */
export async function recoverCart(ctx: CheckoutContext, input: RecoverInput): Promise<CartResult> {
  if (!RECOVERY.test(input.recovery)) throw new AppError('not_found', 'checkout.recovery_unknown');
  return withCart(ctx, input, async (tx, found, at) => {
    const abandoned = await tx.cartByRecovery(input.recovery);
    if (abandoned === undefined || abandoned.lines.length === 0) throw new AppError('not_found', 'checkout.recovery_unknown');
    let { cartId, token } = found;
    if (cartId === undefined) {
      cartId = ctx.newId();
      token = Buffer.from(ctx.random(16)).toString('base64url');
      await tx.createCart({ id: cartId, tokenHash: hashToken(token), at });
    }
    if (cartId !== abandoned.id) {
      // A line is its variant with its add-ons and note (spec 18.5): the same variant with other add-ons is another line.
      const have = new Set((await tx.lines(cartId)).map((l) => `${l.variantId}|${l.lineKey}`));
      for (const line of abandoned.lines) {
        const ref = { cartId, variantId: line.variantId, lineKey: line.lineKey, quantity: line.quantity, at };
        if (have.has(`${line.variantId}|${line.lineKey}`)) await tx.setLine(ref);
        else await tx.addToLine({ ...ref, addonOptionIds: line.addonOptionIds, note: line.note });
      }
    }
    await tx.markRecovered(abandoned.id, cartId, at);
    return { cartId, token };
  });
}

export interface AbandonedCartView {
  readonly id: string;
  readonly phone: string | null;
  readonly email: string | null;
  readonly abandonedAt: Date;
  /** The path of the recovery link on the store's own address. */
  readonly recoveryPath: string;
  readonly currency: string;
  readonly valueMinor: string;
  readonly lines: readonly { readonly variantId: string; readonly titleAr: string; readonly titleEn: string; readonly variantTitleAr: string; readonly variantTitleEn: string; readonly quantity: number; readonly unitPriceMinor: string }[];
  readonly recoveredAt: Date | null;
  readonly recoveredOrderId: string | null;
}

export interface AbandonedList {
  readonly items: readonly AbandonedCartView[];
  readonly next: string | undefined;
  readonly summary: AbandonedSummary;
}

function viewOf(cart: AbandonedCart, currency: string): AbandonedCartView {
  const value = cart.lines.reduce((sum, l) => sum + l.unitPriceMinor * BigInt(l.quantity), 0n);
  return {
    id: cart.id,
    phone: cart.phone,
    email: cart.email,
    abandonedAt: cart.abandonedAt,
    recoveryPath: `/cart/recover/${cart.recoveryToken}`,
    currency,
    valueMinor: value.toString(),
    lines: cart.lines.map((l) => ({ ...l, unitPriceMinor: l.unitPriceMinor.toString() })),
    recoveredAt: cart.recoveredAt,
    recoveredOrderId: cart.recoveredOrderId,
  };
}

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

export async function listAbandonedCarts(ctx: CheckoutContext, actor: Parameters<typeof asActor>[1], input: { readonly limit?: number | undefined; readonly cursor?: string | undefined }): Promise<AbandonedList> {
  const limit = input.limit ?? DEFAULT_LIMIT;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LIMIT) throw new AppError('invalid', 'checkout.limit_invalid');
  return asActor(ctx, actor, 'read_customers', async (tx) => {
    const currency = (await tx.currency()) ?? 'SAR';
    const rows = await tx.listAbandoned(input.cursor, limit + 1);
    const items = rows.slice(0, limit);
    return { items: items.map((c) => viewOf(c, currency)), next: rows.length > limit ? items.at(-1)?.id : undefined, summary: await tx.abandonedSummary() };
  });
}
