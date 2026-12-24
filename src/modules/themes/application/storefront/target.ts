// Who a request is for (spec 4.2, 11.4, 11.7): the host says which store, and
// for a preview address the token says which version. Everything that is not a
// store the engine will show is answered here, before any theme is read.
import { isAppError } from '../../../../kernel/errors.ts';
import { noteRequestStore } from '../../../../kernel/request-scope.ts';
import { classifyHost, normalizeHostHeader } from '../../../../kernel/http/hosts.ts';
import type { LiveEntry } from './live-snapshot.ts';
import { enginePageHtml, enginePageStatus, type EnginePageKind } from './engine-pages.ts';
import type { PageResponse, StorefrontDeps } from './types.ts';

export interface Target {
  readonly storeId: string;
  readonly subdomain: string;
  readonly preview: boolean;
  /** For a preview address: the version its token points at. */
  readonly previewVersionId: string | undefined;
  /** The store waits for approval: served, but not to search engines. */
  readonly pendingReview: boolean;
  /** For a preview address while a build job runs: what the job has pulled so far, shown in place of the version (spec 11.8). */
  readonly live: LiveEntry | undefined;
  /** The address is the live entry's own token and names no version (a first build has none). */
  readonly liveOnly: boolean;
}

export type Resolved = { readonly ok: true; readonly target: Target } | { readonly ok: false; readonly response: PageResponse };

/** A page the engine writes: never cached, never indexed, never a theme's. */
export function engineResponse(kind: EnginePageKind, preview: boolean, retryAfterSeconds?: number): PageResponse {
  return {
    kind: 'page',
    status: enginePageStatus(kind),
    html: enginePageHtml(kind),
    cache: 'none',
    preview,
    noindex: true,
    etag: undefined,
    retryAfterSeconds,
    location: undefined,
    engine: kind,
  };
}

/** How long a visitor is told to wait before asking again when the engine is busy (seconds). */
export const RETRY_AFTER_SECONDS = 5;

export async function resolveTarget(deps: StorefrontDeps, hostHeader: string | undefined, serviceWorkerFetch: boolean): Promise<Resolved> {
  const host = classifyHost(normalizeHostHeader(hostHeader), deps.urls);
  if (host.kind !== 'store' && host.kind !== 'preview') return { ok: false, response: engineResponse('not_found', false) };
  const preview = host.kind === 'preview';
  const refused = { ok: false, response: engineResponse('not_found', preview) } as const;
  // A browser fetching a service worker script from a storefront gets nothing (spec 11.3).
  if (serviceWorkerFetch) return refused;

  try {
    const store = await deps.stores.resolve(host.subdomain);
    if (store === undefined) return refused;
    noteRequestStore(store.id);
    // A store that is suspended or closed, or still waiting for approval, is not shown to the public (SEC-11): the shopper reads
    // «not available», with 503 (it may come back) or 410 (its owner closed it). A deleted one is a plain 404, as if it never was.
    if (store.status === 'suspended' || (store.status === 'pending_review' && !preview)) return { ok: false, response: engineResponse('store_unavailable', preview) };
    if (store.status === 'closed') return { ok: false, response: engineResponse('store_gone', preview) };
    if (store.status !== 'active' && store.status !== 'pending_review') return refused;
    // The owner of a store awaiting approval sees it through a preview link.

    let previewVersionId: string | undefined;
    let live: LiveEntry | undefined;
    let liveOnly = false;
    if (host.kind === 'preview') {
      // A running job's entry is looked up by the store the HOST names, so no other store ever meets it; a store's own address never asks (spec 11.8).
      const entry = await deps.live?.entry(store.id);
      if (entry !== undefined && entry.token === host.token) {
        live = entry;
        liveOnly = true;
      } else {
        previewVersionId = await deps.previews.resolve({ storeId: store.id, token: host.token });
        if (previewVersionId === undefined) return refused;
        if (entry?.forVersions.has(previewVersionId) === true) live = entry;
      }
    }
    return {
      ok: true,
      target: { storeId: store.id, subdomain: host.subdomain, preview, previewVersionId, pendingReview: store.status === 'pending_review', live, liveOnly },
    };
  } catch (error) {
    // The store directory could not be reached for the moment: ask the visitor to come back, never a 500.
    if (isAppError(error) && error.kind === 'unavailable') return { ok: false, response: engineResponse('unavailable', preview, RETRY_AFTER_SECONDS) };
    throw error;
  }
}

/**
 * A permanent redirect to a path on the same host (CAT-7). It is asked about again every time, never kept for
 * good: the product may take its old handle back, and a browser that kept the redirect would send the visitor away from it.
 */
export function redirectResponse(target: Target, location: string): PageResponse {
  return {
    kind: 'page',
    status: 301,
    html: '',
    cache: target.preview ? 'none' : 'revalidate',
    preview: target.preview,
    noindex: target.preview || target.pendingReview,
    etag: undefined,
    retryAfterSeconds: undefined,
    location,
    engine: undefined,
  };
}
