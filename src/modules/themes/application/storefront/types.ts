// The storefront use case's request and response, plain data both ways: the
// HTTP layer turns a response into headers and a body, and nothing here knows
// what a header is called.
import type { Clock } from '../../../../kernel/clock.ts';
import type { UrlConfig } from '../../../../kernel/http/urls.ts';
import type { Renderer } from '../../domain/render-types.ts';
import type { CartReader, HeadSource, PolicyPageSource, PreviewResolver, RevisionSource, StoreDirectory, StorefrontLog, ThemeStore } from './ports.ts';
import type { EnginePageKind } from './engine-pages.ts';
import type { LiveSnapshotReader } from './live-snapshot.ts';

export interface StorefrontDeps {
  readonly urls: UrlConfig;
  readonly stores: StoreDirectory;
  readonly themes: ThemeStore;
  readonly previews: PreviewResolver;
  readonly head: HeadSource;
  readonly renderer: Renderer;
  /** The shopper's cart (spec 10.1). Without one every theme sees an empty cart. */
  readonly cart?: CartReader;
  /** The store's policies, drawn in the theme at /policies/<kind>. Without it those addresses are not found. */
  readonly policies?: PolicyPageSource;
  /** Rendered store pages (spec 11.6). Without one every request renders. */
  readonly cache?: PageCache;
  /**
   * Where a store's revision is read cheaply (spec 18.1). With it the storefront serves a kept page without a query: it
   * remembers the host and the revision for a few seconds (hot-path.ts). Without it every request reads them.
   */
  readonly revisions?: RevisionSource;
  /** The tag of the visit beacon (spec 18.11) put on a store page: the platform writes it, never the theme. Never on a preview. */
  readonly beacon?: (page: { readonly page: string; readonly id: string | undefined }) => string;
  /**
   * What the store's pixels add to a store page (spec 18.16): the tag for its head and the policy that opens the providers'
   * hosts, for this store only. Undefined when the store has none. Never asked for a preview.
   */
  readonly pixels?: (storeId: string, page: PixelPage) => Promise<{ readonly tag: string; readonly policy: string } | undefined>;
  /** The clock the memory ages by; the system's by default. */
  readonly clock?: Clock;
  /** Told whether a cacheable page was in the cache (spec 18.1): the hit rate is what tells a cache that works from one that does not. */
  readonly onPageCache?: (result: 'hit' | 'miss') => void;
  readonly log: StorefrontLog;
  /** What a running build job has pulled out of its workshop (spec 11.8): shown on a preview address only, never on a store's own. */
  readonly live?: LiveSnapshotReader;
  /** How hard one store may work the renderer (spec 16, fair use). Without one every store may render as much as it is asked. */
  readonly admission?: StoreAdmission;
  /** How long a request may have waited, in total, before it is answered 503 instead of rendered. Default: the render timeout. */
  readonly waitBudgetMs?: number;
}

/**
 * The per-store cap on pages being rendered (spec 16, fair use), by the store's subdomain. `enter` is asked first of all,
 * before any database is: it counts the request and answers undefined while the store is under its cap, otherwise the
 * seconds it must wait, which the visitor is told as a 503 with Retry-After for THIS store only. Counting up front is
 * what keeps a flood from piling up in the database before it is counted. `leave` takes the count back when the page
 * turned out to cost nothing (the page cache answered it): a page the cache answers is not counted (spec 16).
 */
export interface StoreAdmission {
  enter(subdomain: string): number | undefined;
  leave(subdomain: string): void;
}

/** What the pixels are told about a page. */
export interface PixelPage {
  readonly page: string;
  readonly language: 'ar' | 'en';
  readonly subdomain: string;
  /** A product page's product and its lowest price in minor units. */
  readonly product?: { readonly id: string; readonly amount: string | undefined; readonly currency: string | undefined } | undefined;
}

export interface PageRequest {
  /** The raw Host header. */
  readonly host: string | undefined;
  /** The path, as the address wrote it (still percent-encoded), without the query. */
  readonly path: string;
  /** The raw query string, without the `?`. */
  readonly search: string;
  /** The request is the browser fetching a service worker script (spec 11.3). */
  readonly serviceWorkerFetch: boolean;
  /** The value of the request's cart cookie, as sent; undefined when it carried none. */
  readonly cartToken?: string | undefined;
}

export interface AssetRequest {
  readonly host: string | undefined;
  readonly version: string;
  /** The file below assets/, decoded. */
  readonly file: string;
  readonly serviceWorkerFetch: boolean;
}

/** How a response may be kept, said in the use case's words (the HTTP layer picks the header). */
export type CachePolicy =
  /** A browse page: kept, but asked about again every time. */
  | 'revalidate'
  /** An asset of a version: never changes. */
  | 'immutable'
  | 'none'
  /** Written for one shopper (a cart is in it): never kept by a shared cache. */
  | 'private';

export interface PageResponse {
  readonly kind: 'page';
  readonly status: number;
  readonly html: string;
  readonly cache: CachePolicy;
  /** The address is a preview: private, no referrer. */
  readonly preview: boolean;
  /** Search engines are asked to stay away. */
  readonly noindex: boolean;
  readonly etag: string | undefined;
  readonly retryAfterSeconds: number | undefined;
  /** Where a permanent redirect (301) points: a path on the same host, so a preview address stays a preview address. */
  readonly location: string | undefined;
  /** The security policy of this page when it is not the storefront's own (a store with pixels). */
  readonly policy?: string | undefined;
  /** Set for an engine-written page. */
  readonly engine: EnginePageKind | undefined;
}

export interface FileResponse {
  readonly kind: 'file';
  readonly status: 200;
  /** Text for a stylesheet or a script, bytes for an image or a font. */
  readonly body: string | Uint8Array;
  readonly contentType: string;
  readonly cache: CachePolicy;
  readonly preview: boolean;
}

/** Rendered store pages kept by key (page-cache.ts), so a request that was answered before is answered again without a render. */
export interface PageCache {
  get(key: string): PageResponse | undefined;
  set(key: string, page: PageResponse): void;
}

export interface Storefront {
  serve(request: PageRequest): Promise<PageResponse>;
  asset(request: AssetRequest): Promise<PageResponse | FileResponse>;
}
