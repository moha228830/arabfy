// Serving a store's pages and theme files (spec 11.3, 11.4, 11.6, 11.7). The
// one door to this folder: the HTTP layer and the wiring import from here.
import { serveAsset } from './assets.ts';
import { createHotPath } from './hot-path.ts';
import { servePage } from './serve.ts';
import type { Storefront, StorefrontDeps } from './types.ts';

export function createStorefront(deps: StorefrontDeps): Storefront {
  // The memory in front of the host and the revision exists only where the revision can be read cheaply.
  const hot = deps.revisions === undefined ? undefined : createHotPath({ stores: deps.stores, revisions: deps.revisions, ...(deps.clock === undefined ? {} : { clock: deps.clock }) });
  const served = hot === undefined ? deps : { ...deps, stores: hot.stores };
  return {
    serve: (request) => servePage(served, hot, request),
    asset: (request) => serveAsset(served, request),
  };
}

export { storefrontCsp } from './csp.ts';
export { escapeHtml } from './head.ts';
export type { LiveEntry, LiveSnapshot, LiveSnapshotReader, LiveSnapshotSink, LiveSnapshots } from './live-snapshot.ts';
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
  RevisionSource,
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
