// The last word on what a shared cache (a CDN) may keep (spec 16, SCL-2). A response that sets a
// cookie is one visitor's, and a response that says nothing about caching is one nobody decided
// about: both leave `private, no-store`, whatever a route wrote. What a route did say, without a
// cookie, stays as it wrote it. Install it on the instance that faces the stores' host.
import type { FastifyInstance } from 'fastify';

/** The only value a response that must not be kept carries. */
export const PRIVATE_NO_STORE = 'private, no-store';

/** What a public store page says to a shared cache: kept a minute, refreshed in the background for five more. A browser asks again every time. */
export const SHARED_PAGE_CACHE = 'public, max-age=0, s-maxage=60, stale-while-revalidate=300';

/** What a public page varies on: a cookie is how a cart would get into it. */
export const SHARED_PAGE_VARY = 'cookie';

export function installSharedCacheGuard(app: FastifyInstance): void {
  app.addHook('onSend', async (_request, reply, payload) => {
    const cookie = reply.getHeader('set-cookie');
    const said = reply.getHeader('cache-control');
    if (cookie !== undefined || said === undefined || said === '') reply.header('cache-control', PRIVATE_NO_STORE);
    return payload;
  });
}
