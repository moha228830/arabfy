// The tool door's use cases (spec §12.5): the same three the workshop's client
// asks for. The HTTP edge (http/tools-routes.ts) authenticates and validates;
// these run the work, never seeing a token.
import type { CheckThemeRequest, CheckThemeResponse, GenerateImagesRequest, GenerateImagesResponse, ReadStoreResponse, ToolName } from '../../domain/tools.ts';
import type { JobScope, JobTokenClaims } from '../../domain/usage.ts';
import type { ImageUsage } from '../usage/index.ts';
import { createCheckTheme } from './check-theme.ts';
import { createGenerateImages } from './generate-images.ts';
import { createKeyedMutex, type KeyedMutex } from './keyed-mutex.ts';
import type { GateRunner, ImageCounter, ImageProvider, StoreReader, ToolsConfig } from './ports.ts';
import { createReadStore } from './read-store.ts';

export { MAX_IMAGES_PER_CALL, IMAGE_SHAPES, TOOL_NAMES, toolPath } from '../../domain/tools.ts';
export type {
  CheckThemeRequest,
  CheckThemeResponse,
  GenerateImageSpec,
  GenerateImagesRequest,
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
export { createKeyedMutex } from './keyed-mutex.ts';
export type { KeyedMutex } from './keyed-mutex.ts';
export { IMAGE_FORMATS, ImageProviderError } from './ports.ts';
export type {
  GateRunner,
  ImageCounter,
  ImageFormat,
  ImageProvider,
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
};

export interface ToolDoorDeps {
  readonly gate: GateRunner;
  readonly store: StoreReader;
  readonly images: Pick<ImageUsage, 'reserve' | 'settle' | 'fail'>;
  readonly provider: ImageProvider;
  readonly counter: ImageCounter;
  readonly config: ToolsConfig;
  readonly mutex?: KeyedMutex;
}

export interface ToolDoor {
  checkTheme(claims: JobTokenClaims, request: CheckThemeRequest): Promise<CheckThemeResponse>;
  readStore(claims: JobTokenClaims): Promise<ReadStoreResponse>;
  generateImages(claims: JobTokenClaims, request: GenerateImagesRequest): Promise<GenerateImagesResponse>;
}

export function createToolDoor(deps: ToolDoorDeps): ToolDoor {
  const mutex = deps.mutex ?? createKeyedMutex();
  const checkTheme = createCheckTheme({ gate: deps.gate, mutex });
  const readStore = createReadStore({ reader: deps.store });
  const generateImages = createGenerateImages({ images: deps.images, provider: deps.provider, counter: deps.counter, config: deps.config, mutex });
  return { checkTheme, readStore, generateImages };
}

export type { JobScope, JobTokenClaims, JobTokenVerifier } from '../../domain/usage.ts';
