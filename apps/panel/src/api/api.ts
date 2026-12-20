// Every call the panel makes to /v1, typed. One group per area of the panel, each method one route of
// docs/design/permissions.md. A store id and every other id in a path is encoded, so a value that came
// from the address bar can never change which route is called.
import { z } from 'zod';
import type { Http } from './http.ts';
import { Account, Collection, ContentType, Entry, EntryPage, FormDescription, Location, MediaItem, MediaPage, type OptionDef, Product, ProductPage, SearchHit, StockView, StoreSummary, SubmissionPage } from './schemas.ts';

const e = encodeURIComponent;
const List = <T extends z.ZodType>(item: T) => z.array(item);

export interface ProductText {
  readonly titleAr?: string;
  readonly titleEn?: string;
  readonly descriptionAr?: string;
  readonly descriptionEn?: string;
  readonly seoTitleAr?: string;
  readonly seoTitleEn?: string;
  readonly seoDescriptionAr?: string;
  readonly seoDescriptionEn?: string;
}
export interface NewProduct extends ProductText {
  readonly handle?: string;
}
export interface VariantChange {
  readonly priceMinor?: string;
  readonly compareAtMinor?: string | null;
  readonly sku?: string | null;
  readonly titleAr?: string;
  readonly titleEn?: string;
}
export interface ImageAlt {
  readonly altAr?: string;
  readonly altEn?: string;
}
export interface ImageAttach extends ImageAlt {
  readonly mediaId: string;
}
export interface CollectionText {
  readonly titleAr?: string;
  readonly titleEn?: string;
  readonly descriptionAr?: string;
  readonly descriptionEn?: string;
  readonly handle?: string;
  readonly status?: string;
}
export interface StockChange {
  readonly locationId?: string;
  readonly available: number;
  readonly lowThreshold?: number;
}
export interface FieldInput {
  readonly key: string;
  readonly type: string;
  readonly itemType?: string;
  readonly refType?: string;
  readonly labelAr: string;
  readonly labelEn: string;
  readonly required?: boolean;
  readonly hidden?: boolean;
}
export interface TypeBody {
  readonly nameAr: string;
  readonly nameEn: string;
  readonly fields: readonly FieldInput[];
}
export interface EntryBody {
  readonly values: Readonly<Record<string, unknown>>;
  readonly status?: string;
  readonly position?: number;
}
export interface PageQuery {
  readonly page?: number;
  readonly pageSize?: number;
}
export interface FileToUpload {
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly filename: string;
  readonly contentType: string;
}

const store = (storeId: string): string => `/v1/stores/${e(storeId)}`;
const catalog = (storeId: string): string => `${store(storeId)}/catalog`;
const inventory = (storeId: string): string => `${store(storeId)}/inventory`;
const content = (storeId: string): string => `${store(storeId)}/content`;
const product = (storeId: string, productId: string): string => `${catalog(storeId)}/products/${e(productId)}`;
const type = (storeId: string, handle: string): string => `${content(storeId)}/types/${e(handle)}`;

export function createApi(http: Http) {
  return {
    account: {
      me: () => http.json('GET', '/v1/account', { schema: Account }),
    },
    stores: {
      list: () => http.json('GET', '/v1/stores', { schema: List(StoreSummary) }),
    },
    products: {
      list: (storeId: string, query: { readonly status?: string; readonly limit?: number; readonly offset?: number }) =>
        http.json('GET', `${catalog(storeId)}/products`, { query, schema: ProductPage }),
      search: (storeId: string, q: string) => http.json('GET', `${catalog(storeId)}/search`, { query: { q }, schema: List(SearchHit) }),
      get: (storeId: string, productId: string) => http.json('GET', product(storeId, productId), { schema: Product }),
      create: (storeId: string, body: NewProduct) => http.json('POST', `${catalog(storeId)}/products`, { body, schema: Product }),
      update: (storeId: string, productId: string, body: ProductText) => http.json('PATCH', product(storeId, productId), { body, schema: Product }),
      publish: (storeId: string, productId: string) => http.json('POST', `${product(storeId, productId)}/publish`, { schema: Product }),
      archive: (storeId: string, productId: string) => http.json('POST', `${product(storeId, productId)}/archive`, { schema: Product }),
      changeHandle: (storeId: string, productId: string, handle: string) => http.json('PUT', `${product(storeId, productId)}/handle`, { body: { handle }, schema: Product }),
      setOptions: (storeId: string, productId: string, options: readonly OptionDef[]) =>
        http.json('PUT', `${product(storeId, productId)}/options`, { body: { options }, schema: Product }),
      generateVariants: (storeId: string, productId: string, body: { readonly priceMinor: string; readonly compareAtMinor?: string }) =>
        http.json('POST', `${product(storeId, productId)}/variants/generate`, { body, schema: Product }),
      updateVariant: (storeId: string, productId: string, variantId: string, body: VariantChange) =>
        http.json('PATCH', `${product(storeId, productId)}/variants/${e(variantId)}`, { body, schema: Product }),
      attachImage: (storeId: string, productId: string, body: ImageAttach) => http.json('POST', `${product(storeId, productId)}/images`, { body, schema: Product }),
      updateImage: (storeId: string, productId: string, imageId: string, body: ImageAlt) =>
        http.json('PATCH', `${product(storeId, productId)}/images/${e(imageId)}`, { body, schema: Product }),
      reorderImages: (storeId: string, productId: string, imageIds: readonly string[]) =>
        http.json('PUT', `${product(storeId, productId)}/images/order`, { body: { imageIds }, schema: Product }),
      detachImage: (storeId: string, productId: string, imageId: string) => http.json('DELETE', `${product(storeId, productId)}/images/${e(imageId)}`, { schema: Product }),
    },
    collections: {
      list: (storeId: string) => http.json('GET', `${catalog(storeId)}/collections`, { schema: List(Collection) }),
      create: (storeId: string, body: CollectionText) => http.json('POST', `${catalog(storeId)}/collections`, { body, schema: Collection }),
      update: (storeId: string, collectionId: string, body: CollectionText) => http.json('PATCH', `${catalog(storeId)}/collections/${e(collectionId)}`, { body, schema: Collection }),
      setProducts: (storeId: string, collectionId: string, productIds: readonly string[]) =>
        http.json('PUT', `${catalog(storeId)}/collections/${e(collectionId)}/products`, { body: { productIds }, schema: Collection }),
    },
    stock: {
      locations: (storeId: string) => http.json('GET', `${inventory(storeId)}/locations`, { schema: List(Location) }),
      get: (storeId: string, variantId: string) => http.json('GET', `${inventory(storeId)}/variants/${e(variantId)}`, { schema: StockView }),
      set: (storeId: string, variantId: string, body: StockChange) => http.json('PUT', `${inventory(storeId)}/variants/${e(variantId)}/levels`, { body, schema: StockView }),
      untrack: (storeId: string, variantId: string) => http.json('DELETE', `${inventory(storeId)}/variants/${e(variantId)}/levels`, { schema: StockView }),
    },
    content: {
      types: (storeId: string) => http.json('GET', `${content(storeId)}/types`, { schema: List(ContentType) }),
      type: (storeId: string, handle: string) => http.json('GET', type(storeId, handle), { schema: ContentType }),
      createType: (storeId: string, body: TypeBody & { readonly handle: string }) => http.json('POST', `${content(storeId)}/types`, { body, schema: ContentType }),
      updateType: (storeId: string, handle: string, body: TypeBody) => http.json('PUT', type(storeId, handle), { body, schema: ContentType }),
      deleteType: (storeId: string, handle: string) => http.empty('DELETE', type(storeId, handle)),
      form: (storeId: string, handle: string) => http.json('GET', `${type(storeId, handle)}/form`, { schema: FormDescription }),
      entries: (storeId: string, handle: string, query: PageQuery & { readonly status?: string }) =>
        http.json('GET', `${type(storeId, handle)}/entries`, { query: { status: query.status, page: query.page, pageSize: query.pageSize }, schema: EntryPage }),
      entry: (storeId: string, handle: string, entryId: string) => http.json('GET', `${type(storeId, handle)}/entries/${e(entryId)}`, { schema: Entry }),
      createEntry: (storeId: string, handle: string, body: EntryBody) => http.json('POST', `${type(storeId, handle)}/entries`, { body, schema: Entry }),
      updateEntry: (storeId: string, handle: string, entryId: string, body: EntryBody) => http.json('PUT', `${type(storeId, handle)}/entries/${e(entryId)}`, { body, schema: Entry }),
      deleteEntry: (storeId: string, handle: string, entryId: string) => http.empty('DELETE', `${type(storeId, handle)}/entries/${e(entryId)}`),
      submissions: (storeId: string, query: PageQuery) => http.json('GET', `${content(storeId)}/form-submissions`, { query: { page: query.page, pageSize: query.pageSize }, schema: SubmissionPage }),
      deleteSubmission: (storeId: string, submissionId: string) => http.empty('DELETE', `${content(storeId)}/form-submissions/${e(submissionId)}`),
    },
    media: {
      list: (storeId: string, query: { readonly limit?: number; readonly after?: string }) => http.json('GET', `${store(storeId)}/media`, { query, schema: MediaPage }),
      upload: (storeId: string, file: FileToUpload) => http.upload(`${store(storeId)}/media`, { ...file, schema: MediaItem }),
      remove: (storeId: string, mediaId: string) => http.empty('DELETE', `${store(storeId)}/media/${e(mediaId)}`),
    },
  };
}

export type Api = ReturnType<typeof createApi>;
