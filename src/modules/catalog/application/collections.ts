// Collections (spec 9.1): made by hand, and a product may be in several. A
// collection shows in the storefront when it is active; the storefront views
// do that filtering, this only writes.
import { markerOf, refuseAi, requireOwnDraft, type Actor } from '../../../kernel/actor.ts';
import { AppError } from '../../../kernel/errors.ts';
import type { CollectionView, ProductStatus, SmartConditions } from '../domain/model.ts';
import { COLLECTION_KINDS, isProductStatus } from '../domain/model.ts';
import { checkConditions } from '../domain/smart.ts';
import { requireHandle, requireLength, requireTitles, slugOf } from '../domain/text.ts';
import { asActor, type CatalogContext } from './context.ts';
import type { CatalogTransaction, CatalogTx, CollectionPatch } from './ports.ts';

export interface CollectionInput {
  readonly titleAr?: string | undefined;
  readonly titleEn?: string | undefined;
  readonly descriptionAr?: string | undefined;
  readonly descriptionEn?: string | undefined;
  readonly handle?: string | undefined;
  readonly status?: string | undefined;
  /** The collection this one sits under; null makes it a top-level one again. Not itself, not a descendant, at most three levels. */
  readonly parentId?: string | null | undefined;
  /** 'smart' puts products in by `conditions` and keeps them right when a product changes; 'manual' (the default) is a hand-made list. */
  readonly kind?: string | undefined;
  /** For a smart collection: { match, rules } (spec 18.5). */
  readonly conditions?: unknown;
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
    ...(input.parentId === undefined ? {} : { parentId: input.parentId }),
  };
}

function kindOf(kind: string | undefined): 'manual' | 'smart' | undefined {
  if (kind === undefined) return undefined;
  const found = COLLECTION_KINDS.find((k) => k === kind);
  if (found === undefined) throw new AppError('invalid', 'catalog.collection_kind_invalid');
  return found;
}

/** A rule on a custom field must name a definition of this store. */
async function requireKnownFields(tx: CatalogTx, conditions: SmartConditions): Promise<void> {
  for (const rule of conditions.rules) {
    if (rule.field === 'custom' && (await tx.fieldDef(rule.def)) === undefined) throw new AppError('invalid', 'catalog.conditions_invalid');
  }
}

async function requireParent(tx: CatalogTx, parentId: string | null | undefined): Promise<void> {
  if (parentId === undefined || parentId === null) return;
  if ((await tx.collection(parentId)) === undefined) throw new AppError('not_found', 'catalog.collection_not_found');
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
  const kind = kindOf(input.kind) ?? 'manual';
  const smart = kind === 'smart';
  const conditions = smart ? checkConditions(input.conditions) : null;
  if (!smart && input.conditions !== undefined && input.conditions !== null) throw new AppError('invalid', 'catalog.conditions_invalid');
  return asActor(ctx, actor, 'write_products', async (tx, _who, by) => {
    // What the AI makes is a draft, whatever it asks for (spec 12.5).
    if (by.kind === 'ai_job' && patch.status !== undefined && patch.status !== 'draft') refuseAi(by);
    if (conditions !== null) await requireKnownFields(tx, conditions);
    await requireParent(tx, patch.parentId);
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
      parentId: patch.parentId ?? null,
      kind,
      conditions,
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
    await requireParent(tx, patch.parentId);
    const kind = kindOf(input.kind) ?? current.kind;
    let change: CollectionPatch = patch;
    if (kind === 'smart') {
      const conditions = input.conditions === undefined ? current.conditions : checkConditions(input.conditions);
      if (conditions === null) throw new AppError('invalid', 'catalog.conditions_invalid');
      await requireKnownFields(tx, conditions);
      if (kind !== current.kind || input.conditions !== undefined) change = { ...change, kind, conditions };
    } else if (kind !== current.kind) {
      // Smart to manual: the products it holds now stay, and become a list a person keeps.
      change = { ...change, kind, conditions: null };
    } else if (input.conditions !== undefined && input.conditions !== null) {
      throw new AppError('invalid', 'catalog.conditions_invalid');
    }
    await tx.updateCollection(collectionId, change);
    return collectionOf(tx, collectionId);
  }, { ai: true });
}

/** Replaces the products of a collection, in the order given. A product of another store is "not found". */
export async function setCollectionProducts(ctx: CatalogContext, actor: Actor | undefined, collectionId: string, productIds: readonly string[]): Promise<CollectionView> {
  const unique = [...new Set(productIds)];
  if (unique.length > MAX_PRODUCTS) throw new AppError('invalid', 'catalog.collection_too_big', { details: { max: MAX_PRODUCTS } });
  return asActor(ctx, actor, 'write_products', async (tx, _who, by) => {
    const target = await collectionOf(tx, collectionId);
    requireOwnDraft(by, target);
    // A smart collection's products are its conditions' to say: a hand-made list would be undone by the next change.
    if (target.kind === 'smart') throw new AppError('conflict', 'catalog.collection_is_smart');
    if ((await tx.countProducts(unique)) !== unique.length) throw new AppError('not_found', 'catalog.product_not_found');
    await tx.setCollectionProducts(collectionId, unique);
    return collectionOf(tx, collectionId);
  }, { ai: true });
}

export function listCollections(ctx: CatalogContext, actor: Actor | undefined): Promise<readonly CollectionView[]> {
  return asActor(ctx, actor, 'read_products', (tx) => tx.collections());
}
