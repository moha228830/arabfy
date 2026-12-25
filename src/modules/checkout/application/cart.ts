// The shopper's cart (spec 10.1): on the server, found by a 128-bit random token
// kept hashed, never by a number a browser could count up. The shopper is a visitor
// of one store, named by the Host header; they hold no actor. Every price is read
// from the catalog now: a price, a total or a name sent by the browser is never
// looked at (ORD-1). A line whose product was archived or whose stock ran out is
// removed when the cart is read, with a message code for the shopper.
import { createHash } from 'node:crypto';
import { AppError } from '../../../kernel/errors.ts';
import { isCurrencyCode, type CurrencyCode } from '../../../kernel/money/currencies.ts';
import { isUuid } from '../domain/refs.ts';
import { MAX_LINES, isValidQuantity } from '../domain/totals.ts';
import type { CheckoutContext } from './context.ts';
import type { CheckoutTx, VariantFacts } from './ports.ts';

/** Shoppers of stores in these states may fill a cart (the same ones the storefront serves). */
const SERVED: ReadonlySet<string> = new Set(['active', 'pending_review']);
const TOKEN = /^[A-Za-z0-9_-]{22}$/u;

export interface CartLineView {
  /** The key the theme's `cart.items` calls it: the variant, once per cart. */
  readonly key: string;
  readonly variantId: string;
  readonly productId: string;
  readonly productHandle: string;
  readonly titleAr: string;
  readonly titleEn: string;
  readonly variantTitleAr: string;
  readonly variantTitleEn: string;
  readonly sku: string | null;
  readonly imageSrc: string | null;
  readonly unitPriceMinor: string;
  readonly quantity: number;
  readonly lineTotalMinor: string;
}

/** Why a line left the cart on its own, for the shopper to be told. */
export interface CartNotice {
  readonly code: 'checkout.cart_line_removed_unavailable' | 'checkout.cart_line_removed_sold_out' | 'checkout.cart_quantity_capped';
  readonly variantId: string;
  readonly titleAr: string;
  readonly titleEn: string;
  /** For a capped line: the most the shopper may order of it. */
  readonly max?: number;
}

export interface CartView {
  readonly currency: CurrencyCode;
  readonly itemCount: number;
  readonly lines: readonly CartLineView[];
  readonly subtotalMinor: string;
  readonly notices: readonly CartNotice[];
}

export interface CartResult {
  /** The token for the cookie, when the cart exists; undefined for a shopper who has none yet. */
  readonly token: string | undefined;
  readonly cart: CartView;
}

export interface CartRequest {
  /** The store's subdomain, from the Host header. */
  readonly subdomain: string;
  /** The cookie's value, as sent; anything that is not a token is treated as no cookie. */
  readonly token: string | undefined;
}

export interface AddInput extends CartRequest {
  readonly variantId: string;
  readonly quantity: number;
}

export interface ChangeInput extends CartRequest {
  /** The line by its variant id, or by its 1-based position in `cart.items`. */
  readonly variantId?: string | undefined;
  readonly line?: number | undefined;
  /** 0 removes the line. */
  readonly quantity: number;
}

export interface UpdateInput extends CartRequest {
  /** One quantity per line, in the order of `cart.items`; 0 removes. */
  readonly updates: readonly number[];
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

async function storeOf(ctx: CheckoutContext, subdomain: string): Promise<string> {
  const store = await ctx.stores.resolve(subdomain);
  if (store === undefined || !SERVED.has(store.status)) throw new AppError('not_found', 'store.not_found');
  return store.id;
}

function lineViewOf(facts: VariantFacts, quantity: number): CartLineView {
  return {
    key: facts.variantId,
    variantId: facts.variantId,
    productId: facts.productId,
    productHandle: facts.productHandle,
    titleAr: facts.titleAr,
    titleEn: facts.titleEn,
    variantTitleAr: facts.variantTitleAr,
    variantTitleEn: facts.variantTitleEn,
    sku: facts.sku,
    imageSrc: facts.imageSrc,
    unitPriceMinor: facts.priceMinor.toString(),
    quantity,
    lineTotalMinor: (facts.priceMinor * BigInt(quantity)).toString(),
  };
}

async function currencyOf(tx: CheckoutTx): Promise<CurrencyCode> {
  const currency = await tx.currency();
  if (currency === undefined || !isCurrencyCode(currency)) throw new AppError('internal', 'checkout.store_currency_missing');
  return currency;
}

/**
 * The cart as the shopper sees it. Lines that can no longer be bought are removed here, and said so. A line above what an order may
 * hold (the merchant's per-line cap, and the stock of a tracked variant) is brought down to it and said so: the page never shows a
 * total the order would refuse. A read (`keepAt`: when) keeps the new quantity; a change only shows it, so the notice is still there when the
 * browser, redirected after the change, reads the cart page.
 */
export async function viewOf(tx: CheckoutTx, cartId: string | undefined, keepAt: Date | undefined): Promise<CartView> {
  const currency = await currencyOf(tx);
  const rows = cartId === undefined ? [] : await tx.lines(cartId);
  const facts = new Map((await tx.variants(rows.map((r) => r.variantId))).map((f) => [f.variantId, f]));
  const lines: CartLineView[] = [];
  const notices: CartNotice[] = [];
  const gone: string[] = [];
  const cap = await tx.lineQuantityCap();
  for (const row of rows) {
    const f = facts.get(row.variantId);
    if (f === undefined || !f.published) {
      gone.push(row.variantId);
      if (f !== undefined) notices.push({ code: 'checkout.cart_line_removed_unavailable', variantId: f.variantId, titleAr: f.titleAr, titleEn: f.titleEn });
    } else if (f.available === 0) {
      gone.push(row.variantId);
      notices.push({ code: 'checkout.cart_line_removed_sold_out', variantId: f.variantId, titleAr: f.titleAr, titleEn: f.titleEn });
    } else {
      const most = f.available === null ? cap : Math.min(cap, f.available);
      if (row.quantity > most) {
        notices.push({ code: 'checkout.cart_quantity_capped', variantId: f.variantId, titleAr: f.titleAr, titleEn: f.titleEn, max: most });
        if (keepAt !== undefined && cartId !== undefined) await tx.setLine({ cartId, variantId: f.variantId, quantity: most, at: keepAt });
      }
      lines.push(lineViewOf(f, Math.min(row.quantity, most)));
    }
  }
  if (cartId !== undefined) await tx.removeLines(cartId, gone);
  const subtotal = lines.reduce((sum, l) => sum + BigInt(l.lineTotalMinor), 0n);
  return { currency, itemCount: lines.reduce((n, l) => n + l.quantity, 0), lines, subtotalMinor: subtotal.toString(), notices };
}

export interface Found {
  readonly cartId: string | undefined;
  readonly token: string | undefined;
}

async function findCart(tx: CheckoutTx, token: string | undefined): Promise<Found> {
  if (token === undefined || !TOKEN.test(token)) return { cartId: undefined, token: undefined };
  const cart = await tx.lockCart(hashToken(token));
  return cart === undefined ? { cartId: undefined, token: undefined } : { cartId: cart.id, token };
}

/** Runs one change of one cart in one transaction, then answers with the cart as it now is. */
export async function withCart(
  ctx: CheckoutContext,
  request: CartRequest,
  change: (tx: CheckoutTx, found: Found, at: Date) => Promise<Found>,
  keep = false,
): Promise<CartResult> {
  const storeId = await storeOf(ctx, request.subdomain);
  return ctx.repository.inStore(storeId, async (tx) => {
    const at = ctx.clock.now();
    const found = await change(tx, await findCart(tx, request.token), at);
    const cart = await viewOf(tx, found.cartId, keep ? at : undefined);
    if (found.cartId !== undefined) await tx.touchCart(found.cartId, at);
    return { token: found.token, cart };
  });
}

function requireVariant(facts: readonly VariantFacts[]): VariantFacts {
  const found = facts[0];
  if (found === undefined) throw new AppError('invalid', 'checkout.variant_unknown');
  return found;
}

export async function addToCart(ctx: CheckoutContext, input: AddInput): Promise<CartResult> {
  if (!isValidQuantity(input.quantity)) throw new AppError('invalid', 'checkout.quantity_invalid');
  return withCart(ctx, input, async (tx, found, at) => {
    const variant = requireVariant(isUuid(input.variantId) ? await tx.variants([input.variantId]) : []);
    if (!variant.published) throw new AppError('conflict', 'checkout.product_unavailable');
    if (variant.available === 0) throw new AppError('conflict', 'checkout.sold_out');
    let { cartId, token } = found;
    if (cartId === undefined) {
      cartId = ctx.newId();
      token = Buffer.from(ctx.random(16)).toString('base64url');
      await tx.createCart({ id: cartId, tokenHash: hashToken(token), at });
    } else {
      const lines = await tx.lines(cartId);
      if (lines.length >= MAX_LINES && !lines.some((l) => l.variantId === variant.variantId)) throw new AppError('invalid', 'checkout.too_many_lines');
    }
    await tx.addToLine({ cartId, variantId: variant.variantId, quantity: input.quantity, at });
    return { cartId, token };
  });
}

function checkedQuantity(quantity: number): number {
  if (quantity !== 0 && !isValidQuantity(quantity)) throw new AppError('invalid', 'checkout.quantity_invalid');
  return quantity;
}

async function setQuantity(tx: CheckoutTx, cartId: string, variantId: string, quantity: number, at: Date): Promise<void> {
  if (quantity === 0) await tx.removeLines(cartId, [variantId]);
  else await tx.setLine({ cartId, variantId, quantity, at });
}

export async function changeCart(ctx: CheckoutContext, input: ChangeInput): Promise<CartResult> {
  const quantity = checkedQuantity(input.quantity);
  return withCart(ctx, input, async (tx, found, at) => {
    if (found.cartId === undefined) throw new AppError('not_found', 'checkout.line_not_found');
    const lines = await tx.lines(found.cartId);
    const target =
      input.variantId !== undefined
        ? lines.find((l) => l.variantId === input.variantId?.toLowerCase())
        : input.line !== undefined && Number.isSafeInteger(input.line) && input.line >= 1
          ? lines[input.line - 1]
          : undefined;
    if (target === undefined) throw new AppError('not_found', 'checkout.line_not_found');
    await setQuantity(tx, found.cartId, target.variantId, quantity, at);
    return found;
  });
}

export async function updateCart(ctx: CheckoutContext, input: UpdateInput): Promise<CartResult> {
  const updates = input.updates.map(checkedQuantity);
  return withCart(ctx, input, async (tx, found, at) => {
    const lines = found.cartId === undefined ? [] : await tx.lines(found.cartId);
    // The form lists one quantity per line of the cart the shopper saw. Another count means the cart
    // changed since (another tab, a line that was removed): applying it by position would hit the wrong lines.
    if (found.cartId === undefined || lines.length !== updates.length) throw new AppError('conflict', 'checkout.cart_changed');
    for (const [i, line] of lines.entries()) await setQuantity(tx, found.cartId, line.variantId, updates[i] ?? line.quantity, at);
    return found;
  });
}

export async function readCart(ctx: CheckoutContext, request: CartRequest): Promise<CartResult> {
  return withCart(ctx, request, (_tx, found) => Promise.resolve(found), true);
}
