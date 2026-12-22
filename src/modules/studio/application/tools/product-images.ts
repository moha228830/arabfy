// product_images (spec 12.5, EDT-14): a picture for each suggested product the AI made.
//   1. before any money moves: every product named must be a DRAFT this very job made (a person's product, another job's,
//      another store's, and one that is not there all answer `actor.not_own_draft`), and have room for the pictures asked;
//   2. the pictures are made by generate_images itself, so the per-job count, the ledger rows reserved before the provider
//      is asked and the cost caps are the ones the theme's pictures meet;
//   3. each picture made is kept in the store's media library and attached to its product by the catalog's own use case,
//      as the job. Nothing is published and nothing is changed but the product's pictures.
// One picture failing never takes its sisters with it: the answer is one result per picture, in the order asked.
import { AppError } from '../../../../kernel/errors.ts';
import { MAX_IMAGES } from '../../../catalog/index.ts';
import type { GenerateImagesRequest, GenerateImagesResponse, ProductImageResult, ProductImagesRequest, ProductImagesResponse } from '../../domain/tools.ts';
import type { JobTokenClaims } from '../../domain/usage.ts';
import { aiActorFor } from './ai-actor.ts';
import type { CatalogTools, PictureStore } from './ports.ts';

export interface ProductImagesDeps {
  readonly catalog: CatalogTools;
  readonly pictures: PictureStore;
  /** The theme's own picture maker, with its limits and its ledger. */
  readonly generate: (claims: JobTokenClaims, request: GenerateImagesRequest) => Promise<GenerateImagesResponse>;
}

const failure = (productId: string, detail: string): ProductImageResult => ({ productId, ok: false, detail });

export function createProductImages(deps: ProductImagesDeps): (claims: JobTokenClaims, request: ProductImagesRequest) => Promise<ProductImagesResponse> {
  return async (claims, request) => {
    const actor = aiActorFor(claims);
    const own = new Map((await deps.catalog.jobDraftProducts(actor, claims.jobId)).map((product) => [product.id, product.pictures]));
    const wanted = new Map<string, number>();
    for (const [index, one] of request.images.entries()) {
      const have = own.get(one.productId);
      if (have === undefined) throw new AppError('forbidden', 'actor.not_own_draft', { details: { item: index + 1 } });
      wanted.set(one.productId, (wanted.get(one.productId) ?? 0) + 1);
      if (have + (wanted.get(one.productId) ?? 0) > MAX_IMAGES) throw new AppError('limit', 'catalog.images_limit', { details: { item: index + 1, max: MAX_IMAGES } });
    }

    // The names only keep the answers apart: a picture asked for here is never written to the theme.
    const made = await deps.generate(claims, { images: request.images.map((one, index) => ({ prompt: one.prompt, out: `assets/product-${String(index)}.jpg`, shape: one.shape ?? 'square' })) });

    const results: ProductImageResult[] = [];
    for (const [index, one] of request.images.entries()) {
      const picture = made.results[index];
      if (picture === undefined || !picture.ok) {
        results.push(failure(one.productId, picture === undefined ? 'The picture was not made.' : picture.detail));
        continue;
      }
      try {
        const mediaId = await deps.pictures.save(claims, { bytes: Buffer.from(picture.dataBase64, 'base64'), contentType: picture.contentType });
        const view = await deps.catalog.attachImage(actor, one.productId, { mediaId, altAr: one.altAr, altEn: one.altEn });
        results.push({ productId: one.productId, ok: true, mediaId, pictures: view.images.length });
      } catch (error) {
        // The picture was paid for; the product keeps none. Our own refusals say why, anything else says nothing.
        results.push(failure(one.productId, error instanceof AppError ? `The picture could not be attached (${error.code}).` : 'The picture could not be kept; try again.'));
      }
    }
    return { results };
  };
}
