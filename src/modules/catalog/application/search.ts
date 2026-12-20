// Search (spec 9.3): by title, description and SKU, with Arabic spelling folded
// the same way for what is stored and for what is asked.
import type { Actor } from '../../../kernel/actor.ts';
import type { SearchHit } from '../domain/model.ts';
import { MAX_RESULTS, requireQuery } from '../domain/search.ts';
import { asActor, type CatalogContext } from './context.ts';

export async function searchProducts(ctx: CatalogContext, actor: Actor | undefined, input: { readonly q: string; readonly limit?: number | undefined }): Promise<readonly SearchHit[]> {
  const q = requireQuery(input.q);
  const limit = Math.min(Math.max(Math.trunc(input.limit ?? 20), 1), MAX_RESULTS);
  return asActor(ctx, actor, 'read_products', (tx) => tx.search(q, limit));
}
