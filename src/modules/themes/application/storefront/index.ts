// Serving a store's pages and theme files (spec 11.3, 11.4, 11.6, 11.7). The
// one door to this folder: the HTTP layer and the wiring import from here.
import { serveAsset } from './assets.ts';
import { servePage } from './serve.ts';
import type { Storefront, StorefrontDeps } from './types.ts';

export function createStorefront(deps: StorefrontDeps): Storefront {
  return {
    serve: (request) => servePage(deps, request),
    asset: (request) => serveAsset(deps, request),
  };
}

export { storefrontCsp } from './csp.ts';
export { escapeHtml } from './head.ts';
export { createLiveSnapshots } from './live-snapshot.ts';
export type { LiveEntry, LiveSnapshot, LiveSnapshotOptions, LiveSnapshotReader, LiveSnapshotSink, LiveSnapshots } from './live-snapshot.ts';
export { createPageCache, pageCacheKey } from './page-cache.ts';
export type { PageCacheOptions, PageKeyParts } from './page-cache.ts';
export type {
  CartReader,
  HeadFacts,
  HeadOptions,
  HeadSource,
  LocalizedText,
  PolicyPageSource,
  PreviewResolver,
  SampleMedia,
  StoreDirectory,
  StorefrontLog,
  SubjectFacts,
  ThemeStore,
} from './ports.ts';
export type { HandleSubject } from './routes.ts';
export type {
  AssetRequest,
  CachePolicy,
  FileResponse,
  PageCache,
  PageRequest,
  PageResponse,
  StoreAdmission,
  Storefront,
  StorefrontDeps,
} from './types.ts';
