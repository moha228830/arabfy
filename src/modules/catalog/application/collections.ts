// Collections (spec 9.1): made by hand, and a product may be in several. A
// collection shows in the storefront when it is active; the storefront views
// do that filtering, this only writes.
import { markerOf, refuseAi, requireOwnDraft, type Actor } from '../../../kernel/actor.ts';
import { AppError } from '../../../kernel/errors.ts';
import type { CollectionView, ProductStatus } from '../domain/model.ts';
import { isProductStatus } from '../domain/model.ts';
import { requireHandle, requireLength, requireTitles, slugOf } from '../domain/text.ts';
import { asActor, type CatalogContext } from './context.ts';
import type { CatalogTransaction, CollectionPatch } from './ports.ts';

export interface CollectionInput {
  readonly titleAr?: string | undefined;
  readonly titleEn?: string | undefined;
  readonly descriptionAr?: string | undefined;
  readonly descriptionEn?: string | undefined;
  readonly handle?: string | undefined;
  readonly status?: string | undefined;
}

const MAX_PRODUCTS = 5000;

function requireStatus(status: string): ProductStatus {
  if (!isProductStatus(status)) throw new AppError('invalid', 'catalog.status_invalid');
  return status;
}

function patchOf(input: CollectionInput): CollectionPatch {
  return {
    ...(input.titleAr === undefined ? {} : { titleAr: input.titleAr }),
    ...(input.titleEn === undefined ? {} : { titleEn: input.titleEn }),
    ...(input.descriptionAr === undefined ? {} : { descriptionAr: requireLength(input.descriptionAr) }),
    ...(input.descriptionEn === undefined ? {} : { descriptionEn: requireLength(input.descriptionEn) }),
    ...(input.handle === undefined ? {} : { handle: requireHandle(input.handle) }),
    ...(input.status === undefined ? {} : { status: requireStatus(input.status) }),
  };
}

async function collectionOf(tx: CatalogTransaction, id: string): Promise<CollectionView> {
  const found = await tx.collection(id);
  if (found === undefined) throw new AppError('not_found', 'catalog.collection_not_found');
  return found;
}

export async function createCollection(ctx: CatalogContext, actor: Actor | undefined, input: CollectionInput): Promise<CollectionView> {
  const titleAr = input.titleAr ?? '';
  const titleEn = input.titleEn ?? '';
  requireTitles(titleAr, titleEn);
  const patch = patchOf(input);
  return asActor(ctx, actor, 'write_products', async (tx, _who, by) => {
    // What the AI makes is a draft, whatever it asks for (spec 12.5).
    if (by.kind === 'ai_job' && patch.status !== undefined && patch.status !== 'draft') refuseAi(by);
    const id = ctx.newId();
    const slug = slugOf(titleEn);
    await tx.insertCollection({
      id,
      handle: patch.handle ?? (slug === '' ? `c-${Buffer.from(ctx.random(4)).toString('hex')}` : slug),
      status: patch.status ?? 'draft',
      titleAr,
      titleEn,
      descriptionAr: patch.descriptionAr ?? '',
      descriptionEn: patch.descriptionEn ?? '',
      createdByJob: markerOf(by),
    });
    return collectionOf(tx, id);
  }, { ai: true });
}

export async function updateCollection(ctx: CatalogContext, actor: Actor | undefined, collectionId: string, input: CollectionInput): Promise<CollectionView> {
  const patch = patchOf(input);
  return asActor(ctx, actor, 'write_products', async (tx, _who, by) => {
    const current = await collectionOf(tx, collectionId);
    requireOwnDraft(by, current);
    if (by.kind === 'ai_job' && patch.status !== undefined && patch.status !== 'draft') refuseAi(by);
    requireTitles(patch.titleAr ?? current.titleAr, patch.titleEn ?? current.titleEn);
    await tx.updateCollection(collectionId, patch);
    return collectionOf(tx, collectionId);
  }, { ai: true });
}

/** Replaces the products of a collection, in the order given. A product of another store is "not found". */
export async function setCollectionProducts(ctx: CatalogContext, actor: Actor | undefined, collectionId: string, productIds: readonly string[]): Promise<CollectionView> {
  const unique = [...new Set(productIds)];
  if (unique.length > MAX_PRODUCTS) throw new AppError('invalid', 'catalog.collection_too_big', { details: { max: MAX_PRODUCTS } });
  return asActor(ctx, actor, 'write_products', async (tx, _who, by) => {
    requireOwnDraft(by, await collectionOf(tx, collectionId));
    if ((await tx.countProducts(unique)) !== unique.length) throw new AppError('not_found', 'catalog.product_not_found');
    await tx.setCollectionProducts(collectionId, unique);
    return collectionOf(tx, collectionId);
  }, { ai: true });
}

export function listCollections(ctx: CatalogContext, actor: Actor | undefined): Promise<readonly CollectionView[]> {
  return asActor(ctx, actor, 'read_products', (tx) => tx.collections());
}
