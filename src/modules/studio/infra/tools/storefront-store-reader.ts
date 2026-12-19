// StoreReader over the storefront data reader (spec §11.6): what the theme itself
// can see of a store, which in m1 is the published views only. It is given the
// functions that open the reader (the composition root binds them to the themes
// module's `openStorefrontData`), so this file reaches no other module's code.
// The shapes below are the few fields it reads, a structural subset of the
// themes module's StorefrontData; a drift in a name fails the typecheck where
// the root binds them, and the tests here run the real reader.
import type { StoreReader, StoreSnapshot } from '../../application/tools/index.ts';

interface Money {
  readonly amount: string;
  readonly currency: string;
}

interface Page<T> {
  readonly items: readonly T[];
  readonly total: number;
}

interface PageRequest {
  readonly page: number;
  readonly pageSize: number;
}

export interface ReaderData {
  shop(): Promise<{ readonly name: string; readonly currency: string; readonly locales: readonly string[] }>;
  allProducts(page: PageRequest): Promise<Page<{ readonly handle: string; readonly title: string; readonly priceMin: Money; readonly available: boolean }>>;
  collections(page: PageRequest): Promise<Page<{ readonly handle: string; readonly title: string; readonly productCount: number }>>;
}

export interface OpenedReader {
  readonly data: ReaderData;
  close(): Promise<void>;
}

export interface StorefrontStoreReaderDeps {
  openStore(storeId: string): Promise<OpenedReader>;
  openSample(): Promise<OpenedReader>;
  /** False for a store created a moment ago: the reader refuses a store with no profile, and such a store has nothing to show. */
  hasProfile(storeId: string): Promise<boolean>;
  /** The store's own content type names. */
  contentTypes(storeId: string): Promise<readonly string[]>;
  /** The sample store's content type names. */
  sampleContentTypes: readonly string[];
}

const LISTED = 40;

const NO_DATA = (contentTypes: readonly string[]): StoreSnapshot => ({
  source: 'store',
  name: '',
  currency: '',
  locales: [],
  totalProducts: 0,
  products: [],
  totalCollections: 0,
  collections: [],
  contentTypes,
});
const FIRST: PageRequest = { page: 1, pageSize: LISTED };

async function snapshotOf(opened: OpenedReader, source: StoreSnapshot['source'], contentTypes: readonly string[]): Promise<StoreSnapshot> {
  try {
    const shop = await opened.data.shop();
    const products = await opened.data.allProducts(FIRST);
    const collections = await opened.data.collections(FIRST);
    return {
      source,
      name: shop.name,
      currency: shop.currency,
      locales: shop.locales,
      totalProducts: products.total,
      products: products.items.map((product) => ({
        handle: product.handle,
        title: product.title,
        price: `from ${product.priceMin.amount} minor units of ${product.priceMin.currency}`,
        available: product.available,
      })),
      totalCollections: collections.total,
      collections: collections.items.map((collection) => ({ handle: collection.handle, title: collection.title, productCount: collection.productCount })),
      contentTypes,
    };
  } finally {
    await opened.close();
  }
}

export function createStorefrontStoreReader(deps: StorefrontStoreReaderDeps): StoreReader {
  return {
    async read(storeId) {
      const contentTypes = await deps.contentTypes(storeId);
      if (!(await deps.hasProfile(storeId))) return NO_DATA(contentTypes);
      const opened = await deps.openStore(storeId);
      return snapshotOf(opened, 'store', contentTypes);
    },
    async sample() {
      return snapshotOf(await deps.openSample(), 'sample', deps.sampleContentTypes);
    },
  };
}
