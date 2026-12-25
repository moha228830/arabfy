// What every catalog use case shares: the repository, the clock and where ids
// come from, plus the two steps all of them take: the scope check, and the
// transaction of the actor's store. All can be replaced in a test.
import { randomBytes } from 'node:crypto';
import { refuseAi, requireScope, type Actor, type Scope } from '../../../kernel/actor.ts';
import { systemClock, type Clock } from '../../../kernel/clock.ts';
import { AppError } from '../../../kernel/errors.ts';
import { newId } from '../../../kernel/ids.ts';
import type { ProductView } from '../domain/model.ts';
import type { CatalogRepository, CatalogTransaction, CatalogTx, MediaImages, Who } from './ports.ts';

export interface CatalogDeps {
  readonly repository: CatalogRepository;
  /** The store's picture library, as far as a product's pictures need it. */
  readonly media: MediaImages;
  readonly clock?: Clock;
  readonly newId?: () => string;
  readonly random?: (size: number) => Uint8Array;
}

export interface CatalogContext {
  readonly repository: CatalogRepository;
  readonly media: MediaImages;
  readonly clock: Clock;
  readonly newId: () => string;
  readonly random: (size: number) => Uint8Array;
}

export function contextOf(deps: CatalogDeps): CatalogContext {
  return { repository: deps.repository, media: deps.media, clock: deps.clock ?? systemClock, newId: deps.newId ?? newId, random: deps.random ?? randomBytes };
}

/**
 * Checks the scope in the actor's own store, then runs `fn` in that store's transaction. An AI job is refused
 * unless the use case opts it in with `{ ai: true }` (spec 12.5): what the AI may do is a short list, not what is left over.
 */
export async function asActor<T>(
  ctx: CatalogContext,
  actor: Actor | undefined,
  scope: Scope,
  fn: (tx: CatalogTx, who: Who, actor: Actor) => Promise<T>,
  options: { readonly ai?: true } = {},
): Promise<T> {
  if (actor !== undefined && options.ai !== true) refuseAi(actor);
  const checked = requireScope(actor, actor?.storeId ?? '', scope);
  return ctx.repository.inStore(checked.storeId, async (tx) => {
    // What the AI writes is not a person's touch (migration 0042); a write that does not say so is.
    if (checked.kind === 'ai_job') await tx.actingAsAi();
    return fn(tx, { kind: checked.kind, id: checked.id }, checked);
  });
}

export async function productOf(tx: CatalogTransaction, id: string): Promise<ProductView> {
  const product = await tx.product(id);
  if (product === undefined) throw new AppError('not_found', 'catalog.product_not_found');
  return product;
}

/** product.changed (spec 15.1): the product, its new version, and what changed in it. */
export async function announceProduct(
  tx: CatalogTransaction,
  product: ProductView,
  change: 'created' | 'updated',
  variantIds: readonly string[] = [],
): Promise<void> {
  await tx.announce({
    type: 'product.changed',
    entityType: 'product',
    entityId: product.id,
    entityVersion: product.version,
    payload: { change, status: product.status, published: product.status === 'active' && product.variants.length > 0, variantIds: [...variantIds].slice(0, 100) },
  });
}
