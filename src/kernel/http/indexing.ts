// The trial's "no index" switch (INDEXING=off): the trial's stores and platform must not reach a search engine. With it off,
// every answer on a host of ours says `X-Robots-Tag: noindex, nofollow` (over whatever a route wrote), and /robots.txt
// disallows everything, before any route is asked. A host that is none of ours is left alone. With it on, nothing is added.
import type { FastifyInstance } from 'fastify';
import { classifyHost, normalizeHostHeader } from './hosts.ts';
import type { UrlConfig } from './urls.ts';

export type Indexing = 'on' | 'off';

export const NOINDEX = 'noindex, nofollow';
export const ROBOTS_DISALLOW_ALL = 'User-agent: *\nDisallow: /\n';

export function installIndexing(app: FastifyInstance, options: { readonly indexing: Indexing; readonly urls: UrlConfig }): void {
  if (options.indexing === 'on') return;
  const ours = (host: string | undefined): boolean => classifyHost(normalizeHostHeader(host), options.urls).kind !== 'unknown';
  app.addHook('onRequest', async (request, reply) => {
    if (!ours(request.headers.host) || (request.method !== 'GET' && request.method !== 'HEAD')) return;
    if (request.url.split('?')[0] !== '/robots.txt') return;
    await reply.header('x-robots-tag', NOINDEX).header('cache-control', 'public, max-age=3600').type('text/plain; charset=utf-8').send(ROBOTS_DISALLOW_ALL);
  });
  app.addHook('onSend', async (request, reply, payload) => {
    if (ours(request.headers.host)) reply.header('x-robots-tag', NOINDEX);
    return payload;
  });
}
