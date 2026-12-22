// What the tool door's use cases need from the outside (spec §12.5): the image
// provider, the store's data, how many images a job has made, and where the
// audit trail goes. Every one is a port, so the use cases run in tests with a
// fake provider and a scripted store, and the provider key lives only inside the
// provider adapter.
import type { CatalogService } from '../../../catalog/index.ts';
import type { GateInput, GateResult, ThemeBinaries, ThemeSource } from '../../../themes/index.ts';
import type { JobTokenClaims } from '../../domain/usage.ts';
import type { ProviderErrorKind } from '../../domain/usage.ts';
import type { ImageShape } from '../../domain/tools.ts';

/** The picture formats a generated image may have. AVIF is not one of them. */
export const IMAGE_FORMATS = ['png', 'jpeg', 'webp'] as const;
export type ImageFormat = (typeof IMAGE_FORMATS)[number];

export interface ProviderImageRequest {
  /** English. The adapter adds whatever the model needs to draw no text. */
  readonly prompt: string;
  readonly shape: ImageShape;
  readonly format: ImageFormat;
}

export interface ProviderImage {
  /** What the provider handed back. Never trusted: the use case reads the bytes. */
  readonly bytes: Uint8Array;
  /** What the provider charged, in micro-dollars. */
  readonly costMicroUsd: bigint;
  readonly providerId?: string;
}

/** A typed failure of the image provider. Its message never carries the key or the provider's body. */
export class ImageProviderError extends Error {
  readonly kind: ProviderErrorKind;
  readonly retryable: boolean;
  readonly status: number | undefined;

  constructor(kind: ProviderErrorKind, message: string, options: { readonly retryable?: boolean; readonly status?: number } = {}) {
    super(message);
    this.name = 'ImageProviderError';
    this.kind = kind;
    this.retryable = options.retryable ?? false;
    this.status = options.status;
  }
}

export interface ImageProvider {
  /** The formats this provider can produce. The door refuses any other before it reserves money. */
  readonly formats: readonly ImageFormat[];
  /** Rejects with an ImageProviderError; never with anything that holds a secret. */
  generate(request: ProviderImageRequest, signal: AbortSignal): Promise<ProviderImage>;
}

/** How many images a job has asked for, whatever became of them. */
export interface ImageCounter {
  countForJob(storeId: string, jobId: string): Promise<number>;
}

/** What product_images asks of the catalog: the job's own drafts, and attaching a picture to one. */
export type CatalogTools = Pick<CatalogService, 'jobDraftProducts' | 'attachImage'>;

/** Keeps a generated picture in the store's media library, as the job; answers the library's id for it. Rejects when it cannot. */
export interface PictureStore {
  save(claims: JobTokenClaims, picture: { readonly bytes: Uint8Array; readonly contentType: string }): Promise<string>;
}

/** A store as the model reads it: a few names, never the whole catalogue. */
export interface StoreSnapshot {
  readonly source: 'store' | 'sample';
  readonly name: string;
  readonly currency: string;
  readonly locales: readonly string[];
  readonly totalProducts: number;
  readonly products: readonly { readonly handle: string; readonly title: string; readonly price: string; readonly available: boolean }[];
  readonly totalCollections: number;
  readonly collections: readonly { readonly handle: string; readonly title: string; readonly productCount: number }[];
  readonly contentTypes: readonly string[];
}

export interface StoreReader {
  /** The job's own store, from published views only. */
  read(storeId: string): Promise<StoreSnapshot>;
  /** The fixed sample store the theme gate renders. */
  sample(): Promise<StoreSnapshot>;
}

/** Runs the theme gate over a theme. The composition root binds `runGate` to its renderer. */
export type GateRunner = (input: GateInput) => Promise<GateResult>;

/** One screenshot of one page at one width: which, and a small JPEG. */
export interface PageShot {
  readonly label: string;
  readonly bytes: Uint8Array;
}

export interface LookRequest {
  readonly storeId: string;
  /** The workshop's theme, as the gate reads it. */
  readonly files: ThemeSource;
  readonly binaryContents: ThemeBinaries | undefined;
  readonly signal: AbortSignal;
}

export type LookOutcome =
  | { readonly kind: 'shots'; readonly shots: readonly PageShot[] }
  /** The theme does not draw: the Liquid's own words, for the model to fix. */
  | { readonly kind: 'render_error'; readonly message: string }
  /** The browser could not run: the server's trouble, not the theme's. */
  | { readonly kind: 'unavailable'; readonly reason: string };

/**
 * Draws the theme on the store's real data (the job's drafts included), in the gate's browser, and photographs the home
 * page and one product page at a desktop and a phone width. The composition root builds it from the themes module's
 * renderer and browser; it saves nothing.
 */
export interface PageLooker {
  look(request: LookRequest): Promise<LookOutcome>;
}

/** What the job has looked at so far, from the usage ledger (a failed attempt is not a look). */
export interface LookLedger {
  state(storeId: string, jobId: string): Promise<{
    readonly count: number;
    /** The theme the last look saw: see themeFingerprint. */
    readonly lastFingerprint: string | undefined;
    /** A look of this job found the browser unable to run: looking cannot work for it, so it is not sent back to look. */
    readonly unavailable: boolean;
  }>;
}

export interface ToolsConfig {
  /** Most images one job may ask for in all its calls. */
  readonly maxImagesPerJob: number;
  /** What an image is reserved at in the ledger, and what the provider is expected to charge. */
  readonly imageEstimateMicroUsd: bigint;
  /** A generated image over this size is refused. The theme limit for an image file. */
  readonly maxImageBytes: number;
  /** One provider call may not take longer than this. */
  readonly imageTimeoutMs: number;
  /** One look (a render and four photographs) may not take longer than this. Default 60 s. */
  readonly lookTimeoutMs?: number;
}

/** One line in the audit trail: who, which tool, what came of it. Never a secret, never file contents. */
export interface ToolAuditEntry {
  readonly tool: string;
  readonly outcome: 'ok' | 'refused' | 'failed';
  /** A stable code for a refusal or a failure. */
  readonly code?: string;
  readonly jobId?: string;
  readonly storeId?: string;
  readonly status: number;
  readonly ms: number;
  /** Counts only, e.g. images asked for and made. */
  readonly counts?: Readonly<Record<string, number>>;
}

export type ToolAudit = (entry: ToolAuditEntry) => void;
