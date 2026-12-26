// Products: create, update, publish, archive, change the handle, read and list
// (spec 9.1). Each takes the actor, checks its scope, and changes the product
// and its event together in one transaction.
import { markerOf, requireOwnDraft, type Actor } from '../../../kernel/actor.ts';
import { AppError } from '../../../kernel/errors.ts';
import type { HandleResolution, ProductPage, ProductStatus, ProductView } from '../domain/model.ts';
import { isProductStatus } from '../domain/model.ts';
import { decodeCursor, encodeCursor } from '../domain/cursor.ts';
import { requireHandle, requireLength, requireTitles, slugOf } from '../domain/text.ts';
import { checkSettings, type ProductSettings, type ProductSettingsInput } from '../domain/product-rules.ts';
import { combinationKey, combinationsOf } from '../domain/variants.ts';
import { announceProduct, asActor, productOf, type CatalogContext } from './context.ts';
import type { CatalogTransaction, ProductPatch } from './ports.ts';

export interface CreateProductInput extends ProductSettingsInput {
  readonly titleAr?: string | undefined;
  readonly titleEn?: string | undefined;
  readonly descriptionAr?: string | undefined;
  readonly descriptionEn?: string | undefined;
  readonly seoTitleAr?: string | undefined;
  readonly seoTitleEn?: string | undefined;
  readonly seoDescriptionAr?: string | undefined;
  readonly seoDescriptionEn?: string | undefined;
  /** Given, or made from the English title, or random when that has no latin letters. */
  readonly handle?: string | undefined;
}

export type UpdateProductInput = Omit<CreateProductInput, 'handle'>;

const SEO_TITLE = 200;
const SEO_DESCRIPTION = 500;

/** A handle nobody uses: the slug of the title, then slug-2, slug-3, or a random one. */
export async function freeHandle(ctx: CatalogContext, tx: CatalogTransaction, titleEn: string): Promise<string> {
  const slug = slugOf(titleEn);
  if (slug === '') return `p-${Buffer.from(ctx.random(4)).toString('hex')}`;
  for (let n = 1; n < 50; n += 1) {
    const candidate = n === 1 ? slug : `${slug}-${String(n)}`;
    if (!(await tx.handleInUse(candidate))) return candidate;
  }
  return `${slug}-${Buffer.from(ctx.random(3)).toString('hex')}`;
}

/** What the product holds of its settings now: the base a patch of them is judged against. */
function settingsOf(product: ProductView): ProductSettings {
  return {
    publishAt: product.publishAt,
    unpublishAt: product.unpublishAt,
    soldByWeight: product.soldByWeight,
    unitAr: product.unitAr,
    unitEn: product.unitEn,
    quantityStep: product.quantityStep,
    minQuantity: product.minQuantity,
    maxQuantity: product.maxQuantity,
  };
}

const NEW_PRODUCT_SETTINGS: ProductSettings = { publishAt: null, unpublishAt: null, soldByWeight: false, unitAr: '', unitEn: '', quantityStep: 1, minQuantity: 1, maxQuantity: null };

function textsOf(input: UpdateProductInput): ProductPatch {
  const { titleAr, titleEn, descriptionAr, descriptionEn, seoTitleAr, seoTitleEn, seoDescriptionAr, seoDescriptionEn } = input;
  return {
    ...(titleAr === undefined ? {} : { titleAr }),
    ...(titleEn === undefined ? {} : { titleEn }),
    ...(descriptionAr === undefined ? {} : { descriptionAr: requireLength(descriptionAr) }),
    ...(descriptionEn === undefined ? {} : { descriptionEn: requireLength(descriptionEn) }),
    ...(seoTitleAr === undefined ? {} : { seoTitleAr: requireLength(seoTitleAr, SEO_TITLE) }),
    ...(seoTitleEn === undefined ? {} : { seoTitleEn: requireLength(seoTitleEn, SEO_TITLE) }),
    ...(seoDescriptionAr === undefined ? {} : { seoDescriptionAr: requireLength(seoDescriptionAr, SEO_DESCRIPTION) }),
    ...(seoDescriptionEn === undefined ? {} : { seoDescriptionEn: requireLength(seoDescriptionEn, SEO_DESCRIPTION) }),
  };
}

export async function createProduct(ctx: CatalogContext, actor: Actor | undefined, input: CreateProductInput): Promise<ProductView> {
  const titleAr = input.titleAr ?? '';
  const titleEn = input.titleEn ?? '';
  requireTitles(titleAr, titleEn);
  const texts = textsOf(input);
  const settings = checkSettings(input, NEW_PRODUCT_SETTINGS);
  const at = ctx.clock.now();
  return asActor(ctx, actor, 'write_products', async (tx, _who, by) => {
    const handle = input.handle === undefined ? await freeHandle(ctx, tx, titleEn) : requireHandle(input.handle);
    const id = ctx.newId();
    await tx.insertProduct({
      id,
      handle,
      titleAr,
      titleEn,
      descriptionAr: texts.descriptionAr ?? '',
      descriptionEn: texts.descriptionEn ?? '',
      seoTitleAr: texts.seoTitleAr ?? '',
      seoTitleEn: texts.seoTitleEn ?? '',
      seoDescriptionAr: texts.seoDescriptionAr ?? '',
      seoDescriptionEn: texts.seoDescriptionEn ?? '',
      at,
      createdByJob: markerOf(by),
    });
    if (Object.keys(settings).length > 0) await tx.updateProduct(id, settings, at);
    const created = await productOf(tx, id);
    await announceProduct(tx, created, 'created');
    return created;
  }, { ai: true });
}

export async function updateProduct(ctx: CatalogContext, actor: Actor | undefined, productId: string, input: UpdateProductInput): Promise<ProductView> {
  const patch = textsOf(input);
  const at = ctx.clock.now();
  return asActor(ctx, actor, 'write_products', async (tx, _who, by) => {
    const current = await productOf(tx, productId);
    requireOwnDraft(by, current);
    requireTitles(patch.titleAr ?? current.titleAr, patch.titleEn ?? current.titleEn);
    await tx.updateProduct(productId, { ...patch, ...checkSettings(input, settingsOf(current)) }, at);
    const updated = await productOf(tx, productId);
    await announceProduct(tx, updated, 'updated');
    return updated;
  }, { ai: true });
}

async function moveStatus(ctx: CatalogContext, actor: Actor | undefined, productId: string, to: ProductStatus): Promise<ProductView> {
  const at = ctx.clock.now();
  return asActor(ctx, actor, 'write_products', async (tx) => {
    const current = await productOf(tx, productId);
    if (current.status === to) return current;
    if (to === 'active') assertSellable(current);
    await tx.updateProduct(productId, { status: to }, at);
    const updated = await productOf(tx, productId);
    await announceProduct(tx, updated, 'updated');
    return updated;
  });
}

/** Without a variant a product has no price and cannot be bought; with stale variants it would show wrong choices. */
export function assertSellable(product: ProductView): void {
  if (product.variants.length === 0) throw new AppError('conflict', 'catalog.product_needs_variant');
  const wanted = new Set(combinationsOf(product.options).map((c) => c.key));
  const have = new Set(product.variants.map((v) => combinationKey(v.optionValueIds)));
  if (wanted.size !== have.size || [...wanted].some((key) => !have.has(key))) throw new AppError('conflict', 'catalog.variants_stale');
}

export const publishProduct = (ctx: CatalogContext, actor: Actor | undefined, productId: string): Promise<ProductView> => moveStatus(ctx, actor, productId, 'active');
export const archiveProduct = (ctx: CatalogContext, actor: Actor | undefined, productId: string): Promise<ProductView> => moveStatus(ctx, actor, productId, 'archived');

/** The old handle keeps redirecting to the product: the database writes that in the same statement (CAT-7). */
export async function changeHandle(ctx: CatalogContext, actor: Actor | undefined, productId: string, handle: string): Promise<ProductView> {
  const next = requireHandle(handle);
  const at = ctx.clock.now();
  return asActor(ctx, actor, 'write_products', async (tx) => {
    const current = await productOf(tx, productId);
    if (current.handle === next) return current;
    await tx.updateProduct(productId, { handle: next }, at);
    const updated = await productOf(tx, productId);
    await announceProduct(tx, updated, 'updated');
    return updated;
  });
}

export function getProduct(ctx: CatalogContext, actor: Actor | undefined, productId: string): Promise<ProductView> {
  return asActor(ctx, actor, 'read_products', (tx) => productOf(tx, productId));
}

export interface ListProductsInput {
  readonly status?: string | undefined;
  readonly limit?: number | undefined;
  /** The `next` of the page before: the list continues after it. */
  readonly after?: string | undefined;
}

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

export async function listProducts(ctx: CatalogContext, actor: Actor | undefined, input: ListProductsInput): Promise<ProductPage> {
  if (input.status !== undefined && !isProductStatus(input.status)) throw new AppError('invalid', 'catalog.status_invalid');
  const status = input.status;
  const limit = Math.min(Math.max(Math.trunc(input.limit ?? DEFAULT_LIMIT), 1), MAX_LIMIT);
  const after = input.after === undefined ? undefined : decodeCursor(input.after);
  return asActor(ctx, actor, 'read_products', async (tx) => {
    const page = await tx.products({ ...(status === undefined ? {} : { status }), limit, ...(after === undefined ? {} : { after }) });
    return { items: page.items, total: page.total, limit, next: page.next === null ? null : encodeCursor(page.next) };
  });
}

/** A live product, or the handle it moved to (a 301), or nothing: what a storefront asks for a url. */
export function findByHandle(ctx: CatalogContext, actor: Actor | undefined, handle: string): Promise<HandleResolution> {
  return asActor(ctx, actor, 'read_products', async (tx): Promise<HandleResolution> => {
    const found = await tx.lookupHandle(handle);
    if (found.kind === 'redirect') return { kind: 'redirect', handle: found.handle, status: 301 };
    if (found.kind === 'none') return { kind: 'none' };
    return { kind: 'product', product: await productOf(tx, found.id) };
  });
}
