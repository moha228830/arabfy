// Who a request is for (spec 4.2, 11.4, 11.7): the host says which store, and
// for a preview address the token says which version. Everything that is not a
// store the engine will show is answered here, before any theme is read.
import { isAppError } from '../../../../kernel/errors.ts';
import { classifyHost, normalizeHostHeader } from '../../../../kernel/http/hosts.ts';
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
    if (store.status !== 'active' && store.status !== 'pending_review') return refused;
    // A store awaiting approval is not shown to the public; its owner sees it through a preview link (SEC-11).
    if (store.status === 'pending_review' && !preview) return refused;

    let previewVersionId: string | undefined;
    if (host.kind === 'preview') {
      previewVersionId = await deps.previews.resolve({ storeId: store.id, token: host.token });
      if (previewVersionId === undefined) return refused;
    }
    return {
      ok: true,
      target: { storeId: store.id, subdomain: host.subdomain, preview, previewVersionId, pendingReview: store.status === 'pending_review' },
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
