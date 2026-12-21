// The store host's form door (spec 9.5, CNT-4): `POST /contact` and
// `POST /newsletter`, the actions the engine writes into `{% form 'contact' %}`.
// A Fastify plugin for the instance that serves the stores domain, registered
// beside the storefront's own plugin: a static route wins over its wildcard, so
// these two paths are taken here and every other POST is still refused there.
//
// A browser posts a urlencoded form and wants a page back; a script sends
// `Accept: application/json` and gets JSON. Either way the answer is never
// cached, carries no cookie, and says nothing about WHY a bot was turned away
// beyond its status. The recipient of the mail is not a thing a request can name.
import type { FastifyInstance, FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { isAppError, type AppError } from '../../../kernel/errors.ts';
import { classifyHost, normalizeHostHeader } from '../../../kernel/http/hosts.ts';
import { languageChoice, withLanguage } from '../../../kernel/http/language.ts';
import { KERNEL_MESSAGES, createMessageCatalog, messageFor, pickLanguage, type Language } from '../../../kernel/http/messages.ts';
import { mergeMessages } from '../../../kernel/http/merge-messages.ts';
import { setStorefrontHeaders } from '../../../kernel/http/storefront-headers.ts';
import { fromOtherSite } from '../../../kernel/http/same-origin.ts';
import { storeOrigin, type UrlConfig } from '../../../kernel/http/urls.ts';
import type { FormIntake } from '../application/service.ts';
import type { FormKind } from '../application/ports.ts';
import { CONTENT_MESSAGES } from './messages.ts';

export interface StorefrontFormDeps {
  readonly intake: FormIntake;
  readonly urls: UrlConfig;
}

/** A form is a few fields, but a 5000-letter Arabic message is 60 kB once percent-encoded; this is a ceiling for the parser. */
const BODY_LIMIT_BYTES = 96 * 1024;
const RETURN_MAX = 200;
const STATUS: Readonly<Record<string, number>> = { invalid: 400, not_found: 404, limit: 429, forbidden: 403 };

const messages = createMessageCatalog(mergeMessages(KERNEL_MESSAGES, CONTENT_MESSAGES));

function fieldsOf(body: unknown): Readonly<Record<string, string>> {
  if (typeof body !== 'object' || body === null) return {};
  const out: [string, string][] = [];
  for (const [key, value] of Object.entries(body)) if (typeof value === 'string') out.push([key, value]);
  return Object.fromEntries(out);
}

/** Where to send the browser back to: a path on this store, nothing else (never an open redirect). */
function returnPath(fields: Readonly<Record<string, string>>): string {
  const wanted = Object.hasOwn(fields, 'return_to') ? fields['return_to'] : undefined;
  if (wanted === undefined || wanted === '' || wanted.length > RETURN_MAX) return '/';
  if (!wanted.startsWith('/') || wanted.startsWith('//') || /[\\\s]/u.test(wanted) || wanted.includes('://')) return '/';
  for (const char of wanted) if ((char.codePointAt(0) ?? 0) < 32) return '/';
  return wanted;
}

const wantsJson = (request: FastifyRequest): boolean => (request.headers.accept ?? '').includes('application/json');

const wantsHtml = (request: FastifyRequest): boolean => (request.headers.accept ?? '').includes('text/html');

const BACK: Readonly<Record<'ar' | 'en', { readonly title: string; readonly back: string }>> = {
  ar: { title: 'تعذّر إرسال النموذج', back: 'العودة إلى الصفحة' },
  en: { title: 'The form could not be sent', back: 'Back to the page' },
};

const escapeHtml = (text: string): string => text.replaceAll(/[&<>"']/gu, (c) => `&#${String(c.codePointAt(0))};`);

/** What a browser gets when its form is refused: a small styled page with the reason and a way back (the store's own policy allows inline style). */
function failurePage(language: 'ar' | 'en', text: string, back: string): string {
  const words = BACK[language];
  return `<!doctype html>
<html lang="${language}" dir="${language === 'ar' ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${words.title}</title>
<link rel="stylesheet" href="/_fonts/cairo.css">
<style>body{margin:0;background:#f6f4f0;color:#1b1b1b;font-family:"Cairo",system-ui,-apple-system,"Segoe UI",Tahoma,"Noto Sans Arabic",Arial,sans-serif;line-height:1.6}main{max-width:32rem;margin:0 auto;padding:2rem 1rem}.card{background:#fff;border:1px solid #d9d2c7;border-radius:.5rem;padding:1.25rem}h1{font-size:1.3rem;margin:0 0 .75rem}.error{background:#fdecea;border:1px solid #a1281b;color:#7a1d13;border-radius:.5rem;padding:.75rem 1rem;margin:0 0 1rem}a{display:block;text-align:center;text-decoration:none;font-weight:700;padding:.8rem 1rem;border-radius:.5rem;background:#1b1b1b;color:#fff}</style></head>
<body><main><div class="card"><h1>${words.title}</h1><p class="error" role="alert">${escapeHtml(text)}</p><a href="${escapeHtml(back)}">${words.back}</a></div></main></body></html>
`;
}

/** The page's own language when its form named one (a hidden field the engine adds), else the browser's. */
function languageOf(request: FastifyRequest, fields: Readonly<Record<string, string>>): Language {
  return languageChoice(fields['lang']) ?? pickLanguage(request.headers['accept-language']);
}

function refuse(request: FastifyRequest, reply: FastifyReply, error: AppError, fields: Readonly<Record<string, string>> = {}): FastifyReply {
  const language = languageOf(request, fields);
  const back = withLanguage(returnPath(fields), languageChoice(fields['lang']));
  const status = STATUS[error.kind] ?? 500;
  const text = status === 500 ? 'Internal error' : messageFor(messages, error.kind, error.code, language);
  if (error.kind === 'limit') {
    const wait = error.details?.['retryAfterSeconds'];
    if (typeof wait === 'number') reply.header('retry-after', String(wait));
  }
  if (wantsJson(request)) return reply.code(status).send({ code: status === 500 ? 'internal_error' : error.code, message: text });
  if (wantsHtml(request) && status !== 500) {
    return reply.code(status).header('content-type', 'text/html; charset=utf-8').send(failurePage(language, text, back));
  }
  return reply.code(status).header('content-type', 'text/plain; charset=utf-8').send(text);
}

/** The handler of one form action: who the host is, where the form came from, then the use case. */
function doorFor(deps: StorefrontFormDeps, kind: FormKind): (request: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply> {
  return async (request, reply) => {
    const host = classifyHost(normalizeHostHeader(request.headers.host), deps.urls);
    if (host.kind !== 'store') return reply.code(404).header('content-type', 'text/plain; charset=utf-8').send('Not found');
    // A form posted from a page of another origin (another store included): refused.
    if (fromOtherSite(request, storeOrigin(deps.urls, host.subdomain))) {
      return reply.code(403).header('content-type', 'text/plain; charset=utf-8').send('Forbidden');
    }
    const fields = fieldsOf(request.body);
    try {
      const accepted = await deps.intake.submit({ subdomain: host.subdomain, kind, ip: request.ip, fields });
      if (wantsJson(request)) return reply.code(200).send({ ok: true, id: accepted.id });
      const path = returnPath(fields);
      const lang = languageChoice(fields['lang']);
      return reply.code(303).header('location', `${path}${path.includes('?') ? '&' : '?'}form=${kind}&sent=1${lang === undefined || /[?&]lang=/u.test(path) ? '' : `&lang=${lang}`}`).send();
    } catch (error) {
      if (isAppError(error)) return refuse(request, reply, error, fields);
      request.log.error({ err: error }, 'content.form.unhandled');
      return reply.code(500).header('content-type', 'text/plain; charset=utf-8').send('Internal error');
    }
  };
}

export function storefrontFormRoutes(deps: StorefrontFormDeps): FastifyPluginAsync {
  return async (app: FastifyInstance): Promise<void> => {
    app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: BODY_LIMIT_BYTES }, (_request, body, done) => {
      done(null, Object.fromEntries(new URLSearchParams(typeof body === 'string' ? body : '')));
    });

    app.addHook('onSend', async (_request, reply, payload) => {
      reply.header('cache-control', 'no-store');
      setStorefrontHeaders(reply, deps.urls);
      return payload;
    });

    app.post('/contact', doorFor(deps, 'contact'));
    app.post('/newsletter', doorFor(deps, 'newsletter'));
  };
}
