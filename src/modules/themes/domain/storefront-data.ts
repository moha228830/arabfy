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
  /** The store is registered for tax and its prices already include it (spec 18.8); false for a store that is not registered. */
  readonly taxesIncluded: boolean;
}

export interface VariantView {
  readonly id: string;
  readonly title: string;
  readonly options: readonly string[];
  readonly price: MoneyView;
  readonly compareAtPrice: MoneyView | undefined;
  readonly sku: string | undefined;
  readonly available: boolean;
  /** The picture of this variant, one of the product's own; undefined when the merchant set none. */
  readonly image?: ImageView | undefined;
  readonly barcode?: string | undefined;
  /** Grams; undefined when the merchant set none. The cost is never part of a variant a theme reads. */
  readonly weightGrams?: number | undefined;
}

/** An add-on a shopper may choose (spec 18.5): the price difference is shown, and charged by the server, never by the page. */
export interface AddonOptionView {
  readonly id: string;
  readonly name: string;
  /** Minor units as a decimal string; zero for an option that costs nothing extra. */
  readonly price: MoneyView;
}

export interface AddonGroupView {
  readonly id: string;
  readonly name: string;
  readonly min: number;
  readonly max: number;
  readonly required: boolean;
  readonly options: readonly AddonOptionView[];
}

/** A custom field of a product as a theme shows it (spec 18.5, CAT-21): a name, a type and the value as text to print. */
export interface AttributeView {
  readonly key: string;
  readonly name: string;
  readonly type: 'text' | 'number' | 'boolean' | 'choice' | 'date';
  /** The value as it is printed (the choice's label, a number as written, a date as YYYY-MM-DD, yes/no for a boolean). */
  readonly value: string;
  /** The value as the filter takes it: the choice's own value, the number, `true`/`false`, the date. */
  readonly raw: string;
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
  /** The fields below are the catalog of spec 18.5; an implementation that has none leaves them out, and a theme sees the empty value. */
  readonly brand?: string | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly preorder?: boolean | undefined;
  /** YYYY-MM-DD; undefined when no date was given. */
  readonly preorderExpectedOn?: string | undefined;
  readonly soldByWeight?: boolean | undefined;
  /** The unit of a product sold by weight, in the language asked for; '' for a piece. */
  readonly unit?: string | undefined;
  readonly buyStep?: number | undefined;
  readonly buyMin?: number | undefined;
  /** undefined when the product sets no limit of its own. */
  readonly buyMax?: number | undefined;
  readonly addonGroups?: readonly AddonGroupView[] | undefined;
  readonly attributes?: readonly AttributeView[] | undefined;
  /** The approved reviews of the product (spec 18.15): undefined when it has none. */
  readonly rating?: RatingView | undefined;
}

export interface RatingView {
  /** One decimal, as text: «4.5». */
  readonly average: string;
  readonly count: number;
}

export interface ReviewView {
  readonly id: string;
  readonly rating: number;
  readonly title: string;
  readonly body: string;
  /** «First name L.»; empty for a buyer who preferred «verified buyer». */
  readonly author: string;
  /** The merchant's one public reply, or empty. */
  readonly reply: string;
  /** YYYY-MM-DD. */
  readonly date: string;
  readonly photos: readonly string[];
}

/** A collection a visitor can go to from another: its parent or one of its children. */
export interface CollectionLink {
  readonly handle: string;
  readonly title: string;
}

/** A filter a collection offers (spec 18.5): a custom field the merchant marked filterable, with what a shopper may pick. */
export interface FilterView {
  readonly key: string;
  readonly name: string;
  readonly type: AttributeView['type'];
  /** For a choice: the options; for a boolean: yes and no; empty for text, number and date. */
  readonly options: readonly { readonly value: string; readonly label: string }[];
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
  readonly parent?: CollectionLink | undefined;
  readonly children?: readonly CollectionLink[] | undefined;
  readonly filters?: readonly FilterView[] | undefined;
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
  /** `filters`: the values a visitor picked, by field key (`color`), a number's range as `price.min` and `price.max`; one that is not a filter of the collection is ignored. */
  collectionProducts(handle: string, page: PageRequest, filters?: Readonly<Record<string, string>>): Promise<Paginated<ProductView>>;
  allProducts(page: PageRequest): Promise<Paginated<ProductView>>;
  contentEntries(type: string, page: PageRequest): Promise<Paginated<ContentEntryView>>;
  page(handle: string): Promise<PageView | undefined>;
  search(query: string, page: PageRequest): Promise<Paginated<ProductView>>;
  /** Approved reviews of a product, newest first. A data source with none leaves it out. */
  productReviews?(productId: string, page: PageRequest): Promise<Paginated<ReviewView>>;
}

/** Text in both locales; the data source returns the one asked for. */
export interface StorefrontDataScope {
  readonly storeId: string;
  readonly locale: Locale;
}
