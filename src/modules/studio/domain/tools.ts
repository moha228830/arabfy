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

/** The tools m2 offers. Data tools (`upsert_products` and the rest) arrive with later milestones. */
export const TOOL_NAMES = ['check_theme', 'generate_images', 'read_store'] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

/** The path of a tool under the door's base URL. */
export function toolPath(name: ToolName): string {
  return `/${name}`;
}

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
