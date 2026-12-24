// The platform's own policy pages on the platform host (spec 14): /legal/<lang>/<kind> and /legal/<kind>.
// The policies module writes them as a plain Fastify plugin, which the one application server refuses
// (every route there is declared). So the plugin runs on a private instance and these two declared public
// routes hand the request to it and return its answer unchanged, headers and all; the plugin itself says
// which host and which paths answer, so what a store host or an odd path gets is its own 404.
import type { FastifyReply, FastifyRequest } from 'fastify';
import { buildServer } from '../kernel/http/build-server.ts';
import type { RoutePlugin } from '../kernel/http/routes.ts';
import type { UrlConfig } from '../kernel/http/urls.ts';
import { legalRoutes } from '../modules/policies/http/legal-routes.ts';

const COPIED = ['content-type', 'content-language', 'vary', 'cache-control', 'content-security-policy', 'x-content-type-options'] as const;

export function legalPages(urls: UrlConfig): RoutePlugin {
  const inner = buildServer({ listener: 'legal' });
  const ready = inner.register(legalRoutes({ urls })).ready();
  const forward = async (request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> => {
    await ready;
    const answer = await inner.inject({
      method: 'GET',
      url: request.url,
      headers: { host: request.headers.host ?? '', 'accept-language': request.headers['accept-language'] ?? '' },
    });
    for (const name of COPIED) {
      const value = answer.headers[name];
      if (typeof value === 'string') void reply.header(name, value);
    }
    return reply.code(answer.statusCode).send(answer.body);
  };
  return (routes) => {
    routes.get('/legal/:lang/:kind', { kind: 'public' }, ({ request, reply }) => forward(request, reply));
    routes.get('/legal/:kind', { kind: 'public' }, ({ request, reply }) => forward(request, reply));
  };
}
