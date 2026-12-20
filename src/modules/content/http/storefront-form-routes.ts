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
import { KERNEL_MESSAGES, createMessageCatalog, messageFor, pickLanguage } from '../../../kernel/http/messages.ts';
import { mergeMessages } from '../../../kernel/http/merge-messages.ts';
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

function refuse(request: FastifyRequest, reply: FastifyReply, error: AppError): FastifyReply {
  const status = STATUS[error.kind] ?? 500;
  const text = status === 500 ? 'Internal error' : messageFor(messages, error.kind, error.code, pickLanguage(request.headers['accept-language']));
  if (error.kind === 'limit') {
    const wait = error.details?.['retryAfterSeconds'];
    if (typeof wait === 'number') reply.header('retry-after', String(wait));
  }
  if (wantsJson(request)) return reply.code(status).send({ code: status === 500 ? 'internal_error' : error.code, message: text });
  return reply.code(status).header('content-type', 'text/plain; charset=utf-8').send(text);
}

/** The handler of one form action: who the host is, where the form came from, then the use case. */
function doorFor(deps: StorefrontFormDeps, kind: FormKind): (request: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply> {
  return async (request, reply) => {
    const host = classifyHost(normalizeHostHeader(request.headers.host), deps.urls);
    if (host.kind !== 'store') return reply.code(404).header('content-type', 'text/plain; charset=utf-8').send('Not found');
    // A form posted from another site: refused. A request with no Origin is not a browser form, and carries no cookie to abuse.
    const origin = request.headers.origin;
    if (origin !== undefined && origin !== storeOrigin(deps.urls, host.subdomain)) {
      return reply.code(403).header('content-type', 'text/plain; charset=utf-8').send('Forbidden');
    }
    const fields = fieldsOf(request.body);
    try {
      const accepted = await deps.intake.submit({ subdomain: host.subdomain, kind, ip: request.ip, fields });
      if (wantsJson(request)) return reply.code(200).send({ ok: true, id: accepted.id });
      const path = returnPath(fields);
      return reply.code(303).header('location', `${path}${path.includes('?') ? '&' : '?'}form=${kind}&sent=1`).send();
    } catch (error) {
      if (isAppError(error)) return refuse(request, reply, error);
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
      reply.header('x-content-type-options', 'nosniff');
      reply.header('content-security-policy', "default-src 'none'");
      return payload;
    });

    app.post('/contact', doorFor(deps, 'contact'));
    app.post('/newsletter', doorFor(deps, 'newsletter'));
  };
}
