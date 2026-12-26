// Options and variants of a product (spec 9.1): set the options, generate the
// variants they make, change one variant's price or SKU. The cap of 100 is
// judged on the options, before a single row is written (CAT-5).
import { requireOwnDraft, type Actor } from '../../../kernel/actor.ts';
import { AppError } from '../../../kernel/errors.ts';
import type { OptionDef, ProductView } from '../domain/model.ts';
import { combinationKey, combinationsOf, MAX_VARIANTS, parsePriceMinor, requireSku, resolveValueIds, validateOptions, variantCountOf } from '../domain/variants.ts';
import { requireLength } from '../domain/text.ts';
import { requireBarcode, requireWeight } from '../domain/product-rules.ts';
import { announceProduct, asActor, productOf, type CatalogContext } from './context.ts';
import type { VariantPatch } from './ports.ts';

/**
 * Replaces the options. A value sent with its id stays the same value, whatever it is now called; one with none is
 * new unless it is named like a value the option already had. Variants are not touched: generating them is the next
 * step, and publishing waits for it.
 */
export async function setOptions(ctx: CatalogContext, actor: Actor | undefined, productId: string, options: readonly OptionDef[]): Promise<ProductView> {
  const valid = validateOptions(options);
  const at = ctx.clock.now();
  return asActor(ctx, actor, 'write_products', async (tx, _who, by) => {
    const current = await productOf(tx, productId);
    requireOwnDraft(by, current);
    await tx.replaceOptions(productId, resolveValueIds(current.options, valid, ctx.newId), at);
    await tx.updateProduct(productId, {}, at);
    const updated = await productOf(tx, productId);
    await announceProduct(tx, updated, 'updated');
    return updated;
  }, { ai: true });
}

export interface GenerateInput {
  /** The price of every variant made now, in minor units. A variant that stays keeps its own. */
  readonly priceMinor: string;
  readonly compareAtMinor?: string | undefined;
}

/**
 * Makes the variants the options call for. A combination that already has a
 * variant keeps it (its price, SKU, stock); one that is no longer wanted is
 * deleted, or archived when an order names it; the rest are created at the given price.
 */
export async function generateVariants(ctx: CatalogContext, actor: Actor | undefined, productId: string, input: GenerateInput): Promise<ProductView> {
  const at = ctx.clock.now();
  return asActor(ctx, actor, 'write_products', async (tx, _who, by) => {
    const currency = await tx.currency();
    const price = parsePriceMinor(input.priceMinor, currency);
    const compareAt = input.compareAtMinor === undefined ? null : parsePriceMinor(input.compareAtMinor, currency);
    const product = await productOf(tx, productId);
    requireOwnDraft(by, product);
    const count = variantCountOf(product.options);
    if (count > MAX_VARIANTS) throw new AppError('invalid', 'catalog.variant_cap', { details: { count, max: MAX_VARIANTS } });

    const wanted = combinationsOf(product.options);
    const have = new Map(product.variants.map((v) => [combinationKey(v.optionValueIds), v]));
    const keys = new Set(wanted.map((c) => c.key));
    await tx.retireVariants(product.variants.filter((v) => !keys.has(combinationKey(v.optionValueIds))).map((v) => v.id), at);
    await tx.positionVariants(wanted.flatMap((c, position) => {
      const kept = have.get(c.key);
      return kept === undefined ? [] : [{ id: kept.id, position }];
    }));
    await tx.insertVariants(productId, wanted.flatMap((c, position) => (have.has(c.key)
      ? []
      : [{ id: ctx.newId(), position, titleAr: c.titleAr, titleEn: c.titleEn, optionValuesAr: c.valuesAr, optionValuesEn: c.valuesEn, optionValueIds: c.valueIds, priceMinor: price, compareAtMinor: compareAt }])));

    await tx.updateProduct(productId, {}, at);
    const updated = await productOf(tx, productId);
    await announceProduct(tx, updated, 'updated', updated.variants.map((v) => v.id));
    return updated;
  }, { ai: true });
}

export interface VariantInput {
  readonly priceMinor?: string | undefined;
  /** null clears the price before the discount. */
  readonly compareAtMinor?: string | null | undefined;
  /** null clears the SKU. */
  readonly sku?: string | null | undefined;
  readonly titleAr?: string | undefined;
  readonly titleEn?: string | undefined;
  /** Switches the combination off (or on): off, it is not in the store and cannot be bought. */
  readonly disabled?: boolean | undefined;
  /** What the variant costs the merchant, in minor units; null clears it. Never shown to a shopper. */
  readonly costMinor?: string | null | undefined;
  readonly barcode?: string | undefined;
  /** Whole grams; null clears it. */
  readonly weightGrams?: number | null | undefined;
  /** One of this product's pictures; null takes the variant back to the product's own. */
  readonly imageId?: string | null | undefined;
}

export async function updateVariant(ctx: CatalogContext, actor: Actor | undefined, productId: string, variantId: string, input: VariantInput): Promise<ProductView> {
  const at = ctx.clock.now();
  return asActor(ctx, actor, 'write_products', async (tx, _who, by) => {
    const currency = await tx.currency();
    const product = await productOf(tx, productId);
    requireOwnDraft(by, product);
    if (!product.variants.some((v) => v.id === variantId)) throw new AppError('not_found', 'catalog.variant_not_found');
    const patch: VariantPatch = {
      ...(input.priceMinor === undefined ? {} : { priceMinor: parsePriceMinor(input.priceMinor, currency) }),
      ...(input.compareAtMinor === undefined ? {} : { compareAtMinor: input.compareAtMinor === null ? null : parsePriceMinor(input.compareAtMinor, currency) }),
      ...(input.sku === undefined ? {} : { sku: input.sku === null ? null : requireSku(input.sku) }),
      ...(input.titleAr === undefined ? {} : { titleAr: requireLength(input.titleAr, 200) }),
      ...(input.titleEn === undefined ? {} : { titleEn: requireLength(input.titleEn, 200) }),
      ...(input.disabled === undefined ? {} : { disabled: input.disabled }),
      ...(input.costMinor === undefined ? {} : { costMinor: input.costMinor === null ? null : parsePriceMinor(input.costMinor, currency) }),
      ...(input.barcode === undefined ? {} : { barcode: requireBarcode(input.barcode) }),
      ...(input.weightGrams === undefined ? {} : { weightGrams: requireWeight(input.weightGrams) }),
      ...(input.imageId === undefined ? {} : { imageId: input.imageId }),
    };
    if (input.imageId !== undefined && input.imageId !== null && !(await tx.productHasImage(productId, input.imageId))) throw new AppError('not_found', 'catalog.image_not_found');
    await tx.updateVariant(variantId, patch);
    await tx.updateProduct(productId, {}, at);
    const updated = await productOf(tx, productId);
    await announceProduct(tx, updated, 'updated', [variantId]);
    return updated;
  }, { ai: true });
}
