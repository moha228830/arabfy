// The tool door's use cases (spec §12.5): the same three the workshop's client
// asks for. The HTTP edge (http/tools-routes.ts) authenticates and validates;
// these run the work, never seeing a token.
import type {
  CheckThemeRequest,
  CheckThemeResponse,
  DefineContentTypeRequest,
  DefineContentTypeResponse,
  GenerateImagesRequest,
  GenerateImagesResponse,
  LookAtPagesRequest,
  LookAtPagesResponse,
  ProductImagesRequest,
  ProductImagesResponse,
  ReadStoreResponse,
  ReadUploadRequest,
  ReadUploadResponse,
  ToolName,
  UpsertCollectionsRequest,
  UpsertCollectionsResponse,
  UpsertEntriesRequest,
  UpsertEntriesResponse,
  UpsertPagesRequest,
  UpsertPagesResponse,
  UpsertProductsRequest,
  UpsertProductsResponse,
} from '../../domain/tools.ts';
import { AppError } from '../../../../kernel/errors.ts';
import type { CatalogService } from '../../../catalog/index.ts';
import type { ContentService } from '../../../content/index.ts';
import type { JobScope, JobTokenClaims } from '../../domain/usage.ts';
import type { ImageUsage } from '../usage/index.ts';
import { createCheckTheme } from './check-theme.ts';
import { createDefineContentType, createUpsertEntries, createUpsertPages } from './data-content.ts';
import { createUpsertCollections, createUpsertProducts } from './data-products.ts';
import type { UploadReader } from './uploads.ts';
import { createGenerateImages } from './generate-images.ts';
import { createLookAtPages } from './look-at-pages.ts';
import { createProductImages } from './product-images.ts';
import { createKeyedMutex, type KeyedMutex } from './keyed-mutex.ts';
import type { GateRunner, ImageCounter, ImageProvider, LookLedger, PageLooker, PictureStore, StoreReader, ToolsConfig } from './ports.ts';
import { createReadStore } from './read-store.ts';

export { MAX_IMAGES_PER_CALL, MAX_LOOKS_PER_JOB, IMAGE_SHAPES, TOOL_NAMES, toolPath } from '../../domain/tools.ts';
export type {
  CheckThemeRequest,
  CheckThemeResponse,
  DefineContentTypeRequest,
  ReadUploadRequest,
  UpsertCollectionsRequest,
  UpsertEntriesRequest,
  UpsertPagesRequest,
  UpsertProductsRequest,
  GenerateImageSpec,
  GenerateImagesRequest,
  LookAtPagesRequest,
  LookAtPagesResponse,
  LookShot,
  ProductImageResult,
  ProductImageSpec,
  ProductImagesRequest,
  ProductImagesResponse,
  GenerateImagesResponse,
  GeneratedImage,
  ImageShape,
  ReadStoreResponse,
  ToolErrorResponse,
  ToolFile,
  ToolName,
  ToolProblem,
} from '../../domain/tools.ts';
export { advisoryBrowser, ADVISORY_CHECKS } from './check-theme.ts';
export { describeStore } from './read-store.ts';
export { aiActorFor, aiReaderFor } from './ai-actor.ts';
export { createUploadReader, framed } from './uploads.ts';
export type { UploadReader, UploadReaderDeps, UploadSource } from './uploads.ts';
export { createKeyedMutex } from './keyed-mutex.ts';
export { themeFingerprint } from './theme-fingerprint.ts';
export { LOOK_PROVIDER_PREFIX, LOOK_USAGE_MODEL } from './look-at-pages.ts';
export type { KeyedMutex } from './keyed-mutex.ts';
export { IMAGE_FORMATS, ImageProviderError } from './ports.ts';
export type {
  GateRunner,
  ImageCounter,
  ImageFormat,
  ImageProvider,
  LookLedger,
  LookOutcome,
  LookRequest,
  PageLooker,
  PageShot,
  PictureStore,
  ProviderImage,
  ProviderImageRequest,
  StoreReader,
  StoreSnapshot,
  ToolAudit,
  ToolAuditEntry,
  ToolsConfig,
} from './ports.ts';

/** The scope a job's requester must hold for each tool (spec §12.5). */
export const TOOL_SCOPES: Readonly<Record<ToolName, JobScope>> = {
  check_theme: 'theme',
  generate_images: 'theme',
  read_store: 'theme',
  upsert_products: 'catalog',
  upsert_collections: 'catalog',
  define_content_type: 'content',
  upsert_entries: 'content',
  upsert_pages: 'content',
  read_upload: 'theme',
  // A picture for a product is data written to the catalog (the generation behind it is paid for by the same ledger).
  product_images: 'catalog',
  look_at_pages: 'theme',
};

/** What the data tools need: the same use cases a merchant's screens run, and the merchant's files. */
export interface ToolData {
  readonly catalog: CatalogService;
  readonly content: ContentService;
  readonly uploads: UploadReader;
  /** Where a picture made for a product is kept (the store's media library). */
  readonly pictures: PictureStore;
}

export interface ToolDoorDeps {
  readonly gate: GateRunner;
  readonly store: StoreReader;
  readonly images: Pick<ImageUsage, 'reserve' | 'settle' | 'fail'>;
  readonly provider: ImageProvider;
  readonly counter: ImageCounter;
  readonly config: ToolsConfig;
  readonly mutex?: KeyedMutex;
  /** Absent: the data tools answer `unavailable`, and nothing else is affected. */
  readonly data?: ToolData;
  /** Absent: look_at_pages answers `unavailable` (no browser here), and nothing else is affected. */
  readonly looker?: PageLooker;
  /** Needed with `looker`: how many looks the job has taken. */
  readonly looks?: LookLedger;
}

export interface ToolDoor {
  checkTheme(claims: JobTokenClaims, request: CheckThemeRequest): Promise<CheckThemeResponse>;
  readStore(claims: JobTokenClaims): Promise<ReadStoreResponse>;
  generateImages(claims: JobTokenClaims, request: GenerateImagesRequest): Promise<GenerateImagesResponse>;
  upsertProducts(claims: JobTokenClaims, request: UpsertProductsRequest): Promise<UpsertProductsResponse>;
  upsertCollections(claims: JobTokenClaims, request: UpsertCollectionsRequest): Promise<UpsertCollectionsResponse>;
  defineContentType(claims: JobTokenClaims, request: DefineContentTypeRequest): Promise<DefineContentTypeResponse>;
  upsertEntries(claims: JobTokenClaims, request: UpsertEntriesRequest): Promise<UpsertEntriesResponse>;
  upsertPages(claims: JobTokenClaims, request: UpsertPagesRequest): Promise<UpsertPagesResponse>;
  readUpload(claims: JobTokenClaims, request: ReadUploadRequest): Promise<ReadUploadResponse>;
  productImages(claims: JobTokenClaims, request: ProductImagesRequest): Promise<ProductImagesResponse>;
  lookAtPages(claims: JobTokenClaims, request: LookAtPagesRequest): Promise<LookAtPagesResponse>;
}

function unavailable(): never {
  throw new AppError('unavailable', 'tool.unavailable');
}

export function createToolDoor(deps: ToolDoorDeps): ToolDoor {
  const mutex = deps.mutex ?? createKeyedMutex();
  const checkTheme = createCheckTheme({ gate: deps.gate, mutex });
  const readStore = createReadStore({ reader: deps.store });
  const generateImages = createGenerateImages({ images: deps.images, provider: deps.provider, counter: deps.counter, config: deps.config, mutex });
  const { data, looker, looks } = deps;
  const lookAtPages = looker === undefined || looks === undefined ? unavailable : createLookAtPages({ looker, looks, images: deps.images, config: deps.config, mutex });
  const upsertProducts = data === undefined ? unavailable : createUpsertProducts(data);
  const upsertCollections = data === undefined ? unavailable : createUpsertCollections(data);
  const defineContentType = data === undefined ? unavailable : createDefineContentType(data);
  const upsertEntries = data === undefined ? unavailable : createUpsertEntries(data);
  const upsertPages = data === undefined ? unavailable : createUpsertPages(data);
  return {
    checkTheme,
    readStore,
    generateImages,
    upsertProducts,
    upsertCollections,
    defineContentType,
    upsertEntries,
    upsertPages,
    readUpload: data === undefined ? unavailable : (claims, request) => data.uploads.read(claims, request),
    lookAtPages,
    productImages: data === undefined ? unavailable : createProductImages({ catalog: data.catalog, pictures: data.pictures, generate: generateImages }),
  };
}

export type { JobScope, JobTokenClaims, JobTokenVerifier } from '../../domain/usage.ts';
