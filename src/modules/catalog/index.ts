// The catalog module's public surface (spec 5.2): its use cases and the shapes
// they take and return. Postgres lives in infra/ and is built in the
// composition root. Orders (m5) take and give back stock through these.
export { createCatalogService } from './application/service.ts';
export type { CatalogService } from './application/service.ts';
export type { CatalogDeps } from './application/context.ts';
export type { CatalogRepository, CatalogTransaction, MediaImages, MediaLookup } from './application/ports.ts';
export type { CollectionInput } from './application/collections.ts';
export type { DraftProblem, DraftReport, JobDraftProduct } from './application/drafts.ts';
export type { DropReport } from './application/drop-drafts.ts';
export type { AttachImageInput, UpdateImageInput } from './application/images.ts';
export { MAX_IMAGES } from './application/images.ts';
export type { CreateProductInput, ListProductsInput, UpdateProductInput } from './application/products.ts';
export type { DeleteOutcome } from './application/product-copy.ts';
export type { AdjustStockInput, ReserveInput, SetStockInput, Taken } from './application/stock.ts';
export type { GenerateInput, VariantInput } from './application/variants.ts';
export { MAX_OPTIONS, MAX_VARIANTS } from './domain/variants.ts';
export type {
  CollectionView,
  HandleResolution,
  LocationView,
  OptionDef,
  ProductImage,
  ProductOption,
  ProductPage,
  ProductStatus,
  ProductSummary,
  ProductView,
  SearchHit,
  StockLevel,
  StockLine,
  StockView,
  VariantView,
} from './domain/model.ts';

// Bulk work on the product list and the CSV import (spec 9.1).
export type { BulkAction, BulkResult, SkipReason } from './application/bulk.ts';
export { BULK_MAX_IDS } from './application/bulk.ts';
export type { ImportInput, ImportReport } from './application/import.ts';
export { IMPORT_MAX_BYTES, IMPORT_MAX_ROWS } from './domain/csv-import.ts';
export type { ImportIssue } from './domain/csv-import.ts';
