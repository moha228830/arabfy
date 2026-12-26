// The catalog module's use cases, wired to one repository and one clock. The
// edge, the worker and the other modules (orders, in m5) call these and nothing
// deeper.
import type { Actor } from '../../../kernel/actor.ts';
import type {
  CollectionView,
  HandleResolution,
  LocationView,
  OptionDef,
  ProductPage,
  ProductView,
  SearchHit,
  StockView,
} from '../domain/model.ts';
import { bulkUpdate, type BulkAction, type BulkResult } from './bulk.ts';
import { dropJobDrafts, type DropReport } from './drop-drafts.ts';
import { jobDraftProducts, reviewJobDrafts, type DraftReport, type JobDraftProduct } from './drafts.ts';
import { importProducts, type ImportInput, type ImportReport } from './import.ts';
import { createCollection, listCollections, setCollectionProducts, updateCollection, type CollectionInput } from './collections.ts';
import { contextOf, type CatalogDeps } from './context.ts';
import {
  archiveProduct,
  changeHandle,
  createProduct,
  findByHandle,
  getProduct,
  listProducts,
  publishProduct,
  updateProduct,
  type CreateProductInput,
  type ListProductsInput,
  type UpdateProductInput,
} from './products.ts';
import { deleteProduct, duplicateProduct, type DeleteOutcome } from './product-copy.ts';
import { attachImage, detachImage, reorderImages, updateImage, type AttachImageInput, type UpdateImageInput } from './images.ts';
import { searchProducts } from './search.ts';
import { getAddons, setAddons } from './addons.ts';
import { createFieldDef, deleteFieldDef, getFieldValues, listFieldDefs, setFieldValues, updateFieldDef, type FieldDefUpdate, type FieldValueInput } from './fields.ts';
import { listStockMovements, type MovementPage } from './stock-history.ts';
import type { AddonGroup, AddonGroupInput } from '../domain/addons.ts';
import type { FieldDef, FieldDefInput, FieldValue } from '../domain/fields.ts';
import {
  adjustStock,
  getStock,
  listLocations,
  releaseStock,
  reserveStock,
  setStock,
  untrackStock,
  type AdjustStockInput,
  type ReserveInput,
  type SetStockInput,
  type Taken,
} from './stock.ts';
import { generateVariants, setOptions, updateVariant, type GenerateInput, type VariantInput } from './variants.ts';

/** Every use case takes the actor first (spec 15.1). A missing actor is "unauthenticated". */
export interface CatalogService {
  createProduct(actor: Actor | undefined, input: CreateProductInput): Promise<ProductView>;
  updateProduct(actor: Actor | undefined, productId: string, input: UpdateProductInput): Promise<ProductView>;
  publishProduct(actor: Actor | undefined, productId: string): Promise<ProductView>;
  archiveProduct(actor: Actor | undefined, productId: string): Promise<ProductView>;
  /** Deletes a product no order names; archives one an order names (its lines point at its variants). */
  deleteProduct(actor: Actor | undefined, productId: string): Promise<DeleteOutcome>;
  /** An unpublished draft with the product's texts, options and prices, a new handle and title, and no stock. */
  duplicateProduct(actor: Actor | undefined, productId: string): Promise<ProductView>;
  changeHandle(actor: Actor | undefined, productId: string, handle: string): Promise<ProductView>;
  getProduct(actor: Actor | undefined, productId: string): Promise<ProductView>;
  listProducts(actor: Actor | undefined, input: ListProductsInput): Promise<ProductPage>;
  findByHandle(actor: Actor | undefined, handle: string): Promise<HandleResolution>;
  setOptions(actor: Actor | undefined, productId: string, options: readonly OptionDef[]): Promise<ProductView>;
  generateVariants(actor: Actor | undefined, productId: string, input: GenerateInput): Promise<ProductView>;
  updateVariant(actor: Actor | undefined, productId: string, variantId: string, input: VariantInput): Promise<ProductView>;
  attachImage(actor: Actor | undefined, productId: string, input: AttachImageInput): Promise<ProductView>;
  updateImage(actor: Actor | undefined, productId: string, imageId: string, input: UpdateImageInput): Promise<ProductView>;
  reorderImages(actor: Actor | undefined, productId: string, imageIds: readonly string[]): Promise<ProductView>;
  detachImage(actor: Actor | undefined, productId: string, imageId: string): Promise<ProductView>;
  createCollection(actor: Actor | undefined, input: CollectionInput): Promise<CollectionView>;
  updateCollection(actor: Actor | undefined, collectionId: string, input: CollectionInput): Promise<CollectionView>;
  setCollectionProducts(actor: Actor | undefined, collectionId: string, productIds: readonly string[]): Promise<CollectionView>;
  listCollections(actor: Actor | undefined): Promise<readonly CollectionView[]>;
  search(actor: Actor | undefined, input: { readonly q: string; readonly limit?: number | undefined }): Promise<readonly SearchHit[]>;
  listLocations(actor: Actor | undefined): Promise<readonly LocationView[]>;
  getStock(actor: Actor | undefined, variantId: string): Promise<StockView>;
  setStock(actor: Actor | undefined, input: SetStockInput): Promise<StockView>;
  adjustStock(actor: Actor | undefined, input: AdjustStockInput): Promise<StockView>;
  untrackStock(actor: Actor | undefined, variantId: string): Promise<StockView>;
  reserveStock(actor: Actor | undefined, input: ReserveInput): Promise<readonly Taken[]>;
  releaseStock(actor: Actor | undefined, input: { readonly orderId: string }): Promise<readonly Taken[]>;
  /** Status or price by percent for many products in one transaction; the products it skipped are named with the reason. */
  bulkUpdate(actor: Actor | undefined, input: { readonly ids: readonly string[]; readonly action: BulkAction }): Promise<BulkResult>;
  /** A dry run of a CSV import, or the import itself in one transaction (nothing is written when any row is wrong). */
  importProducts(actor: Actor | undefined, input: ImportInput): Promise<ImportReport>;
  /** What an AI job made, judged as publishing would judge it (the studio's data check). */
  reviewJobDrafts(actor: Actor | undefined, jobId: string): Promise<DraftReport>;
  /** The draft products a job made, with their picture counts: what the job may decorate. */
  jobDraftProducts(actor: Actor | undefined, jobId: string): Promise<readonly JobDraftProduct[]>;
  /** Removes the products and collections a job made that no person has touched (a failed job's clean-up). Only the job itself may ask. */
  dropJobDrafts(actor: Actor | undefined, jobId: string): Promise<DropReport>;
  /** The add-on groups of a product (spec 18.5). */
  getAddons(actor: Actor | undefined, productId: string): Promise<readonly AddonGroup[]>;
  /** Replaces the add-on groups of a product; the ids sent back are kept. */
  setAddons(actor: Actor | undefined, productId: string, groups: readonly AddonGroupInput[]): Promise<readonly AddonGroup[]>;
  listFieldDefs(actor: Actor | undefined, collectionId: string | undefined): Promise<readonly FieldDef[]>;
  createFieldDef(actor: Actor | undefined, collectionId: string, input: FieldDefInput): Promise<FieldDef>;
  updateFieldDef(actor: Actor | undefined, defId: string, input: FieldDefUpdate): Promise<FieldDef>;
  deleteFieldDef(actor: Actor | undefined, defId: string): Promise<void>;
  getFieldValues(actor: Actor | undefined, productId: string): Promise<readonly FieldValue[]>;
  setFieldValues(actor: Actor | undefined, productId: string, values: readonly FieldValueInput[]): Promise<readonly FieldValue[]>;
  /** Every movement of a variant's stock, newest first, with its reason (spec 18.5). */
  listStockMovements(actor: Actor | undefined, variantId: string, input: { readonly limit?: number | undefined; readonly after?: string | undefined }): Promise<MovementPage>;
}

export function createCatalogService(deps: CatalogDeps): CatalogService {
  const ctx = contextOf(deps);
  return {
    createProduct: (actor, input) => createProduct(ctx, actor, input),
    updateProduct: (actor, productId, input) => updateProduct(ctx, actor, productId, input),
    publishProduct: (actor, productId) => publishProduct(ctx, actor, productId),
    archiveProduct: (actor, productId) => archiveProduct(ctx, actor, productId),
    deleteProduct: (actor, productId) => deleteProduct(ctx, actor, productId),
    duplicateProduct: (actor, productId) => duplicateProduct(ctx, actor, productId),
    changeHandle: (actor, productId, handle) => changeHandle(ctx, actor, productId, handle),
    getProduct: (actor, productId) => getProduct(ctx, actor, productId),
    listProducts: (actor, input) => listProducts(ctx, actor, input),
    findByHandle: (actor, handle) => findByHandle(ctx, actor, handle),
    setOptions: (actor, productId, options) => setOptions(ctx, actor, productId, options),
    generateVariants: (actor, productId, input) => generateVariants(ctx, actor, productId, input),
    updateVariant: (actor, productId, variantId, input) => updateVariant(ctx, actor, productId, variantId, input),
    attachImage: (actor, productId, input) => attachImage(ctx, actor, productId, input),
    updateImage: (actor, productId, imageId, input) => updateImage(ctx, actor, productId, imageId, input),
    reorderImages: (actor, productId, imageIds) => reorderImages(ctx, actor, productId, imageIds),
    detachImage: (actor, productId, imageId) => detachImage(ctx, actor, productId, imageId),
    createCollection: (actor, input) => createCollection(ctx, actor, input),
    updateCollection: (actor, collectionId, input) => updateCollection(ctx, actor, collectionId, input),
    setCollectionProducts: (actor, collectionId, productIds) => setCollectionProducts(ctx, actor, collectionId, productIds),
    listCollections: (actor) => listCollections(ctx, actor),
    search: (actor, input) => searchProducts(ctx, actor, input),
    listLocations: (actor) => listLocations(ctx, actor),
    getStock: (actor, variantId) => getStock(ctx, actor, variantId),
    setStock: (actor, input) => setStock(ctx, actor, input),
    adjustStock: (actor, input) => adjustStock(ctx, actor, input),
    untrackStock: (actor, variantId) => untrackStock(ctx, actor, variantId),
    reserveStock: (actor, input) => reserveStock(ctx, actor, input),
    releaseStock: (actor, input) => releaseStock(ctx, actor, input),
    bulkUpdate: (actor, input) => bulkUpdate(ctx, actor, input),
    importProducts: (actor, input) => importProducts(ctx, actor, input),
    reviewJobDrafts: (actor, jobId) => reviewJobDrafts(ctx, actor, jobId),
    jobDraftProducts: (actor, jobId) => jobDraftProducts(ctx, actor, jobId),
    dropJobDrafts: (actor, jobId) => dropJobDrafts(ctx, actor, jobId),
    getAddons: (actor, productId) => getAddons(ctx, actor, productId),
    setAddons: (actor, productId, groups) => setAddons(ctx, actor, productId, groups),
    listFieldDefs: (actor, collectionId) => listFieldDefs(ctx, actor, collectionId),
    createFieldDef: (actor, collectionId, input) => createFieldDef(ctx, actor, collectionId, input),
    updateFieldDef: (actor, defId, input) => updateFieldDef(ctx, actor, defId, input),
    deleteFieldDef: (actor, defId) => deleteFieldDef(ctx, actor, defId),
    getFieldValues: (actor, productId) => getFieldValues(ctx, actor, productId),
    setFieldValues: (actor, productId, values) => setFieldValues(ctx, actor, productId, values),
    listStockMovements: (actor, variantId, input) => listStockMovements(ctx, actor, variantId, input),
  };
}
