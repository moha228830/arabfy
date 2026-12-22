// What a failed build job leaves behind in the catalog, taken away (spec 12.2). The job's theme is thrown away
// when it fails; its products and collections must go with it, or the next build makes its own beside them and
// the merchant's list shows every item twice. But only what no person has touched: a draft somebody edited,
// published or put into their own collection is theirs now, and so is anything a cart, an order or a stock
// level names. When the facts say anything else, the draft stays.
import { AppError } from '../../../kernel/errors.ts';
import type { Actor } from '../../../kernel/actor.ts';
import { asActor, type CatalogContext } from './context.ts';
import type { DraftCollectionFacts, DraftProductFacts } from './ports.ts';

export interface DropReport {
  readonly removed: { readonly products: number; readonly collections: number };
  readonly kept: { readonly products: number; readonly collections: number };
}

/** A product no person has touched and nothing depends on: still a draft, in no collection but the job's own plain drafts. */
export function productIsUntouched(p: DraftProductFacts): boolean {
  return p.status === 'draft' && !p.touchedByPerson && !p.referenced && !p.inOtherCollection;
}

export function collectionIsUntouched(c: DraftCollectionFacts): boolean {
  return c.status === 'draft' && !c.touchedByPerson;
}

/**
 * Removes the products and collections `jobId` made that no person has touched. Only the job itself may ask (an
 * `ai_job` actor whose id is the job): a person's actor, or another job's, is refused. The store is the actor's,
 * so one store's clean-up never reaches another's rows.
 */
export async function dropJobDrafts(ctx: CatalogContext, actor: Actor | undefined, jobId: string): Promise<DropReport> {
  return asActor(
    ctx,
    actor,
    'write_products',
    async (tx, _who, by) => {
      if (by.kind !== 'ai_job' || by.id !== jobId) throw new AppError('forbidden', 'actor.not_own_draft');
      const products = await tx.jobProductFacts(jobId);
      const collections = await tx.jobCollectionFacts(jobId);
      const dropProducts = products.filter(productIsUntouched).map((p) => p.id);
      const dropCollections = collections.filter(collectionIsUntouched).map((c) => c.id);
      await tx.deleteProducts(dropProducts);
      await tx.deleteCollections(dropCollections);
      return {
        removed: { products: dropProducts.length, collections: dropCollections.length },
        kept: { products: products.length - dropProducts.length, collections: collections.length - dropCollections.length },
      };
    },
    { ai: true },
  );
}
