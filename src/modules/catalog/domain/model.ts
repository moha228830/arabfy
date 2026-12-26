// What the catalog says about itself: the shapes the use cases take and return.
// Money is an integer in the smallest unit of the store's currency, written as a
// string of digits (a 64-bit value does not fit a JSON number; spec 6).
import type { CurrencyCode } from '../../../kernel/money/currencies.ts';

export const PRODUCT_STATUSES = ['draft', 'active', 'archived'] as const;
export type ProductStatus = (typeof PRODUCT_STATUSES)[number];

export function isProductStatus(value: string): value is ProductStatus {
  return PRODUCT_STATUSES.some((s) => s === value);
}

/** One option of a product: a name and its values, each said in both languages (the same index is one value). */
export interface OptionDef {
  readonly nameAr: string;
  readonly nameEn: string;
  readonly valuesAr: readonly string[];
  readonly valuesEn: readonly string[];
  /**
   * The id of each value, in the order of the values. A value sent with no id (or null) is a new one; one sent with the id
   * it was read with is the same value, renamed or not (spec 18.2).
   */
  readonly valueIds?: readonly (string | null)[] | undefined;
}

/** An option as stored: every value has its id. */
export interface ProductOption extends Omit<OptionDef, 'valueIds'> {
  readonly valueIds: readonly string[];
}

export interface VariantView {
  readonly id: string;
  readonly position: number;
  readonly titleAr: string;
  readonly titleEn: string;
  readonly optionValuesAr: readonly string[];
  readonly optionValuesEn: readonly string[];
  /** The ids of the values this variant is the combination of: what names it, whatever the values are called. */
  readonly optionValueIds: readonly string[];
  /** Switched off by the merchant: not shown in the store and not sold, with its price and stock kept. */
  readonly disabled: boolean;
  readonly priceMinor: string;
  readonly compareAtMinor: string | null;
  readonly sku: string | null;
  /** The sum over locations, or null when the variant is not tracked (unlimited). */
  readonly stock: number | null;
  /** What the variant costs the merchant, in minor units: the merchant's own figure, never read by a storefront (spec 18.5). */
  readonly costMinor: string | null;
  readonly barcode: string;
  readonly weightGrams: number | null;
  /** The product picture this variant shows, when it has one of its own. */
  readonly imageId: string | null;
}

/** One picture of a product: which stored file it is, the address the storefront prints, its size and what it shows. */
export interface ProductImage {
  readonly id: string;
  /** The file in the store's media library; null for a picture written before the library existed. */
  readonly mediaId: string | null;
  readonly position: number;
  readonly src: string;
  readonly altAr: string;
  readonly altEn: string;
  readonly width: number;
  readonly height: number;
}

export interface ProductView {
  readonly id: string;
  readonly handle: string;
  readonly status: ProductStatus;
  readonly titleAr: string;
  readonly titleEn: string;
  readonly descriptionAr: string;
  readonly descriptionEn: string;
  readonly seoTitleAr: string;
  readonly seoTitleEn: string;
  readonly seoDescriptionAr: string;
  readonly seoDescriptionEn: string;
  readonly options: readonly ProductOption[];
  readonly variants: readonly VariantView[];
  /** In the order the storefront shows them. */
  readonly images: readonly ProductImage[];
  readonly currency: CurrencyCode;
  /** Raised by one with every change; what product.changed carries as the entity version. */
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  /** The AI job that made this product, when one did (spec 12.5). */
  readonly createdByJob?: string | undefined;
  readonly brand: string;
  readonly tags: readonly string[];
  /** On sale from this time (inclusive) until `unpublishAt` (exclusive); null is no limit on that side. */
  readonly publishAt: Date | null;
  readonly unpublishAt: Date | null;
  readonly preorder: boolean;
  /** The day a pre-order is expected to be ready, as YYYY-MM-DD. */
  readonly preorderExpectedOn: string | null;
  /** Sold by a unit counted in whole numbers (grams, say): the quantity of a line is a count of that unit. */
  readonly soldByWeight: boolean;
  readonly unitAr: string;
  readonly unitEn: string;
  readonly quantityStep: number;
  readonly minQuantity: number;
  readonly maxQuantity: number | null;
}

export interface ProductSummary {
  readonly id: string;
  readonly handle: string;
  readonly status: ProductStatus;
  readonly titleAr: string;
  readonly titleEn: string;
  readonly variantCount: number;
  readonly version: number;
  readonly createdAt: Date;
}

/**
 * A page of the product list: the count of every product the filter matches, whatever the page holds, and the cursor
 * of the page after it (null at the end). The cursor is opaque: it is passed back as `after`.
 */
export interface ProductPage {
  readonly items: readonly ProductSummary[];
  readonly total: number;
  readonly limit: number;
  readonly next: string | null;
}

export type HandleResolution =
  | { readonly kind: 'product'; readonly product: ProductView }
  | { readonly kind: 'redirect'; readonly handle: string; readonly status: 301 }
  | { readonly kind: 'none' };

export interface CollectionView {
  readonly id: string;
  readonly handle: string;
  readonly status: ProductStatus;
  readonly titleAr: string;
  readonly titleEn: string;
  readonly descriptionAr: string;
  readonly descriptionEn: string;
  readonly productIds: readonly string[];
  readonly createdByJob?: string | undefined;
  readonly parentId: string | null;
  readonly kind: CollectionKind;
  /** Of a smart collection: what puts a product in it (spec 18.5); null for a manual one. */
  readonly conditions: SmartConditions | null;
}

export const COLLECTION_KINDS = ['manual', 'smart'] as const;
export type CollectionKind = (typeof COLLECTION_KINDS)[number];

/** One rule of a smart collection. */
export type SmartRule =
  | { readonly field: 'tag'; readonly value: string }
  | { readonly field: 'brand'; readonly value: string }
  | { readonly field: 'price'; readonly op: 'gte' | 'lte'; readonly value: string }
  | { readonly field: 'in_stock'; readonly value: boolean }
  | { readonly field: 'custom'; readonly def: string; readonly op: 'eq' | 'gte' | 'lte'; readonly value: string | number | boolean };

export interface SmartConditions {
  readonly match: 'all' | 'any';
  readonly rules: readonly SmartRule[];
}

export interface LocationView {
  readonly id: string;
  readonly name: string;
  readonly isDefault: boolean;
}

export interface StockLevel {
  readonly locationId: string;
  /** Raised by every change of this count: what a panel sends back so a change made since is not overwritten. */
  readonly version: number;
  readonly available: number;
  readonly lowThreshold: number;
}

export interface StockView {
  readonly variantId: string;
  /** Null: not tracked. */
  readonly total: number | null;
  readonly levels: readonly StockLevel[];
}

export interface SearchHit {
  readonly id: string;
  readonly handle: string;
  readonly status: ProductStatus;
  readonly titleAr: string;
  readonly titleEn: string;
}

export interface StockLine {
  readonly variantId: string;
  readonly quantity: number;
}
