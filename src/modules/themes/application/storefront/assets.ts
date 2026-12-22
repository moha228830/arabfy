// Serving a file of a theme version (spec 11.1, 11.3): /assets/<version>/<file>.
// A version never changes, so its files are kept for ever. Which versions a
// host may ask for: a store address, the published one and the ones it
// replaced (a page already in a browser still needs its files); a preview
// address, the version of its token and no other. A draft is nobody's else.
import { isAppError } from '../../../../kernel/errors.ts';
import { binaryContentType } from '../../domain/theme-binaries.ts';
import { BRIDGE_FILE, previewBridgeScript } from './preview-bridge.ts';
import { engineResponse, resolveTarget, RETRY_AFTER_SECONDS } from './target.ts';
import type { AssetRequest, FileResponse, PageResponse, StorefrontDeps } from './types.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
const FILE_MAX = 255;

// Text files come from theme_files; images and fonts (binaryContentType) from theme_binaries.
const CONTENT_TYPES: ReadonlyMap<string, string> = new Map([
  ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
]);

/** A path below assets/ that cannot leave it: plain segments, no dot segments, no separators but `/`. */
export function safeAssetPath(file: string): string | undefined {
  if (file === '' || file.length > FILE_MAX) return undefined;
  const segments = file.split('/');
  return segments.every((segment) => SEGMENT.test(segment) && segment !== '..') ? file : undefined;
}

function contentTypeOf(file: string): string | undefined {
  const dot = file.lastIndexOf('.');
  return dot === -1 ? undefined : CONTENT_TYPES.get(file.slice(dot).toLowerCase());
}

export async function serveAsset(deps: StorefrontDeps, request: AssetRequest): Promise<PageResponse | FileResponse> {
  const resolved = await resolveTarget(deps, request.host, request.serviceWorkerFetch);
  if (!resolved.ok) return resolved.response;
  const { target } = resolved;
  const missing = engineResponse('not_found', target.preview);

  const file = safeAssetPath(request.file);
  const binaryType = file === undefined ? undefined : binaryContentType(file);
  const contentType = file === undefined ? undefined : (contentTypeOf(file) ?? binaryType);
  if (file === undefined || contentType === undefined || !UUID.test(request.version)) return missing;

  // A running job's snapshot (spec 11.8): its own address, which no version has, and only on the preview address that is shown it.
  const snapshot = target.live === undefined ? undefined : [target.live.current, target.live.lastGood].find((candidate) => candidate?.id === request.version);
  if (snapshot !== undefined) {
    if (file === BRIDGE_FILE) return { kind: 'file', status: 200, body: previewBridgeScript(deps.urls), contentType, cache: 'none', preview: true };
    const key = `assets/${file}`;
    const source = binaryType === undefined ? snapshot.files : snapshot.binaries;
    const body = Object.hasOwn(source, key) ? source[key] : undefined;
    return body === undefined ? missing : { kind: 'file', status: 200, body, contentType, cache: 'none', preview: true };
  }

  // The bridge is the preview host's own file (spec 11.4): the version of the token, from no theme, and on no store address.
  if (file === BRIDGE_FILE) {
    return target.preview && target.previewVersionId === request.version
      ? { kind: 'file', status: 200, body: previewBridgeScript(deps.urls), contentType, cache: 'none', preview: true }
      : missing;
  }

  try {
    if (target.preview) {
      if (target.previewVersionId !== request.version) return missing;
    } else {
      const status = await deps.themes.versionStatus(target.storeId, request.version);
      if (status !== 'published' && status !== 'superseded') return missing;
    }
    // The kind of file says where it is kept; the same version rules decided above whether this host may ask.
    if (binaryType !== undefined) {
      const bytes = await deps.themes.binary(target.storeId, request.version, `assets/${file}`);
      if (bytes === undefined) return missing;
      return { kind: 'file', status: 200, body: bytes, contentType, cache: target.preview ? 'none' : 'immutable', preview: target.preview };
    }
    const files = await deps.themes.files(target.storeId, request.version);
    const body = files === undefined || !Object.hasOwn(files, `assets/${file}`) ? undefined : files[`assets/${file}`];
    if (body === undefined) return missing;
    return { kind: 'file', status: 200, body, contentType, cache: target.preview ? 'none' : 'immutable', preview: target.preview };
  } catch (error) {
    deps.log.error('storefront.asset_failed', { storeId: target.storeId, versionId: request.version, error: error instanceof Error ? error.name : typeof error });
    const unavailable = isAppError(error) && error.kind === 'unavailable';
    return engineResponse(unavailable ? 'unavailable' : 'error', target.preview, unavailable ? RETRY_AFTER_SECONDS : undefined);
  }
}
