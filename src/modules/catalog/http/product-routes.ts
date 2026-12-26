// The product routes of the panel (spec 9.1, 9.3): products, options and
// variants, collections, handles and search. Every one is a `store` route, so a
// store that is not the caller's is 404 before the handler runs (TEN-4), and the
// scope in the declaration is the scope the use case demands again.
//
// The paths sit under /catalog so that they are the catalog's own: /products and
// /inventory belong to the permission-table fixtures (test/support/http-fixture.ts).
import { z } from 'zod';
import { parseInput } from '../../../kernel/http/validate.ts';
import type { RoutePlugin, RouteScope } from '../../../kernel/http/routes.ts';
import type { CatalogService } from '../application/service.ts';

/** What the product routes use of the catalog module. */
export type ProductApi = Pick<
  CatalogService,
  | 'createProduct'
  | 'updateProduct'
  | 'publishProduct'
  | 'archiveProduct'
  | 'deleteProduct'
  | 'duplicateProduct'
  | 'changeHandle'
  | 'getProduct'
  | 'listProducts'
  | 'findByHandle'
  | 'setOptions'
  | 'generateVariants'
  | 'updateVariant'
  | 'attachImage'
  | 'updateImage'
  | 'reorderImages'
  | 'detachImage'
  | 'createCollection'
  | 'updateCollection'
  | 'setCollectionProducts'
  | 'listCollections'
  | 'search'
>;

const TEXT = z.string().max(200);
const LONG = z.string().max(20_000);
const MINOR = z.string().max(20);
const ID = z.string().max(64);
const STATUS = z.string().max(20);

const PRODUCT = {
  titleAr: TEXT.optional(),
  titleEn: TEXT.optional(),
  descriptionAr: LONG.optional(),
  descriptionEn: LONG.optional(),
  seoTitleAr: TEXT.optional(),
  seoTitleEn: TEXT.optional(),
  seoDescriptionAr: z.string().max(500).optional(),
  seoDescriptionEn: z.string().max(500).optional(),
  brand: z.string().max(120).optional(),
  tags: z.array(z.string().max(80)).max(60).optional(),
  publishAt: z.string().max(40).nullable().optional(),
  unpublishAt: z.string().max(40).nullable().optional(),
  preorder: z.boolean().optional(),
  preorderExpectedOn: z.string().max(12).nullable().optional(),
  soldByWeight: z.boolean().optional(),
  unitAr: z.string().max(60).optional(),
  unitEn: z.string().max(60).optional(),
  quantityStep: z.number().optional(),
  minQuantity: z.number().optional(),
  maxQuantity: z.number().nullable().optional(),
};
// A new product or collection names itself in one language at least; the use case judges what is written.
const named = (v: { titleAr?: string | undefined; titleEn?: string | undefined }): boolean => v.titleAr !== undefined || v.titleEn !== undefined;
const CREATE_PRODUCT = z.strictObject({ ...PRODUCT, handle: TEXT.optional() }).refine(named);
const UPDATE_PRODUCT = z.strictObject(PRODUCT);
const HANDLE = z.strictObject({ handle: TEXT });
const OPTION = z.strictObject({ nameAr: TEXT, nameEn: TEXT, valuesAr: z.array(TEXT).max(101), valuesEn: z.array(TEXT).max(101), valueIds: z.array(ID.nullable()).max(101).optional() });
const OPTIONS = z.strictObject({ options: z.array(OPTION).max(4) });
const GENERATE = z.strictObject({ priceMinor: MINOR, compareAtMinor: MINOR.optional() });
const VARIANT = z.strictObject({ priceMinor: MINOR.optional(), compareAtMinor: MINOR.nullable().optional(), sku: TEXT.nullable().optional(), titleAr: TEXT.optional(), titleEn: TEXT.optional(), disabled: z.boolean().optional(),
  costMinor: MINOR.nullable().optional(), barcode: z.string().max(80).optional(), weightGrams: z.number().nullable().optional(), imageId: ID.nullable().optional() });
const CONDITIONS = z.strictObject({ match: z.string().max(10), rules: z.array(z.record(z.string(), z.unknown())).max(20) });
const COLLECTION_FIELDS = { titleAr: TEXT.optional(), titleEn: TEXT.optional(), descriptionAr: LONG.optional(), descriptionEn: LONG.optional(), handle: TEXT.optional(), status: STATUS.optional(), parentId: ID.nullable().optional(), kind: z.string().max(10).optional(), conditions: CONDITIONS.optional() };
const CREATE_COLLECTION = z.strictObject(COLLECTION_FIELDS).refine(named);
const COLLECTION = z.strictObject(COLLECTION_FIELDS);
const COLLECTION_PRODUCTS = z.strictObject({ productIds: z.array(ID).max(5000) });
const LIST = z.object({ status: STATUS.optional(), limit: z.coerce.number().int().optional(), after: z.string().max(200).optional() });
const SEARCH = z.object({ q: z.string().max(400), limit: z.coerce.number().int().optional() });
const PRODUCT_PARAMS = z.object({ productId: ID });
const VARIANT_PARAMS = z.object({ productId: ID, variantId: ID });
const COLLECTION_PARAMS = z.object({ collectionId: ID });
const IMAGE_PARAMS = z.object({ productId: ID, imageId: ID });
const ALT = z.string().max(400);
const ATTACH_IMAGE = z.strictObject({ mediaId: ID, altAr: ALT.optional(), altEn: ALT.optional() });
const UPDATE_IMAGE = z.strictObject({ altAr: ALT.optional(), altEn: ALT.optional() });
const IMAGE_ORDER = z.strictObject({ imageIds: z.array(ID).max(100) });
const HANDLE_PARAMS = z.object({ handle: z.string().max(200) });

const READ = { kind: 'store', scope: 'read_products', storeParam: 'storeId' } as const;
const WRITE = { kind: 'store', scope: 'write_products', storeParam: 'storeId' } as const;
const BASE = '/v1/stores/:storeId/catalog';

export function productRoutes({ catalog }: { readonly catalog: ProductApi }): RoutePlugin {
  return (routes: RouteScope) => {
    routes.get(`${BASE}/products`, READ, ({ actor, request }) => catalog.listProducts(actor, parseInput(LIST, request.query)));
    routes.post(`${BASE}/products`, WRITE, async ({ actor, request, reply }) => {
      const created = await catalog.createProduct(actor, parseInput(CREATE_PRODUCT, request.body));
      return reply.code(201).send(created);
    });
    routes.get(`${BASE}/products/:productId`, READ, ({ actor, request }) => catalog.getProduct(actor, parseInput(PRODUCT_PARAMS, request.params).productId));
    routes.patch(`${BASE}/products/:productId`, WRITE, ({ actor, request }) =>
      catalog.updateProduct(actor, parseInput(PRODUCT_PARAMS, request.params).productId, parseInput(UPDATE_PRODUCT, request.body)),
    );
    routes.put(`${BASE}/products/:productId/handle`, WRITE, ({ actor, request }) =>
      catalog.changeHandle(actor, parseInput(PRODUCT_PARAMS, request.params).productId, parseInput(HANDLE, request.body).handle),
    );
    routes.post(`${BASE}/products/:productId/publish`, WRITE, ({ actor, request }) => catalog.publishProduct(actor, parseInput(PRODUCT_PARAMS, request.params).productId));
    routes.post(`${BASE}/products/:productId/archive`, WRITE, ({ actor, request }) => catalog.archiveProduct(actor, parseInput(PRODUCT_PARAMS, request.params).productId));
    routes.delete(`${BASE}/products/:productId`, WRITE, ({ actor, request }) => catalog.deleteProduct(actor, parseInput(PRODUCT_PARAMS, request.params).productId));
    routes.post(`${BASE}/products/:productId/duplicate`, WRITE, async ({ actor, request, reply }) => {
      const copy = await catalog.duplicateProduct(actor, parseInput(PRODUCT_PARAMS, request.params).productId);
      return reply.code(201).send(copy);
    });
    routes.put(`${BASE}/products/:productId/options`, WRITE, ({ actor, request }) =>
      catalog.setOptions(actor, parseInput(PRODUCT_PARAMS, request.params).productId, parseInput(OPTIONS, request.body).options),
    );
    routes.post(`${BASE}/products/:productId/variants/generate`, WRITE, ({ actor, request }) =>
      catalog.generateVariants(actor, parseInput(PRODUCT_PARAMS, request.params).productId, parseInput(GENERATE, request.body)),
    );
    routes.patch(`${BASE}/products/:productId/variants/:variantId`, WRITE, ({ actor, request }) => {
      const { productId, variantId } = parseInput(VARIANT_PARAMS, request.params);
      return catalog.updateVariant(actor, productId, variantId, parseInput(VARIANT, request.body));
    });

    routes.post(`${BASE}/products/:productId/images`, WRITE, async ({ actor, request, reply }) => {
      const attached = await catalog.attachImage(actor, parseInput(PRODUCT_PARAMS, request.params).productId, parseInput(ATTACH_IMAGE, request.body));
      return reply.code(201).send(attached);
    });
    routes.put(`${BASE}/products/:productId/images/order`, WRITE, ({ actor, request }) =>
      catalog.reorderImages(actor, parseInput(PRODUCT_PARAMS, request.params).productId, parseInput(IMAGE_ORDER, request.body).imageIds),
    );
    routes.patch(`${BASE}/products/:productId/images/:imageId`, WRITE, ({ actor, request }) => {
      const { productId, imageId } = parseInput(IMAGE_PARAMS, request.params);
      return catalog.updateImage(actor, productId, imageId, parseInput(UPDATE_IMAGE, request.body));
    });
    routes.delete(`${BASE}/products/:productId/images/:imageId`, WRITE, ({ actor, request }) => {
      const { productId, imageId } = parseInput(IMAGE_PARAMS, request.params);
      return catalog.detachImage(actor, productId, imageId);
    });

    // What a storefront asks for a url: the product, a 301 to its new handle, or nothing.
    routes.get(`${BASE}/handles/:handle`, READ, ({ actor, request }) => catalog.findByHandle(actor, parseInput(HANDLE_PARAMS, request.params).handle));
    routes.get(`${BASE}/search`, READ, ({ actor, request }) => catalog.search(actor, parseInput(SEARCH, request.query)));

    routes.get(`${BASE}/collections`, READ, ({ actor }) => catalog.listCollections(actor));
    routes.post(`${BASE}/collections`, WRITE, async ({ actor, request, reply }) => {
      const created = await catalog.createCollection(actor, parseInput(CREATE_COLLECTION, request.body));
      return reply.code(201).send(created);
    });
    routes.patch(`${BASE}/collections/:collectionId`, WRITE, ({ actor, request }) =>
      catalog.updateCollection(actor, parseInput(COLLECTION_PARAMS, request.params).collectionId, parseInput(COLLECTION, request.body)),
    );
    routes.put(`${BASE}/collections/:collectionId/products`, WRITE, ({ actor, request }) =>
      catalog.setCollectionProducts(actor, parseInput(COLLECTION_PARAMS, request.params).collectionId, parseInput(COLLECTION_PRODUCTS, request.body).productIds),
    );
  };
}
