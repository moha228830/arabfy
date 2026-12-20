// The platform's own policy pages (spec 14): terms, privacy and acceptable use, in
// Arabic and English, at stable addresses on the platform host:
//   /legal/ar/terms   /legal/en/terms   (and privacy, acceptable-use)
//   /legal/terms      the language the visitor asked for (`?lang=` or Accept-Language)
// Fixed text that we review; nothing in a request ever reaches the page.
import type { FastifyInstance, FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { classifyHost, normalizeHostHeader } from '../../../kernel/http/hosts.ts';
import type { UrlConfig } from '../../../kernel/http/urls.ts';
import { isLegalKind, isLegalLanguage, legalPageHtml, type LegalLanguage } from '../application/kinds.ts';

export interface LegalRoutesDeps {
  readonly urls: UrlConfig;
}

const CSP = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

function languageOf(request: FastifyRequest, asked: string | undefined): LegalLanguage {
  if (asked !== undefined && isLegalLanguage(asked)) return asked;
  const header = (request.headers['accept-language'] ?? '').toLowerCase();
  const ar = header.indexOf('ar');
  const en = header.indexOf('en');
  return en !== -1 && (ar === -1 || en < ar) ? 'en' : 'ar';
}

function onPlatformHost(request: FastifyRequest, urls: UrlConfig): boolean {
  return classifyHost(normalizeHostHeader(request.headers.host), urls).kind === 'platform';
}

function notFound(reply: FastifyReply): FastifyReply {
  return reply.code(404).header('content-type', 'text/plain; charset=utf-8').send('Not found');
}

export function legalRoutes(deps: LegalRoutesDeps): FastifyPluginAsync {
  return async (app: FastifyInstance): Promise<void> => {
    app.addHook('onSend', async (_request, reply, payload) => {
      reply.header('content-security-policy', CSP);
      reply.header('x-content-type-options', 'nosniff');
      reply.header('cache-control', 'public, max-age=300');
      return payload;
    });

    app.get<{ Params: { lang: string; kind: string } }>('/legal/:lang/:kind', async (request, reply) => {
      const { lang, kind } = request.params;
      if (!onPlatformHost(request, deps.urls) || !isLegalLanguage(lang) || !isLegalKind(kind)) return notFound(reply);
      return reply.code(200).header('content-type', 'text/html; charset=utf-8').header('content-language', lang).send(legalPageHtml(kind, lang));
    });

    app.get<{ Params: { kind: string }; Querystring: { lang?: string } }>('/legal/:kind', async (request, reply) => {
      const { kind } = request.params;
      if (!onPlatformHost(request, deps.urls) || !isLegalKind(kind)) return notFound(reply);
      const lang = languageOf(request, request.query.lang);
      return reply
        .code(200)
        .header('content-type', 'text/html; charset=utf-8')
        .header('content-language', lang)
        .header('vary', 'accept-language')
        .send(legalPageHtml(kind, lang));
    });
  };
}
