// The storefront's HTTP edge (spec 4.2, 11.3, 11.4, 11.7): a Fastify plugin that
// turns a request into the use case's request and its response into headers.
// Every response, whatever its status, carries the security policy and
// `nosniff`; none sets a cookie; a browse page revalidates, a preview is
// never kept. Mount it on the instance that serves the stores domain: it takes
// every path.
import type { FastifyInstance, FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { carriesPersonalCookie, HOST_PREFIX } from '../../../kernel/http/cookies.ts';
import { PRIVATE_NO_STORE, SHARED_PAGE_CACHE } from '../../../kernel/http/shared-cache.ts';
import { setStorefrontHeaders } from '../../../kernel/http/storefront-headers.ts';
import type { UrlConfig } from '../../../kernel/http/urls.ts';
import {
  storefrontCsp,
  type CachePolicy,
  type FileResponse,
  type PageResponse,
  type SampleMedia,
  type Storefront,
} from '../application/storefront/index.ts';
import { PLATFORM_FONTS_PREFIX, type PlatformFonts } from '../application/platform-fonts.ts';

export interface StorefrontRoutesDeps {
  readonly storefront: Storefront;
  readonly urls: UrlConfig;
  /** The sample store's pictures: wired in development and tests, never in production. */
  readonly sampleMedia?: SampleMedia;
  /** The platform's own fonts, served at `/_fonts/<file>` on every store and preview address (spec 11.5). */
  readonly platformFonts?: PlatformFonts;
}

const ALLOWED_METHODS = 'GET, HEAD';
const URL_MAX = 2000;
/** Nothing is ever read from a body here; this is a ceiling for the parser, not a feature. */
const BODY_LIMIT_BYTES = 1024;
/** The shopper's cart cookie (the checkout module sets it): read here only to be handed to the render, never written. */
const CART_COOKIE = `${HOST_PREFIX}cart`;
const PRIVATE_CACHE = PRIVATE_NO_STORE;
const IMMUTABLE_CACHE = 'public, max-age=31536000, immutable';
const REVALIDATE_CACHE = 'public, max-age=0, must-revalidate';

/**
 * A page that is there (200) and is no preview is kept by a shared cache for a minute (SCL-2), and says nothing of the
 * cookie: one copy for everyone (SCL-11). A request that carries a person's cookie (the cart, the session) is answered
 * `private, no-store`: a cache cannot see what a cart holds, so such a request is never stored in one. The CDN is set to
 * skip its cache for those cookies (docs/ops/cdn.md), so such a request does not meet a copy either.
 */
function cacheControl(policy: CachePolicy, preview: boolean, status = 200, personal = false): string {
  if (policy === 'revalidate') return personal ? PRIVATE_CACHE : status === 200 ? SHARED_PAGE_CACHE : REVALIDATE_CACHE;
  if (policy === 'immutable') return IMMUTABLE_CACHE;
  if (policy === 'private') return PRIVATE_CACHE;
  return preview ? PRIVATE_CACHE : 'no-store';
}

function cartTokenOf(header: string | undefined): string | undefined {
  if (header === undefined) return undefined;
  for (const part of header.split(';')) {
    const at = part.indexOf('=');
    if (at !== -1 && part.slice(0, at).trim() === CART_COOKIE) return part.slice(at + 1).trim();
  }
  return undefined;
}

function splitUrl(url: string): { readonly path: string; readonly search: string } {
  const at = url.indexOf('?');
  return at === -1 ? { path: url, search: '' } : { path: url.slice(0, at), search: url.slice(at + 1) };
}

const bare = (tag: string): string => tag.trim().replace(/^W\//u, '');

/** Does an If-None-Match header list the tag? Weak comparison: the `W/` prefix does not count. */
function matches(header: string | undefined, etag: string): boolean {
  if (header === undefined) return false;
  return header.split(',').some((tag) => tag.trim() === '*' || bare(tag) === bare(etag));
}

function plain(reply: FastifyReply, status: number, text: string): FastifyReply {
  return reply.code(status).header('cache-control', 'no-store').header('content-type', 'text/plain; charset=utf-8').send(text);
}

function sendPage(request: FastifyRequest, reply: FastifyReply, response: PageResponse): FastifyReply {
  reply.header('cache-control', cacheControl(response.cache, response.preview, response.status, carriesPersonalCookie(request.headers.cookie)));
  if (response.preview) reply.header('referrer-policy', 'no-referrer');
  if (response.noindex) reply.header('x-robots-tag', 'noindex');
  if (response.retryAfterSeconds !== undefined) reply.header('retry-after', String(response.retryAfterSeconds));
  if (response.location !== undefined) reply.header('location', response.location);
  if (response.policy !== undefined) reply.header('content-security-policy', response.policy);
  reply.header('content-type', 'text/html; charset=utf-8');
  if (response.etag !== undefined) {
    reply.header('etag', response.etag);
    if (response.status === 200 && matches(request.headers['if-none-match'], response.etag)) return reply.code(304).send();
  }
  return reply.code(response.status).send(response.html);
}

function sendFile(reply: FastifyReply, response: FileResponse): FastifyReply {
  if (response.preview) reply.header('referrer-policy', 'no-referrer');
  return reply
    .header('cache-control', cacheControl(response.cache, response.preview))
    .header('content-type', response.contentType)
    .code(response.status)
    .send(typeof response.body === 'string' ? response.body : Buffer.from(response.body));
}

export function storefrontRoutes(deps: StorefrontRoutesDeps): FastifyPluginAsync {
  const csp = storefrontCsp(deps.urls);
  const { storefront } = deps;

  function page(request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> {
    const { path, search } = splitUrl(request.raw.url ?? '/');
    return storefront
      .serve({ host: request.headers.host, path, search, serviceWorkerFetch: request.headers['service-worker'] !== undefined, cartToken: cartTokenOf(request.headers.cookie) })
      .then((response) => sendPage(request, reply, response));
  }

  return async (app: FastifyInstance): Promise<void> => {
    // Before anything is parsed: a method this edge does not take, or an address too long.
    app.addHook('onRequest', async (request, reply) => {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        reply.header('allow', ALLOWED_METHODS);
        return plain(reply, 405, 'Method not allowed');
      }
      if ((request.raw.url ?? '').length > URL_MAX) return plain(reply, 414, 'Address too long');
      return undefined;
    });

    // Every response, of any status, says what it may do and what it is.
    app.addHook('onSend', async (_request, reply, payload) => {
      // A page of a store with pixels carries its own policy (set with the page).
      const own = reply.getHeader('content-security-policy');
      setStorefrontHeaders(reply, deps.urls, typeof own === 'string' ? own : csp);
      return payload;
    });

    app.setErrorHandler((error, request, reply) => {
      request.log.error({ err: error }, 'storefront.unhandled');
      return plain(reply, 500, 'Internal error');
    });

    app.get<{ Params: { version: string; '*': string } }>('/assets/:version/*', (request, reply) =>
      storefront
        .asset({
          host: request.headers.host,
          version: request.params.version,
          file: request.params['*'],
          serviceWorkerFetch: request.headers['service-worker'] !== undefined,
        })
        .then((response) => (response.kind === 'file' ? sendFile(reply, response) : sendPage(request, reply, response))),
    );

    const media = deps.sampleMedia;
    if (media !== undefined) {
      app.get<{ Params: { '*': string } }>('/sample-media/*', (request, reply) =>
        media.read(request.params['*']).then((file) =>
          file === undefined
            ? page(request, reply)
            : reply.header('cache-control', 'public, max-age=3600').header('content-type', file.contentType).send(Buffer.from(file.body)),
        ),
      );
    }

    const fonts = deps.platformFonts;
    if (fonts !== undefined) {
      app.get<{ Params: { '*': string } }>(`${PLATFORM_FONTS_PREFIX}*`, (request, reply) =>
        fonts.read(request.params['*']).then((file) =>
          file === undefined
            ? plain(reply, 404, 'Not found')
            : reply.header('cache-control', 'public, max-age=86400').header('content-type', file.contentType).send(file.body),
        ),
      );
    }

    app.get('/*', page);
    // The other methods are registered only so the hook above can refuse them before their bodies are read.
    app.route({ method: ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'], url: '/*', bodyLimit: BODY_LIMIT_BYTES, handler: (_request, reply) => plain(reply, 405, 'Method not allowed') });
  };
}
