// upsert_products and upsert_collections (spec 12.5): the catalog's own use cases,
// run as the job. A product or collection the AI makes is a draft marked with the
// job (the catalog module sets both, because the actor is an `ai_job`), and what
// it may change is the drafts it made: a person's products answer `not_own_draft`.
import { AppError } from '../../../../kernel/errors.ts';
import type { CatalogService, ProductView } from '../../../catalog/index.ts';
import type {
  UpsertCollectionsRequest,
  UpsertCollectionsResponse,
  UpsertProductsRequest,
  UpsertProductsResponse,
  ToolProduct,
} from '../../domain/tools.ts';
import type { JobTokenClaims } from '../../domain/usage.ts';
import { aiActorFor } from './ai-actor.ts';
import { inOrder } from './in-order.ts';

export interface CatalogToolsDeps {
  readonly catalog: CatalogService;
}

function texts(product: ToolProduct): Parameters<CatalogService['updateProduct']>[2] {
  return {
    titleAr: product.titleAr,
    titleEn: product.titleEn,
    descriptionAr: product.descriptionAr,
    descriptionEn: product.descriptionEn,
  };
}

/** The price every variant of the product has: set it on the ones that are there, after the options made them. */
async function priced(catalog: CatalogService, actor: ReturnType<typeof aiActorFor>, made: ProductView, product: ToolProduct): Promise<ProductView> {
  const wanted = product.priceMinor ?? made.variants[0]?.priceMinor;
  const optionsChanged = product.options !== undefined;
  if (wanted === undefined) {
    if (optionsChanged) throw new AppError('invalid', 'tool.price_required');
    return made;
  }
  if (product.priceMinor === undefined && !optionsChanged) return made;
  let view = await catalog.generateVariants(actor, made.id, { priceMinor: wanted, compareAtMinor: product.compareAtMinor });
  // A variant that was already there keeps its own price in generateVariants; the tool's price is for all of them.
  for (const variant of view.variants) {
    if (product.priceMinor !== undefined && (variant.priceMinor !== product.priceMinor || product.compareAtMinor !== undefined)) {
      view = await catalog.updateVariant(actor, made.id, variant.id, { priceMinor: product.priceMinor, compareAtMinor: product.compareAtMinor });
    }
  }
  return view;
}

export function createUpsertProducts(deps: CatalogToolsDeps): (claims: JobTokenClaims, request: UpsertProductsRequest) => Promise<UpsertProductsResponse> {
  const { catalog } = deps;
  return async (claims, request) => {
    const actor = aiActorFor(claims);
    const done = await inOrder(
      request.products,
      async (product) => {
        let view: ProductView;
        if (product.id === undefined) {
          view = await catalog.createProduct(actor, { ...texts(product), handle: product.handle });
        } else {
          // A handle is the product's address: it is chosen once, when the product is made.
          if (product.handle !== undefined) throw new AppError('invalid', 'tool.handle_on_update');
          view = await catalog.updateProduct(actor, product.id, texts(product));
        }
        if (product.options !== undefined) view = await catalog.setOptions(actor, view.id, product.options);
        view = await priced(catalog, actor, view, product);
        return view;
      },
      (view) => view.id,
    );
    return { products: done.map((view) => ({ id: view.id, handle: view.handle, status: 'draft' as const, variants: view.variants.length })) };
  };
}

export function createUpsertCollections(deps: CatalogToolsDeps): (claims: JobTokenClaims, request: UpsertCollectionsRequest) => Promise<UpsertCollectionsResponse> {
  const { catalog } = deps;
  return async (claims, request) => {
    const actor = aiActorFor(claims);
    const done = await inOrder(
      request.collections,
      async (collection) => {
        const fields = { titleAr: collection.titleAr, titleEn: collection.titleEn, descriptionAr: collection.descriptionAr, descriptionEn: collection.descriptionEn };
        // A handle is the collection's address: it is chosen once, when the collection is made.
        if (collection.id !== undefined && collection.handle !== undefined) throw new AppError('invalid', 'tool.handle_on_update');
        let view =
          collection.id === undefined
            ? await catalog.createCollection(actor, { ...fields, handle: collection.handle })
            : await catalog.updateCollection(actor, collection.id, fields);
        if (collection.productIds !== undefined) view = await catalog.setCollectionProducts(actor, view.id, collection.productIds);
        return view;
      },
      (view) => view.id,
    );
    return { collections: done.map((view) => ({ id: view.id, handle: view.handle, status: 'draft' as const })) };
  };
}
