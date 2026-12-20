// The store host's policy pages (spec 14): `GET /policies/return`, `/policies/privacy`
// and `/policies/contact`, the stable addresses the themes link to. A Fastify plugin
// for the instance that serves the stores domain, registered beside the storefront's
// own plugin: a static route wins over its wildcard. The page is drawn by the
// engine, not by the theme, carries no script and no cookie, and every word the
// merchant typed is escaped.
import type { FastifyInstance, FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { classifyHost, normalizeHostHeader } from '../../../kernel/http/hosts.ts';
import { PRIVATE_NO_STORE, SHARED_PAGE_CACHE } from '../../../kernel/http/shared-cache.ts';
import { setStorefrontHeaders } from '../../../kernel/http/storefront-headers.ts';
import type { UrlConfig } from '../../../kernel/http/urls.ts';
import type { StorePoliciesService } from '../application/service.ts';
import { isStorePolicyKind, type PolicyLanguage } from '../application/kinds.ts';

export interface StorefrontPolicyDeps {
  readonly policies: Pick<StorePoliciesService, 'page'>;
  readonly urls: UrlConfig;
}

function languageOf(request: FastifyRequest, asked: string | undefined): PolicyLanguage {
  if (asked === 'ar' || asked === 'en') return asked;
  const header = (request.headers['accept-language'] ?? '').toLowerCase();
  const ar = header.indexOf('ar');
  const en = header.indexOf('en');
  if (en !== -1 && (ar === -1 || en < ar)) return 'en';
  return 'ar';
}

function plain(reply: FastifyReply, status: number, text: string): FastifyReply {
  return reply.code(status).header('content-type', 'text/plain; charset=utf-8').send(text);
}

export function storefrontPolicyRoutes(deps: StorefrontPolicyDeps): FastifyPluginAsync {
  return async (app: FastifyInstance): Promise<void> => {
    app.addHook('onSend', async (_request, reply, payload) => {
      setStorefrontHeaders(reply, deps.urls);
      // A policy page that is there is kept by a shared cache for a minute, per language (SCL-2); a refusal is not kept.
      reply.header('cache-control', reply.statusCode === 200 ? SHARED_PAGE_CACHE : PRIVATE_NO_STORE);
      if (reply.statusCode === 200) reply.header('vary', 'accept-language');
      return payload;
    });

    app.get<{ Params: { kind: string }; Querystring: { lang?: string } }>('/policies/:kind', async (request, reply) => {
      const host = classifyHost(normalizeHostHeader(request.headers.host), deps.urls);
      if (host.kind !== 'store' || !isStorePolicyKind(request.params.kind)) return plain(reply, 404, 'Not found');
      const page = await deps.policies.page(host.subdomain, request.params.kind, languageOf(request, request.query.lang));
      if (page.status !== 200) return plain(reply, 404, 'Not found');
      return reply.code(200).header('content-type', 'text/html; charset=utf-8').send(page.html);
    });
  };
}
