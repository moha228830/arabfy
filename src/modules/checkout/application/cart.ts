// The shopper's cart (spec 10.1): on the server, found by a 128-bit random token
// kept hashed, never by a number a browser could count up. The shopper is a visitor
// of one store, named by the Host header; they hold no actor. Every price is read
// from the catalog now: a price, a total or a name sent by the browser is never
// looked at (ORD-1). A line whose product was archived or whose stock ran out is
// removed when the cart is read, with a message code for the shopper.
import { createHash } from 'node:crypto';
import { AppError } from '../../../kernel/errors.ts';
import { cartKeyOf, chooseAddons, cleanNote, lineKeyOf } from '../domain/addons.ts';
import { checkQuantity, hardCeilingOf, type QuantityRule } from '../domain/quantity.ts';
import { isUuid } from '../domain/refs.ts';
import { MAX_LINES, MAX_LINE_QUANTITY, isValidQuantity } from '../domain/totals.ts';
import { viewOf, type CartView } from './cart-view.ts';
import type { CheckoutContext } from './context.ts';
import type { CartLineRow, CheckoutTx, VariantFacts } from './ports.ts';

export { viewOf };
export type { CartAddonView, CartLineView, CartNotice, CartView } from './cart-view.ts';

/** Shoppers of stores in these states may fill a cart (the same ones the storefront serves). */
const SERVED: ReadonlySet<string> = new Set(['active', 'pending_review']);
const TOKEN = /^[A-Za-z0-9_-]{22}$/u;
/** The largest quantity any line could hold (a count of grams); each product's own ceiling is checked after it is read. */
const WEIGHT_CEILING = 1_000_000;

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
  /** The add-ons chosen, by option id, and the shopper's note (spec 18.5); the same variant with others is another line. */
  readonly addonOptionIds?: readonly string[] | undefined;
  readonly note?: string | undefined;
}

export interface ChangeInput extends CartRequest {
  /** The line by its key in `cart.items` (the variant id for a plain line), or by its 1-based position. */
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

/** The most a cart line may ever hold of a product: past it the add is refused (the page's own cap is softer: it lowers the line and says so). */
const hardOf = (rule: QuantityRule | undefined): number => (rule === undefined ? MAX_LINE_QUANTITY : hardCeilingOf(rule, MAX_LINE_QUANTITY));

function sameLine(a: CartLineRow, variantId: string, lineKey: string): boolean {
  return a.variantId === variantId && a.lineKey === lineKey;
}

/** The step and the least a quantity must keep to; the most is the cart's soft cap, which a read lowers to. */
function checkShape(rule: QuantityRule, quantity: number): void {
  checkQuantity({ ...rule, max: Number.MAX_SAFE_INTEGER }, quantity, Number.MAX_SAFE_INTEGER);
}

export async function addToCart(ctx: CheckoutContext, input: AddInput): Promise<CartResult> {
  if (!isValidQuantity(input.quantity, WEIGHT_CEILING)) throw new AppError('invalid', 'checkout.quantity_invalid');
  return withCart(ctx, input, async (tx, found, at) => {
    const variant = requireVariant(isUuid(input.variantId) ? await tx.variants([input.variantId]) : []);
    if (!variant.published) throw new AppError('conflict', 'checkout.product_unavailable');
    if (variant.available === 0 && !variant.preorder) throw new AppError('conflict', 'checkout.sold_out');
    const addons = chooseAddons(await tx.addonGroups([variant.productId]), input.addonOptionIds);
    const note = cleanNote(input.note);
    const addonOptionIds = addons.map((a) => a.optionId);
    const lineKey = lineKeyOf(addonOptionIds, note);
    checkShape(variant.rule, input.quantity);
    let { cartId, token } = found;
    if (cartId === undefined) {
      if (input.quantity > hardOf(variant.rule)) throw new AppError('invalid', 'checkout.quantity_invalid');
      cartId = ctx.newId();
      token = Buffer.from(ctx.random(16)).toString('base64url');
      await tx.createCart({ id: cartId, tokenHash: hashToken(token), at });
    } else {
      const lines = await tx.lines(cartId);
      const there = lines.find((l) => sameLine(l, variant.variantId, lineKey));
      if (lines.length >= MAX_LINES && there === undefined) throw new AppError('invalid', 'checkout.too_many_lines');
      if ((there?.quantity ?? 0) + input.quantity > hardOf(variant.rule)) throw new AppError('invalid', 'checkout.quantity_invalid');
    }
    await tx.addToLine({ cartId, variantId: variant.variantId, lineKey, addonOptionIds: [...addonOptionIds].toSorted(), note, quantity: input.quantity, at });
    return { cartId, token };
  });
}

function checkedQuantity(quantity: number): number {
  if (quantity !== 0 && !isValidQuantity(quantity, WEIGHT_CEILING)) throw new AppError('invalid', 'checkout.quantity_invalid');
  return quantity;
}

/** Sets one line to `quantity` (0 removes it), refusing what its product's limits and steps do not allow. */
async function setQuantity(tx: CheckoutTx, cartId: string, line: CartLineRow, quantity: number, at: Date, facts: ReadonlyMap<string, VariantFacts>): Promise<void> {
  const ref = { variantId: line.variantId, lineKey: line.lineKey };
  if (quantity === 0) {
    await tx.removeLines(cartId, [ref]);
    return;
  }
  const rule = facts.get(line.variantId)?.rule;
  if (rule !== undefined) checkShape(rule, quantity);
  if (quantity > hardOf(rule)) throw new AppError('invalid', 'checkout.quantity_invalid');
  await tx.setLine({ cartId, ...ref, quantity, at });
}

const factsOf = async (tx: CheckoutTx, lines: readonly CartLineRow[]): Promise<ReadonlyMap<string, VariantFacts>> =>
  new Map((await tx.variants(lines.map((l) => l.variantId))).map((f) => [f.variantId, f]));

/** The line the shopper named: by its key in `cart.items`, or the variant's only line, or by position. */
function targetOf(lines: readonly CartLineRow[], input: ChangeInput): CartLineRow | undefined {
  if (input.variantId !== undefined) {
    const id = input.variantId.toLowerCase();
    const mine = lines.filter((l) => l.variantId === id);
    return lines.find((l) => cartKeyOf(l.variantId, l.lineKey) === id) ?? (mine.length === 1 ? mine[0] : undefined);
  }
  return input.line !== undefined && Number.isSafeInteger(input.line) && input.line >= 1 ? lines[input.line - 1] : undefined;
}

export async function changeCart(ctx: CheckoutContext, input: ChangeInput): Promise<CartResult> {
  const quantity = checkedQuantity(input.quantity);
  return withCart(ctx, input, async (tx, found, at) => {
    if (found.cartId === undefined) throw new AppError('not_found', 'checkout.line_not_found');
    const lines = await tx.lines(found.cartId);
    const target = targetOf(lines, input);
    if (target === undefined) throw new AppError('not_found', 'checkout.line_not_found');
    await setQuantity(tx, found.cartId, target, quantity, at, await factsOf(tx, [target]));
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
    const facts = await factsOf(tx, lines);
    for (const [i, line] of lines.entries()) await setQuantity(tx, found.cartId, line, updates[i] ?? line.quantity, at, facts);
    return found;
  });
}

export async function readCart(ctx: CheckoutContext, request: CartRequest): Promise<CartResult> {
  return withCart(ctx, request, (_tx, found) => Promise.resolve(found), true);
}
