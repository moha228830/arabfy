// How the checkout host answers (spec 17): every page carries the strict policy, no referrer, no caching, and is
// HTML in the language the address asked for (`?lang=`) or else the browser did; a refusal nobody can fix by typing again is a plain notice page.
import type { FastifyReply, FastifyRequest } from 'fastify';
import { isAppError } from '../../../kernel/errors.ts';
import { languageChoice } from '../../../kernel/http/language.ts';
import { messageFor, pickLanguage, type Language, type MessageCatalog } from '../../../kernel/http/messages.ts';
import { mediaOrigin, type UrlConfig } from '../../../kernel/http/urls.ts';
import { queryText } from './pages-request.ts';
import { sayIn, type Say } from './pages-layout.ts';
import { noticePageHtml } from './tracking-html.ts';
import { withPageEnd, type PageEnd } from './page-end.ts';

export const STATUS: Readonly<Record<string, number>> = { invalid: 400, unprocessable: 422, not_found: 404, conflict: 409, limit: 429, forbidden: 403, unavailable: 503 };

export interface PageReplies {
  readonly policy: string;
  languageOf(request: FastifyRequest): Language;
  sayFor(language: Language): Say;
  secure(reply: FastifyReply): FastifyReply;
  html(reply: FastifyReply, status: number, body: string): FastifyReply;
  /** The page with what another module adds at its end (`page-end.ts`), and the policy opened for it. */
  page(reply: FastifyReply, status: number, body: string, end: PageEnd | undefined): FastifyReply;
  /** The notice page for an error. Unknown errors are logged without their message (it may hold what the shopper typed). */
  problem(request: FastifyRequest, reply: FastifyReply, error: unknown): FastifyReply;
  sentence(error: { readonly kind: Parameters<typeof messageFor>[1]; readonly code: string }, language: Language): string;
}

export function pageReplies(urls: UrlConfig, messages: MessageCatalog): PageReplies {
  const policy = `default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self' ${mediaOrigin(urls)}; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`;

  const replies: PageReplies = {
    policy,
    // The store's own language arrives as `?lang=` (the storefront's doors and links carry it); the browser's wish is the fallback.
    languageOf: (request) => languageChoice(queryText(request, 'lang')) ?? pickLanguage(request.headers['accept-language']),
    sayFor: (language) => sayIn(messages, language),
    secure(reply) {
      reply.header('content-security-policy', policy).header('referrer-policy', 'no-referrer').header('x-content-type-options', 'nosniff').header('cache-control', 'no-store');
      if (urls.scheme === 'https') reply.header('strict-transport-security', 'max-age=63072000; includeSubDomains');
      return reply;
    },
    html(reply, status, body) {
      return replies.secure(reply).code(status).header('content-type', 'text/html; charset=utf-8').send(body);
    },
    page(reply, status, body, end) {
      const added = withPageEnd(policy, body, end);
      return replies.secure(reply).header('content-security-policy', added.policy).code(status).header('content-type', 'text/html; charset=utf-8').send(added.body);
    },
    problem(request, reply, error) {
      const language = replies.languageOf(request);
      const say = replies.sayFor(language);
      if (!isAppError(error)) {
        request.log.error({ errorName: error instanceof Error ? error.name : 'unknown' }, 'checkout.pages.unhandled');
        return replies.html(reply, 500, noticePageHtml(language, say('error.internal'), say('internal_error')));
      }
      const status = STATUS[error.kind] ?? 500;
      const text = status === 500 ? say('internal_error') : replies.sentence(error, language);
      return replies.html(reply, status, noticePageHtml(language, status === 404 ? say('error.not_found') : say('pages.checkout_title'), text));
    },
    sentence: (error, language) => messageFor(messages, error.kind, error.code, language),
  };
  return replies;
}
