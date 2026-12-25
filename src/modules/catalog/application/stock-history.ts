// The stock history of a variant (spec 18.5, CAT-24): every movement with its reason, who made it and when.
import type { Actor } from '../../../kernel/actor.ts';
import { AppError } from '../../../kernel/errors.ts';
import { decodeCursor, encodeCursor } from '../domain/cursor.ts';
import { isUuid } from '../domain/stock.ts';
import { asActor, type CatalogContext } from './context.ts';
import type { StockMovement } from './extras-ports.ts';

export interface MovementPage {
  readonly items: readonly StockMovement[];
  readonly limit: number;
  /** The `after` of the page that follows; null at the end. */
  readonly next: string | null;
}

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

export async function listStockMovements(ctx: CatalogContext, actor: Actor | undefined, variantId: string, input: { readonly limit?: number | undefined; readonly after?: string | undefined }): Promise<MovementPage> {
  const limit = Math.min(Math.max(Math.trunc(input.limit ?? DEFAULT_LIMIT), 1), MAX_LIMIT);
  const after = input.after === undefined ? undefined : decodeCursor(input.after);
  return asActor(ctx, actor, 'read_inventory', async (tx) => {
    // The history outlives a deleted variant, so the variant need only be a well-formed id.
    if (!isUuid(variantId)) throw new AppError('not_found', 'catalog.variant_not_found');
    const page = await tx.stockMovements(variantId, limit, after);
    return { items: page.items, limit, next: page.next === null ? null : encodeCursor(page.next) };
  });
}
