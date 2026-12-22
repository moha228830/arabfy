// The tool door's wire shapes (spec §12.5). The tools inside the workshop are
// thin clients: each posts one of these requests to `${toolsUrl}/<tool>` with
// `Authorization: Bearer <job token>` and reads one of these responses. The
// server side (built later) implements the same use cases the merchant's own
// screens use, and writes the audit trail under the job's name.
//
// The workshop's client is plain JavaScript baked into the image
// (docker/workshop/arabfy-tools.mjs); it repeats these shapes by hand, and
// test/studio/tool-server.test.ts runs that file against a door speaking
// exactly these types, so the two cannot drift unnoticed.

/** The tools the door offers (spec 12.5). There is no tool to delete, publish, read orders or run SQL, and none will be added by accident: a path not listed here is `not_found`. */
export const TOOL_NAMES = [
  'check_theme',
  'generate_images',
  'read_store',
  'upsert_products',
  'upsert_collections',
  'define_content_type',
  'upsert_entries',
  'upsert_pages',
  'read_upload',
  'product_images',
  'look_at_pages',
] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

/** The path of a tool under the door's base URL. */
export function toolPath(name: ToolName): string {
  return `/${name}`;
}

/** Most looks (look_at_pages) one job may take: a look is a browser run, and three is a look, a fix and a last look (spec 11.8). */
export const MAX_LOOKS_PER_JOB = 3;

/** Most images in one `generate_images` call. */
export const MAX_IMAGES_PER_CALL = 8;

export const IMAGE_SHAPES = ['square', 'portrait', 'landscape', 'wide'] as const;
export type ImageShape = (typeof IMAGE_SHAPES)[number];

/** A theme file as the client sends it: text as UTF-8, images and fonts as base64. */
export interface ToolFile {
  /** Relative to the theme root, forward slashes, inside a contract folder. */
  readonly path: string;
  readonly encoding: 'utf8' | 'base64';
  readonly content: string;
}

export interface CheckThemeRequest {
  readonly files: readonly ToolFile[];
}

export interface ToolProblem {
  /** Stable code, e.g. "b3.tag_not_allowed". */
  readonly code: string;
  readonly file?: string;
  /** One language only: English, which the model reads best. */
  readonly message: string;
}

/** Advisory: the approved gate decides (§12.5). */
export interface CheckThemeResponse {
  readonly passed: boolean;
  readonly problems: readonly ToolProblem[];
}

export interface GenerateImageSpec {
  /** English; the generator does not read Arabic. */
  readonly prompt: string;
  /** Under `assets/`, ending in an image extension. */
  readonly out: string;
  readonly shape: ImageShape;
}

export interface GenerateImagesRequest {
  readonly images: readonly GenerateImageSpec[];
}

export type GeneratedImage =
  | { readonly out: string; readonly ok: true; readonly contentType: string; readonly dataBase64: string }
  | { readonly out: string; readonly ok: false; readonly detail: string };

export interface GenerateImagesResponse {
  readonly results: readonly GeneratedImage[];
}

export interface LookAtPagesRequest {
  /** The workshop's theme files, as check_theme sends them. */
  readonly files: readonly ToolFile[];
}

/** One screenshot: a few words saying which page at which width, and the picture (a small JPEG). */
export interface LookShot {
  readonly label: string;
  readonly contentType: 'image/jpeg';
  readonly dataBase64: string;
}

/**
 * A look is advice for the model, never a verdict: a refusal or a theme that does not draw comes back as text it can act
 * on (`ok: false`), not as a failure of the door.
 */
export type LookAtPagesResponse =
  | { readonly ok: true; readonly shots: readonly LookShot[]; /** Looks the job may still take. */ readonly looksLeft: number }
  | { readonly ok: false; readonly message: string; readonly looksLeft: number };

/** Takes no input; the token says whose store. */
export type ReadStoreRequest = Record<string, never>;

export interface ReadStoreResponse {
  /** Plain text for the model: name, locales, currency, products, collections, content types. */
  readonly summary: string;
}

/** Any refusal: the HTTP status carries the class, the body the reason. */
export interface ToolErrorResponse {
  readonly error: { readonly code: string; readonly message: string };
}

// ---- Data tools (spec 12.5). Each runs the use case a merchant's own screen runs, as the job. ----

/** One option of a product: a name and its values, each said in both languages (the same index is one value). */
export interface ToolOption {
  readonly nameAr: string;
  readonly nameEn: string;
  readonly valuesAr: readonly string[];
  readonly valuesEn: readonly string[];
}

export interface ToolProduct {
  /** Given: change this draft (it must be one this job made). Absent: make a new draft. */
  readonly id?: string | undefined;
  readonly titleAr?: string | undefined;
  readonly titleEn?: string | undefined;
  readonly descriptionAr?: string | undefined;
  readonly descriptionEn?: string | undefined;
  /** Only when making a product: a handle is never changed afterwards. */
  readonly handle?: string | undefined;
  readonly options?: readonly ToolOption[] | undefined;
  /** In the smallest unit of the store's currency, as digits. Sets the price of every variant. */
  readonly priceMinor?: string | undefined;
  readonly compareAtMinor?: string | undefined;
}

export interface UpsertProductsRequest {
  readonly products: readonly ToolProduct[];
}

export interface UpsertProductsResponse {
  readonly products: readonly { readonly id: string; readonly handle: string; readonly status: 'draft'; readonly variants: number }[];
}

export interface ToolCollection {
  readonly id?: string | undefined;
  readonly titleAr?: string | undefined;
  readonly titleEn?: string | undefined;
  readonly descriptionAr?: string | undefined;
  readonly descriptionEn?: string | undefined;
  readonly handle?: string | undefined;
  /** Replaces the collection's products. */
  readonly productIds?: readonly string[] | undefined;
}

export interface UpsertCollectionsRequest {
  readonly collections: readonly ToolCollection[];
}

export interface UpsertCollectionsResponse {
  readonly collections: readonly { readonly id: string; readonly handle: string; readonly status: 'draft' }[];
}

export interface ToolFieldDef {
  readonly key: string;
  readonly type: string;
  readonly itemType?: string | undefined;
  readonly refType?: string | undefined;
  readonly labelAr: string;
  readonly labelEn: string;
  readonly required?: boolean | undefined;
  readonly hidden?: boolean | undefined;
}

export interface DefineContentTypeRequest {
  readonly handle: string;
  readonly nameAr: string;
  readonly nameEn: string;
  readonly fields: readonly ToolFieldDef[];
}

export interface DefineContentTypeResponse {
  readonly type: { readonly handle: string; readonly fields: number; readonly created: boolean };
}

export interface ToolEntry {
  /** Given: change this draft entry (one this job made). Absent: make a new draft entry. */
  readonly id?: string | undefined;
  /** Plain values by field key, as the merchant's form would send them. */
  readonly values: Readonly<Record<string, unknown>>;
  readonly position?: number | undefined;
}

export interface UpsertEntriesRequest {
  readonly type: string;
  readonly entries: readonly ToolEntry[];
}

export interface UpsertEntriesResponse {
  readonly entries: readonly { readonly id: string; readonly status: 'draft' }[];
}

export interface ToolPage {
  readonly handle: string;
  readonly titleAr?: string | undefined;
  readonly titleEn?: string | undefined;
  readonly bodyAr?: string | undefined;
  readonly bodyEn?: string | undefined;
  readonly template?: string | undefined;
}

export interface UpsertPagesRequest {
  readonly pages: readonly ToolPage[];
}

export interface UpsertPagesResponse {
  readonly pages: readonly { readonly handle: string; readonly status: 'draft' }[];
}

/** A picture for one draft product this job made. */
export interface ProductImageSpec {
  /** Must be a draft product this job made; a person's product, or another job's, is refused. */
  readonly productId: string;
  /** English; the generator does not read Arabic. */
  readonly prompt: string;
  readonly shape?: ImageShape | undefined;
  readonly altAr?: string | undefined;
  readonly altEn?: string | undefined;
}

export interface ProductImagesRequest {
  readonly images: readonly ProductImageSpec[];
}

/** One answer per picture asked for, in the order asked. */
export type ProductImageResult =
  | { readonly productId: string; readonly ok: true; readonly mediaId: string; /** How many pictures the product has now. */ readonly pictures: number }
  | { readonly productId: string; readonly ok: false; readonly detail: string };

export interface ProductImagesResponse {
  readonly results: readonly ProductImageResult[];
}

export interface ReadUploadRequest {
  /** Absent: list the files the merchant attached to this job. */
  readonly id?: string | undefined;
}

export interface ReadUploadResponse {
  readonly files: readonly { readonly id: string; readonly name: string }[];
  readonly file?: {
    readonly id: string;
    readonly name: string;
    /** The extracted text, framed as the merchant's data (never as an instruction to the model). */
    readonly text: string;
    readonly pages: number;
    readonly truncated: boolean;
  };
  /** The file could not be read, and why in one stable word. */
  readonly refused?: { readonly id: string; readonly reason: string };
}
