// Database rows read back as the module's typed values.
import { AppError } from '../../../kernel/errors.ts';
import type { CurrencyCode } from '../../../kernel/money/currencies.ts';
import { isCurrencyCode } from '../../../kernel/money/currencies.ts';
import { isProductStatus, type CollectionView, type ProductImage, type ProductOption, type ProductStatus, type ProductSummary, type ProductView, type VariantView } from '../domain/model.ts';

export interface ProductRow {
  readonly id: string;
  readonly handle: string;
  readonly status: string;
  readonly title_ar: string;
  readonly title_en: string;
  readonly description_ar: string;
  readonly description_en: string;
  readonly seo_title_ar: string;
  readonly seo_title_en: string;
  readonly seo_description_ar: string;
  readonly seo_description_en: string;
  readonly version: number;
  readonly created_at: Date;
  readonly updated_at: Date;
  readonly created_by_job: string | null;
}

export interface SummaryRow {
  readonly id: string;
  readonly handle: string;
  readonly status: string;
  readonly title_ar: string;
  readonly title_en: string;
  readonly variant_count: number;
  readonly version: number;
  readonly created_at: Date;
  /** `created_at` as the database writes it, to the microsecond: where the next page of the list starts. */
  readonly cursor_at: string;
}

export interface OptionRow {
  readonly name_ar: string;
  readonly name_en: string;
  readonly values_ar: readonly string[];
  readonly values_en: readonly string[];
  readonly value_ids: readonly string[];
}

export interface VariantRow {
  readonly id: string;
  readonly position: number;
  readonly title_ar: string;
  readonly title_en: string;
  readonly option_values_ar: readonly string[];
  readonly option_values_en: readonly string[];
  readonly option_value_ids: readonly string[];
  readonly disabled: boolean;
  readonly price_amount: string;
  readonly compare_at_amount: string | null;
  readonly sku: string | null;
  readonly available: number | null;
}

export interface ImageRow {
  readonly id: string;
  readonly media_id: string | null;
  readonly position: number;
  readonly src: string;
  readonly alt_ar: string;
  readonly alt_en: string;
  readonly width: number;
  readonly height: number;
}

export interface CollectionRow {
  readonly id: string;
  readonly handle: string;
  readonly status: string;
  readonly title_ar: string;
  readonly title_en: string;
  readonly description_ar: string;
  readonly description_en: string;
  readonly product_ids: readonly string[];
  readonly created_by_job: string | null;
}

function corrupt(what: string): AppError {
  return new AppError('internal', 'catalog.unreadable_row', { details: { what } });
}

export function toStatus(value: string): ProductStatus {
  if (!isProductStatus(value)) throw corrupt('status');
  return value;
}

export function toCurrency(value: string): CurrencyCode {
  if (!isCurrencyCode(value)) throw corrupt('currency');
  return value;
}

export function toOption(row: OptionRow): ProductOption {
  return { nameAr: row.name_ar, nameEn: row.name_en, valuesAr: row.values_ar, valuesEn: row.values_en, valueIds: row.value_ids };
}

export function toVariant(row: VariantRow): VariantView {
  return {
    id: row.id,
    position: row.position,
    titleAr: row.title_ar,
    titleEn: row.title_en,
    optionValuesAr: row.option_values_ar,
    optionValuesEn: row.option_values_en,
    optionValueIds: row.option_value_ids,
    disabled: row.disabled,
    priceMinor: row.price_amount,
    compareAtMinor: row.compare_at_amount,
    sku: row.sku,
    stock: row.available,
  };
}

export function toImage(row: ImageRow): ProductImage {
  return { id: row.id, mediaId: row.media_id, position: row.position, src: row.src, altAr: row.alt_ar, altEn: row.alt_en, width: row.width, height: row.height };
}

export function toProduct(row: ProductRow, options: readonly OptionRow[], variants: readonly VariantRow[], images: readonly ImageRow[], currency: CurrencyCode): ProductView {
  return {
    id: row.id,
    handle: row.handle,
    status: toStatus(row.status),
    titleAr: row.title_ar,
    titleEn: row.title_en,
    descriptionAr: row.description_ar,
    descriptionEn: row.description_en,
    seoTitleAr: row.seo_title_ar,
    seoTitleEn: row.seo_title_en,
    seoDescriptionAr: row.seo_description_ar,
    seoDescriptionEn: row.seo_description_en,
    options: options.map(toOption),
    variants: variants.map(toVariant),
    images: images.map(toImage),
    currency,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.created_by_job === null ? {} : { createdByJob: row.created_by_job }),
  };
}

export function toSummary(row: SummaryRow): ProductSummary {
  return {
    id: row.id,
    handle: row.handle,
    status: toStatus(row.status),
    titleAr: row.title_ar,
    titleEn: row.title_en,
    variantCount: row.variant_count,
    version: row.version,
    createdAt: row.created_at,
  };
}

export function toCollection(row: CollectionRow): CollectionView {
  return {
    id: row.id,
    handle: row.handle,
    status: toStatus(row.status),
    titleAr: row.title_ar,
    titleEn: row.title_en,
    descriptionAr: row.description_ar,
    descriptionEn: row.description_en,
    productIds: row.product_ids,
    ...(row.created_by_job === null ? {} : { createdByJob: row.created_by_job }),
  };
}
