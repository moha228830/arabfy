// A product's pictures: attach a file of the store's media library, say what it shows, put the pictures in
// order, take one off. Every change raises the product's version and writes product.changed, so a page that
// was cached with the old pictures is dropped. Only a picture of the actor's own store can be attached: the
// library is asked for the store's file by id, and the database holds the same line (migration 0015).
import { requireOwnDraft, type Actor } from '../../../kernel/actor.ts';
import { AppError } from '../../../kernel/errors.ts';
import type { ProductView } from '../domain/model.ts';
import { isUuid } from '../domain/stock.ts';
import { requireLength } from '../domain/text.ts';
import { announceProduct, asActor, productOf, type CatalogContext } from './context.ts';
import type { CatalogTransaction } from './ports.ts';

export const MAX_IMAGES = 20;
const ALT_MAX = 300;

export interface AttachImageInput {
  readonly mediaId: string;
  readonly altAr?: string | undefined;
  readonly altEn?: string | undefined;
}

export interface UpdateImageInput {
  readonly altAr?: string | undefined;
  readonly altEn?: string | undefined;
}

/**
 * Runs one change of a product's pictures. The product row is taken first (the version goes up), so two
 * changes to the same product wait for each other and each reads the pictures the other left.
 */
async function changeImages(
  ctx: CatalogContext,
  actor: Actor | undefined,
  productId: string,
  work: (tx: CatalogTransaction, current: ProductView, actor: Actor) => Promise<void>,
  options: { readonly ai?: true } = {},
): Promise<ProductView> {
  const at = ctx.clock.now();
  return asActor(ctx, actor, 'write_products', async (tx, _who, checked) => {
    // An AI job gets here only through a use case that opted in, and then only for a draft it made itself.
    requireOwnDraft(checked, await productOf(tx, productId));
    await tx.updateProduct(productId, {}, at);
    await work(tx, await productOf(tx, productId), checked);
    const updated = await productOf(tx, productId);
    await announceProduct(tx, updated, 'updated');
    return updated;
  }, options);
}

const alt = (value: string | undefined): string => requireLength(value ?? '', ALT_MAX);

export async function attachImage(ctx: CatalogContext, actor: Actor | undefined, productId: string, input: AttachImageInput): Promise<ProductView> {
  const altAr = alt(input.altAr);
  const altEn = alt(input.altEn);
  return changeImages(ctx, actor, productId, async (tx, current, checked) => {
    if (current.images.some((i) => i.mediaId === input.mediaId)) throw new AppError('conflict', 'catalog.image_already_attached');
    if (current.images.length >= MAX_IMAGES) throw new AppError('limit', 'catalog.images_limit', { details: { max: MAX_IMAGES } });
    const file = isUuid(input.mediaId) ? await ctx.media.lookup(checked.storeId, input.mediaId) : { kind: 'none' as const };
    if (file.kind === 'none') throw new AppError('not_found', 'catalog.media_not_found');
    if (file.kind === 'other') throw new AppError('invalid', 'catalog.media_not_image');
    const position = current.images.reduce((last, i) => Math.max(last, i.position), -1) + 1;
    await tx.insertImage(productId, { id: ctx.newId(), position, mediaId: file.id, src: file.src, altAr, altEn, width: file.width, height: file.height });
  }, { ai: true });
}

export async function updateImage(ctx: CatalogContext, actor: Actor | undefined, productId: string, imageId: string, input: UpdateImageInput): Promise<ProductView> {
  const patch = {
    ...(input.altAr === undefined ? {} : { altAr: alt(input.altAr) }),
    ...(input.altEn === undefined ? {} : { altEn: alt(input.altEn) }),
  };
  return changeImages(ctx, actor, productId, async (tx, current) => {
    if (!current.images.some((i) => i.id === imageId)) throw new AppError('not_found', 'catalog.image_not_found');
    await tx.updateImage(imageId, patch);
  });
}

/** The pictures in the order given, which names each picture of the product once and no other. */
export function reorderImages(ctx: CatalogContext, actor: Actor | undefined, productId: string, imageIds: readonly string[]): Promise<ProductView> {
  return changeImages(ctx, actor, productId, async (tx, current) => {
    const have = new Set(current.images.map((i) => i.id));
    if (imageIds.length !== have.size || new Set(imageIds).size !== have.size || imageIds.some((id) => !have.has(id))) {
      throw new AppError('invalid', 'catalog.images_order_invalid');
    }
    await tx.positionImages(imageIds.map((id, position) => ({ id, position })));
  });
}

/** Takes one off; the ones after it move up, so the places stay 0, 1, 2 and so on. */
export function detachImage(ctx: CatalogContext, actor: Actor | undefined, productId: string, imageId: string): Promise<ProductView> {
  return changeImages(ctx, actor, productId, async (tx, current) => {
    if (!current.images.some((i) => i.id === imageId)) throw new AppError('not_found', 'catalog.image_not_found');
    await tx.deleteImage(imageId);
    await tx.positionImages(current.images.filter((i) => i.id !== imageId).map((i, position) => ({ id: i.id, position })));
  });
}
