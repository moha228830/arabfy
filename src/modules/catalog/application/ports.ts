// What the use cases need from storage. The Postgres implementation is in
// infra/ and is built in the composition root; the use cases see only this.
// Every method runs inside the one transaction `inStore` opened for one store.
import type { Cursor } from '../domain/cursor.ts';
import type { ProductSettingsPatch } from '../domain/product-rules.ts';
import type { ExtrasTransaction } from './extras-ports.ts';
import type { NewEvent } from '../../../kernel/events/envelope.ts';
import type { CurrencyCode } from '../../../kernel/money/currencies.ts';
import type {
  CollectionKind,
  CollectionView,
  LocationView,
  ProductOption,
  ProductStatus,
  ProductSummary,
  ProductView,
  SearchHit,
  SmartConditions,
  StockLevel,
} from '../domain/model.ts';

export interface NewProduct {
  readonly id: string;
  readonly handle: string;
  readonly titleAr: string;
  readonly titleEn: string;
  readonly descriptionAr: string;
  readonly descriptionEn: string;
  readonly seoTitleAr: string;
  readonly seoTitleEn: string;
  readonly seoDescriptionAr: string;
  readonly seoDescriptionEn: string;
  readonly at: Date;
  /** The AI job that made the product; none for a person's. */
  readonly createdByJob?: string | undefined;
}

/** The columns a change may name; a field left out is left alone. */
export interface ProductPatch extends ProductSettingsPatch {
  readonly handle?: string;
  readonly status?: ProductStatus;
  readonly titleAr?: string;
  readonly titleEn?: string;
  readonly descriptionAr?: string;
  readonly descriptionEn?: string;
  readonly seoTitleAr?: string;
  readonly seoTitleEn?: string;
  readonly seoDescriptionAr?: string;
  readonly seoDescriptionEn?: string;
}

export interface ProductFilter {
  readonly status?: ProductStatus;
  readonly limit: number;
  /** The rows after this place in the list (newest first); the first page when left out. */
  readonly after?: Cursor;
}

export interface NewVariant {
  readonly id: string;
  readonly position: number;
  readonly titleAr: string;
  readonly titleEn: string;
  readonly optionValuesAr: readonly string[];
  readonly optionValuesEn: readonly string[];
  readonly optionValueIds: readonly string[];
  readonly priceMinor: bigint;
  readonly compareAtMinor: bigint | null;
  readonly costMinor?: bigint | null;
  readonly barcode?: string;
  readonly weightGrams?: number | null;
}

export interface VariantPatch {
  readonly titleAr?: string;
  readonly titleEn?: string;
  readonly priceMinor?: bigint;
  readonly compareAtMinor?: bigint | null;
  readonly sku?: string | null;
  readonly disabled?: boolean;
  readonly costMinor?: bigint | null;
  readonly barcode?: string;
  readonly weightGrams?: number | null;
  readonly imageId?: string | null;
}

export type HandleLookup =
  | { readonly kind: 'product'; readonly id: string }
  | { readonly kind: 'redirect'; readonly handle: string }
  | { readonly kind: 'none' };

export interface NewCollection {
  readonly id: string;
  readonly handle: string;
  readonly status: ProductStatus;
  readonly titleAr: string;
  readonly titleEn: string;
  readonly descriptionAr: string;
  readonly descriptionEn: string;
  readonly createdByJob?: string | undefined;
  readonly parentId?: string | null;
  readonly kind?: CollectionKind;
  readonly conditions?: SmartConditions | null;
}

export type CollectionPatch = Partial<Omit<NewCollection, 'id' | 'createdByJob'>>;

/** The level of one variant at one location after a stock change, with what the events need. */
export interface LevelChange {
  readonly variantId: string;
  readonly locationId: string;
  readonly levelId: string;
  readonly version: number;
  /** The count before the change; null when the variant was not tracked here. */
  readonly before: number | null;
  readonly available: number;
  readonly threshold: number;
}

/** One line of an order's reservation: the level after it, and how much it took. */
export interface ReservedLine extends LevelChange {
  readonly quantity: number;
}

/** One line given back: where, how much, and the count after. */
export interface ReleasedLine {
  readonly variantId: string;
  readonly locationId: string;
  readonly available: number;
  readonly quantity: number;
}

/** A picture ready to be written under a product: the file it is and what the storefront reads of it. */
export interface NewImage {
  readonly id: string;
  readonly position: number;
  readonly mediaId: string;
  readonly src: string;
  readonly altAr: string;
  readonly altEn: string;
  readonly width: number;
  readonly height: number;
}

export interface ImagePatch {
  readonly altAr?: string;
  readonly altEn?: string;
}

/** What the catalog asks of the media library, and nothing else: main.ts fills it from the media module. */
export type MediaLookup =
  | { readonly kind: 'image'; readonly id: string; /** The media host's address of the file. */ readonly src: string; readonly width: number; readonly height: number }
  | { readonly kind: 'other' }
  | { readonly kind: 'none' };

export interface MediaImages {
  /** The store's own file by id: a file of another store, or none, is `none`. */
  lookup(storeId: string, mediaId: string): Promise<MediaLookup>;
}

export interface Who {
  readonly kind: string;
  readonly id: string;
}

export interface CatalogTransaction {
  currency(): Promise<CurrencyCode>;

  product(id: string): Promise<ProductView | undefined>;
  /** One page, how many products the filter matches in all, and where the page after it starts (null at the end). */
  products(filter: ProductFilter): Promise<{ readonly items: readonly ProductSummary[]; readonly total: number; readonly next: Cursor | null }>;
  handleInUse(handle: string): Promise<boolean>;
  /** Which of these handles a product of the store already has (the import's check, one query for the file). */
  handlesInUse(handles: readonly string[]): Promise<ReadonlySet<string>>;
  /** Which of these SKUs (compared without case) a variant of the store already has. */
  skusInUse(skus: readonly string[]): Promise<ReadonlySet<string>>;
  /** How many products the store has and how many its plan allows (null is unlimited). */
  productCapacity(): Promise<{ readonly used: number; readonly limit: number | null }>;
  /** The products an AI job made, oldest first. */
  jobProductIds(jobId: string): Promise<readonly string[]>;
  /** The collections an AI job made, oldest first. */
  jobCollectionIds(jobId: string): Promise<readonly string[]>;
  lookupHandle(handle: string): Promise<HandleLookup>;
  insertProduct(product: NewProduct): Promise<void>;
  /** Applies the patch, raises the version by one, returns the new version. */
  updateProduct(id: string, patch: ProductPatch, at: Date): Promise<number>;
  /**
   * Writes the options and the id of each value. A value the product had and no longer has is deleted, or kept archived
   * when a variant that was sold names it. Variants that name a renamed value read its new name.
   */
  replaceOptions(productId: string, options: readonly ProductOption[], at: Date): Promise<void>;
  insertVariants(productId: string, variants: readonly NewVariant[]): Promise<void>;
  /** Moves kept variants to their place in the new order. */
  positionVariants(positions: readonly { readonly id: string; readonly position: number }[]): Promise<void>;
  updateVariant(variantId: string, patch: VariantPatch): Promise<void>;
  /** A variant that an order names is archived (kept, off sale); any other is deleted with its stock. */
  retireVariants(variantIds: readonly string[], at: Date): Promise<void>;
  /** Whether any order names a variant of the product. */
  productHasOrders(productId: string): Promise<boolean>;

  insertImage(productId: string, image: NewImage): Promise<void>;
  updateImage(imageId: string, patch: ImagePatch): Promise<void>;
  /** Sets the place of each picture named. */
  positionImages(positions: readonly { readonly id: string; readonly position: number }[]): Promise<void>;
  deleteImage(imageId: string): Promise<void>;

  collections(): Promise<readonly CollectionView[]>;
  collection(id: string): Promise<CollectionView | undefined>;
  insertCollection(collection: NewCollection): Promise<void>;
  updateCollection(id: string, patch: CollectionPatch): Promise<void>;
  /** How many of these ids are products of this store. */
  countProducts(ids: readonly string[]): Promise<number>;
  setCollectionProducts(collectionId: string, productIds: readonly string[]): Promise<void>;

  search(q: string, limit: number): Promise<readonly SearchHit[]>;

  locations(): Promise<readonly LocationView[]>;
  variantExists(variantId: string): Promise<boolean>;
  levels(variantId: string): Promise<readonly StockLevel[]>;
  setStock(input: { variantId: string; locationId: string | undefined; available: number; lowThreshold: number | undefined; who: Who; at: Date }): Promise<LevelChange>;
  /** Adds `delta` to the count if the level is still at `expectedVersion`; refuses with catalog.stock_stale when it is not. */
  adjustStock(input: { variantId: string; locationId: string | undefined; delta: number; expectedVersion: number; who: Who; at: Date }): Promise<LevelChange>;
  untrackStock(variantId: string, who: Who, at: Date): Promise<void>;
  reserve(input: { orderId: string; locationId: string | undefined; variantIds: readonly string[]; quantities: readonly number[]; who: Who; at: Date }): Promise<readonly ReservedLine[]>;
  release(input: { orderId: string; who: Who; at: Date }): Promise<readonly ReleasedLine[]>;

  /** Writes an event on this transaction: it commits or rolls back with the change it announces. */
  announce(event: NewEvent): Promise<void>;

  /**
   * Says the writes of this transaction are an AI job's own, so they do not count as a person touching the job's
   * drafts (migration 0042). Never said for anyone else: a write that does not say it is a person's.
   */
  actingAsAi(): Promise<void>;
  /** What a clean-up needs to judge each product a job made. */
  jobProductFacts(jobId: string): Promise<readonly DraftProductFacts[]>;
  /** What a clean-up needs to judge each collection a job made. */
  jobCollectionFacts(jobId: string): Promise<readonly DraftCollectionFacts[]>;
  /** Removes these products with their variants, options, pictures and collection links (the media files stay in the library). */
  deleteProducts(ids: readonly string[]): Promise<void>;
  deleteCollections(ids: readonly string[]): Promise<void>;
}

/** What is known of a product an AI job made, for deciding whether a clean-up may remove it. */
export interface DraftProductFacts {
  readonly id: string;
  readonly status: string;
  /** A person wrote to it, or to its variants, pictures or options (migration 0042). */
  readonly touchedByPerson: boolean;
  /** A cart, an order, a stock level or an old-address redirect names it: removing it would break that. */
  readonly referenced: boolean;
  /** It is in a collection that is not one of this job's own plain drafts: that collection would lose a product. */
  readonly inOtherCollection: boolean;
}

export interface DraftCollectionFacts {
  readonly id: string;
  readonly status: string;
  readonly touchedByPerson: boolean;
}

/** What a use case is given: the older transaction and the m22 one (extras-ports.ts), one database transaction. */
export type CatalogTx = CatalogTransaction & ExtrasTransaction;

export interface CatalogRepository {
  inStore<T>(storeId: string, fn: (tx: CatalogTx) => Promise<T>): Promise<T>;
}
