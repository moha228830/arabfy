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
}

export interface VariantView {
  readonly id: string;
  readonly position: number;
  readonly titleAr: string;
  readonly titleEn: string;
  readonly optionValuesAr: readonly string[];
  readonly optionValuesEn: readonly string[];
  readonly priceMinor: string;
  readonly compareAtMinor: string | null;
  readonly sku: string | null;
  /** The sum over locations, or null when the variant is not tracked (unlimited). */
  readonly stock: number | null;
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
  readonly options: readonly OptionDef[];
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

/** A page of the product list: the count of every product the filter matches, whatever the page holds. */
export interface ProductPage {
  readonly items: readonly ProductSummary[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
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
}

export interface LocationView {
  readonly id: string;
  readonly name: string;
  readonly isDefault: boolean;
}

export interface StockLevel {
  readonly locationId: string;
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
