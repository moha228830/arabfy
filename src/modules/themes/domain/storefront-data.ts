// What a theme can read (spec §11.3, §11.6), as a port. The renderer never
// touches the database itself: it asks a StorefrontData, which loads only what
// a template asks for. Two implementations: the fixed sample store (in memory,
// used by the gate and tests) and Postgres through arabfy_render's pub_* views.
//
// Rules every implementation keeps (tested by one shared contract test):
//  - Published data only: no draft or archived product, no stock count, no
//    order or shopper data. Availability is a boolean.
//  - Every method call is one "query" against the page budget (40).
//  - Lists are paginated, at most LIMITS.itemsPerPage items per page.
//  - Values are plain data (no functions, no prototypes worth reading).
//  - A missing handle is `undefined`, never an error.
import type { Locale } from './contract.ts';

/** Money as the theme sees it: minor units as a decimal string, plus the currency. */
export interface MoneyView {
  readonly amount: string;
  readonly currency: string;
}

export interface ImageView {
  readonly src: string;
  readonly alt: string;
  readonly width: number;
  readonly height: number;
}

export interface ShopView {
  readonly name: string;
  readonly currency: string;
  readonly locales: readonly Locale[];
  readonly primaryLocale: Locale;
  readonly email: string | undefined;
  readonly phone: string | undefined;
  readonly whatsapp: string | undefined;
  /** What the merchant wrote about the store in the language asked for (the other one when it is empty); '' when nothing. */
  readonly description: string;
  /** The logo saved in the store's profile, as a picture on the media host; undefined when there is none (or no media host is known). */
  readonly logo: ImageView | undefined;
}

export interface VariantView {
  readonly id: string;
  readonly title: string;
  readonly options: readonly string[];
  readonly price: MoneyView;
  readonly compareAtPrice: MoneyView | undefined;
  readonly sku: string | undefined;
  readonly available: boolean;
}

export interface ProductView {
  readonly id: string;
  readonly handle: string;
  readonly title: string;
  readonly description: string;
  readonly images: readonly ImageView[];
  readonly options: readonly string[];
  readonly variants: readonly VariantView[];
  readonly available: boolean;
  readonly priceMin: MoneyView;
  readonly priceMax: MoneyView;
  /** True for something the AI suggested and the merchant has not approved: only a preview address is ever given one (spec 11.4.1). */
  readonly suggested?: boolean;
  readonly fields: Readonly<Record<string, FieldValue>>;
}

export interface CollectionView {
  readonly id: string;
  readonly handle: string;
  readonly title: string;
  readonly description: string;
  readonly image: ImageView | undefined;
  readonly productCount: number;
  /** True for something the AI suggested and the merchant has not approved: only a preview address is ever given one (spec 11.4.1). */
  readonly suggested?: boolean;
  readonly fields: Readonly<Record<string, FieldValue>>;
}

/** A custom-content field value (§9.4). References resolve to published items only, else undefined. */
export type FieldValue =
  | string
  | number
  | boolean
  | MoneyView
  | ImageView
  | { readonly kind: 'product'; readonly handle: string }
  | { readonly kind: 'collection'; readonly handle: string }
  | { readonly kind: 'entry'; readonly type: string; readonly id: string }
  /** A list field (§9.4): its published items, in order. */
  | readonly FieldValue[]
  | undefined;

export interface ContentEntryView {
  readonly id: string;
  readonly type: string;
  readonly fields: Readonly<Record<string, FieldValue>>;
}

export interface PageView {
  readonly handle: string;
  readonly title: string;
  readonly body: string;
  /** Theme template name for this page, `page` unless set. */
  readonly template: string;
  /** True for something the AI suggested and the merchant has not approved: only a preview address is ever given one (spec 11.4.1). */
  readonly suggested?: boolean;
}

export interface Paginated<T> {
  readonly items: readonly T[];
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
}

export interface PageRequest {
  /** 1-based. */
  readonly page: number;
  /** Clamped to 1..LIMITS.itemsPerPage by the implementation. */
  readonly pageSize: number;
}

export interface StorefrontData {
  shop(): Promise<ShopView>;
  product(handle: string): Promise<ProductView | undefined>;
  collection(handle: string): Promise<CollectionView | undefined>;
  collections(page: PageRequest): Promise<Paginated<CollectionView>>;
  collectionProducts(handle: string, page: PageRequest): Promise<Paginated<ProductView>>;
  allProducts(page: PageRequest): Promise<Paginated<ProductView>>;
  contentEntries(type: string, page: PageRequest): Promise<Paginated<ContentEntryView>>;
  page(handle: string): Promise<PageView | undefined>;
  search(query: string, page: PageRequest): Promise<Paginated<ProductView>>;
}

/** Text in both locales; the data source returns the one asked for. */
export interface StorefrontDataScope {
  readonly storeId: string;
  readonly locale: Locale;
}
