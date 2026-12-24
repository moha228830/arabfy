// The media host (spec 4.2, 17): uploaded files on media.<stores domain>, for
// everyone, with no cookies. Installed as a first hook on the stores server, so a
// request for the media host is answered here and every other host goes on to
// the storefront untouched.
//
// An address is exactly `/<store id>/<object id>.<ext>`. Anything else, a path
// that wanders, an id that is not one, a file of another store, an extension
// that is not the file's type, is the same plain 404. Every answer, whatever its
// status, says `nosniff` and `sandbox`; none sets a cookie. A file is immutable
// (its address holds its id), so it is kept for a year.
//
// `?width=` and `?height=` answer a resized copy (see the media service): the
// same headers, and an ETag that names the copy. The format is never negotiated
// (no `Accept` is read), so no answer varies and none says `Vary`.
import type { FastifyInstance, FastifyReply } from 'fastify';
import { classifyHost, normalizeHostHeader } from '../../../kernel/http/hosts.ts';
import type { UrlConfig } from '../../../kernel/http/urls.ts';
import { parseDimension } from '../application/public.ts';
import type { MediaService } from '../application/service.ts';

export interface MediaHostDeps {
  readonly media: Pick<MediaService, 'open'>;
  readonly urls: UrlConfig;
  /** A store's status by its id, undefined when there is no such store (the stores module's, wired in main.ts). */
  readonly storeStatus: (storeId: string) => Promise<string | undefined>;
}

const ADDRESS = /^\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.([a-z0-9]{3,5})$/u;
const EXTENSION_OF: Readonly<Record<string, string>> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
  'font/woff2': 'woff2',
};
/** A file cannot run script or load anything; a sandbox says so again for a browser that is asked to open it. */
const POLICY = "default-src 'none'; sandbox";

function plain(reply: FastifyReply, status: number, text: string, extra: Readonly<Record<string, string>> = {}): FastifyReply {
  return reply
    .code(status)
    .header('cache-control', 'no-store')
    .header('content-type', 'text/plain; charset=utf-8')
    .header('x-content-type-options', 'nosniff')
    .header('content-security-policy', POLICY)
    .headers(extra)
    .send(text);
}

/** `?width=` and `?height=`: each a whole number of pixels given once, or ignored (the picture is then sent as it is). */
function sizeOf(query: string): { readonly width: number | undefined; readonly height: number | undefined } {
  const params = new URLSearchParams(query);
  const once = (name: string): number | undefined => {
    const values = params.getAll(name);
    return values.length === 1 ? parseDimension(values[0]) : undefined;
  };
  return { width: once('width'), height: once('height') };
}

/**
 * The stores whose files are served: the ones whose pages are (an active store, and one waiting for approval, whose pages
 * are shown with noindex and would be broken without their pictures). The same rule as themes/application/storefront/target.ts.
 */
const SERVED_STATUSES: readonly string[] = ['active', 'pending_review'];
const isServed = (status: string | undefined): boolean => status !== undefined && SERVED_STATUSES.includes(status);

const matches = (header: string | undefined, etag: string): boolean => header !== undefined && header.split(',').some((tag) => tag.trim() === '*' || tag.trim().replace(/^W\//u, '') === etag);

export function installMediaHost(app: FastifyInstance, { media, urls, storeStatus }: MediaHostDeps): void {
  app.addHook('onRequest', async (request, reply) => {
    if (classifyHost(normalizeHostHeader(request.headers.host), urls).kind !== 'media') return undefined;
    if (request.method !== 'GET' && request.method !== 'HEAD') return plain(reply, 405, 'Method not allowed', { allow: 'GET, HEAD' });

    const [path = '', query = ''] = (request.raw.url ?? '').split('?', 2);
    const match = ADDRESS.exec(path);
    if (match === null) return plain(reply, 404, 'Not found');
    try {
      // A store whose pages are not shown does not show its files either (SEC-11); asked before any byte is read.
      if (!isServed(await storeStatus(match[1] ?? ''))) return plain(reply, 404, 'Not found');
      const opened = await media.open(match[1] ?? '', match[2] ?? '', sizeOf(query));
      if (opened === undefined || EXTENSION_OF[opened.object.contentType] !== match[3]) return plain(reply, 404, 'Not found');
      const { etag } = opened;
      reply
        .header('content-type', opened.object.contentType)
        .header('cache-control', 'public, max-age=31536000, immutable')
        .header('x-content-type-options', 'nosniff')
        .header('content-security-policy', POLICY)
        .header('cross-origin-resource-policy', 'cross-origin')
        .header('access-control-allow-origin', '*')
        .header('etag', etag);
      if (matches(request.headers['if-none-match'], etag)) {
        opened.stream.destroy();
        return reply.code(304).send();
      }
      // A HEAD is answered the same way: the length is sent as declared and node drops the body.
      return reply.header('content-length', opened.size).send(opened.stream);
    } catch (error) {
      request.log.error({ err: error }, 'media_serve_failed');
      return plain(reply, 503, 'Unavailable', { 'retry-after': '5' });
    }
  });
}
