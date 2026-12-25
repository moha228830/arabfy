// The cart as the shopper sees it (spec 10.1, 18.5). Every price is read from the catalog now (ORD-1): the variant's, plus the
// add-ons chosen, whose names and price differences come from the catalog too. A line that can no longer be bought is removed
// when the cart is read, with a message code for the shopper.
import { AppError } from '../../../kernel/errors.ts';
import { isCurrencyCode, type CurrencyCode } from '../../../kernel/money/currencies.ts';
import { addonsTotal, cartKeyOf, chooseAddons, type AddonGroupFacts } from '../domain/addons.ts';
import { ceilingOf } from '../domain/quantity.ts';
import type { QuotedAddon } from '../domain/quote.ts';
import type { CheckoutTx, CartLineRow, LineRef, VariantFacts } from './ports.ts';

export interface CartAddonView {
  readonly optionId: string;
  readonly groupNameAr: string;
  readonly groupNameEn: string;
  readonly nameAr: string;
  readonly nameEn: string;
  readonly deltaMinor: string;
}

export interface CartLineView {
  /** The key the theme's `cart.items` calls it: the variant, once per cart; a line with add-ons or a note has the start of its own key after it. */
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
  /** The variant's price and its add-ons. */
  readonly unitPriceMinor: string;
  readonly quantity: number;
  readonly lineTotalMinor: string;
  readonly addons: readonly CartAddonView[];
  readonly addonOptionIds: readonly string[];
  readonly note: string;
  /** The unit of a weight line ('' for a piece), and the most, the least and the step the line's quantity moves in. */
  readonly unitAr: string;
  readonly unitEn: string;
  readonly maxQuantity: number;
  readonly minQuantity: number;
  readonly quantityStep: number;
  readonly preorder: boolean;
  readonly preorderExpectedOn: string | null;
}

/** Why a line left the cart on its own, for the shopper to be told. */
export interface CartNotice {
  readonly code: 'checkout.cart_line_removed_unavailable' | 'checkout.cart_line_removed_sold_out' | 'checkout.cart_quantity_capped' | 'checkout.cart_addons_changed';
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

export function lineViewOf(facts: VariantFacts, row: CartLineRow, addons: readonly QuotedAddon[], quantity: number, maxQuantity: number): CartLineView {
  const unit = facts.priceMinor + addonsTotal(addons);
  return {
    key: cartKeyOf(facts.variantId, row.lineKey),
    variantId: facts.variantId,
    productId: facts.productId,
    productHandle: facts.productHandle,
    titleAr: facts.titleAr,
    titleEn: facts.titleEn,
    variantTitleAr: facts.variantTitleAr,
    variantTitleEn: facts.variantTitleEn,
    sku: facts.sku,
    imageSrc: facts.imageSrc,
    unitPriceMinor: unit.toString(),
    quantity,
    lineTotalMinor: (unit * BigInt(quantity)).toString(),
    addons: addons.map((a) => ({ ...a, deltaMinor: a.deltaMinor.toString() })),
    addonOptionIds: addons.map((a) => a.optionId),
    note: row.note,
    unitAr: facts.unitAr,
    unitEn: facts.unitEn,
    maxQuantity,
    minQuantity: facts.rule.min,
    quantityStep: facts.rule.step,
    preorder: facts.preorder,
    preorderExpectedOn: facts.preorderExpectedOn,
  };
}

/** The most of this variant a line may hold now: the product's own limit or the cap, and the shelf unless it is a pre-order; in whole steps. */
export function mostOf(facts: VariantFacts, cap: number): number {
  const shelf = facts.available === null || facts.preorder ? Number.POSITIVE_INFINITY : facts.available;
  const most = Math.min(ceilingOf(facts.rule, cap), shelf);
  return Math.floor(most / facts.rule.step) * facts.rule.step;
}

async function currencyOf(tx: CheckoutTx): Promise<CurrencyCode> {
  const currency = await tx.currency();
  if (currency === undefined || !isCurrencyCode(currency)) throw new AppError('internal', 'checkout.store_currency_missing');
  return currency;
}

function addonsOf(groups: readonly AddonGroupFacts[], f: VariantFacts, row: CartLineRow): readonly QuotedAddon[] | undefined {
  try {
    return chooseAddons(groups.filter((g) => g.productId === f.productId), row.addonOptionIds);
  } catch (error) {
    // The merchant changed the product's add-ons since the line was added: it is not what the shopper chose any more.
    if (error instanceof AppError) return undefined;
    throw error;
  }
}

/**
 * The cart as the shopper sees it. Lines that can no longer be bought are removed here, and said so. A line above what an order may
 * hold (the product's own limit or the merchant's per-line cap, and the stock of a tracked variant that is not a pre-order) is brought
 * down to it and said so: the page never shows a total the order would refuse. A read (`keepAt`: when) keeps the new quantity; a change
 * only shows it, so the notice is still there when the browser, redirected after the change, reads the cart page.
 */
export async function viewOf(tx: CheckoutTx, cartId: string | undefined, keepAt: Date | undefined): Promise<CartView> {
  const currency = await currencyOf(tx);
  const rows = cartId === undefined ? [] : await tx.lines(cartId);
  const facts = new Map((await tx.variants(rows.map((r) => r.variantId))).map((f) => [f.variantId, f]));
  const groups = await tx.addonGroups([...new Set([...facts.values()].map((f) => f.productId))]);
  const lines: CartLineView[] = [];
  const notices: CartNotice[] = [];
  const gone: LineRef[] = [];
  const cap = await tx.lineQuantityCap();
  for (const row of rows) {
    const f = facts.get(row.variantId);
    const ref = { variantId: row.variantId, lineKey: row.lineKey };
    if (f === undefined || !f.published) {
      gone.push(ref);
      if (f !== undefined) notices.push({ code: 'checkout.cart_line_removed_unavailable', variantId: f.variantId, titleAr: f.titleAr, titleEn: f.titleEn });
      continue;
    }
    const named = { variantId: f.variantId, titleAr: f.titleAr, titleEn: f.titleEn };
    const addons = addonsOf(groups, f, row);
    const most = mostOf(f, cap);
    if (addons === undefined) {
      gone.push(ref);
      notices.push({ code: 'checkout.cart_addons_changed', ...named });
    } else if (most < f.rule.min) {
      gone.push(ref);
      notices.push({ code: 'checkout.cart_line_removed_sold_out', ...named });
    } else {
      if (row.quantity > most) {
        notices.push({ code: 'checkout.cart_quantity_capped', ...named, max: most });
        if (keepAt !== undefined && cartId !== undefined) await tx.setLine({ cartId, ...ref, quantity: most, at: keepAt });
      }
      lines.push(lineViewOf(f, row, addons, Math.min(row.quantity, most), most));
    }
  }
  if (cartId !== undefined) await tx.removeLines(cartId, gone);
  const subtotal = lines.reduce((sum, l) => sum + BigInt(l.lineTotalMinor), 0n);
  return { currency, itemCount: lines.reduce((n, l) => n + l.quantity, 0), lines, subtotalMinor: subtotal.toString(), notices };
}
