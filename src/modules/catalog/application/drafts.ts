// What an AI job made, judged as a merchant's publish button would judge it (spec
// 12.2, the data check). Read only: it finds the products and collections marked
// with the job and says, for each, what stops it being publishable. The studio's
// data check asks this and the content module's twin; both come back as a list of
// problems with a stable code.
import type { Actor } from '../../../kernel/actor.ts';
import { AppError } from '../../../kernel/errors.ts';
import type { ProductView } from '../domain/model.ts';
import { requireTitles } from '../domain/text.ts';
import { asActor, productOf } from './context.ts';
import type { CatalogContext } from './context.ts';
import { assertSellable } from './products.ts';

export interface DraftProblem {
  /** The module's own refusal code, e.g. `catalog.product_needs_variant`. */
  readonly code: string;
  readonly entity: 'catalog_product' | 'catalog_collection';
  readonly id: string;
  /** What the draft is called, so the model and the merchant can find it. */
  readonly label: string;
}

export interface DraftReport {
  readonly products: number;
  readonly collections: number;
  readonly problems: readonly DraftProblem[];
}

function codeOf(error: unknown): string | undefined {
  return error instanceof AppError ? error.code : undefined;
}

function problemOf(product: ProductView): string | undefined {
  try {
    requireTitles(product.titleAr, product.titleEn);
    assertSellable(product);
    return undefined;
  } catch (error) {
    const code = codeOf(error);
    if (code === undefined) throw error;
    return code;
  }
}

export async function reviewJobDrafts(ctx: CatalogContext, actor: Actor | undefined, jobId: string): Promise<DraftReport> {
  return asActor(
    ctx,
    actor,
    'read_products',
    async (tx) => {
      const problems: DraftProblem[] = [];
      const productIds = await tx.jobProductIds(jobId);
      for (const id of productIds) {
        const product = await productOf(tx, id);
        const code = problemOf(product);
        if (code !== undefined) problems.push({ code, entity: 'catalog_product', id, label: product.titleEn || product.titleAr });
      }
      const collectionIds = await tx.jobCollectionIds(jobId);
      for (const id of collectionIds) {
        const collection = await tx.collection(id);
        if (collection === undefined) continue;
        try {
          requireTitles(collection.titleAr, collection.titleEn);
        } catch (error) {
          const code = codeOf(error);
          if (code === undefined) throw error;
          problems.push({ code, entity: 'catalog_collection', id, label: collection.titleEn || collection.titleAr });
        }
      }
      return { products: productIds.length, collections: collectionIds.length, problems };
    },
    { ai: true },
  );
}
