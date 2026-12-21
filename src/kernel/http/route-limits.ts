// Per-address caps on the heavy routes (spec 16, fair use). A rule names a method and a path and
// how many times one address may call it in a window; the call after that is answered 429 with
// the seconds to wait, before any body is read or any work is done. The count is the shared
// counter's (fair-use.ts): decided in memory, shared between processes a second at a time.
// `request.ip` is the client where a trusted proxy said so (TRUST_PROXY), the connection otherwise.
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { SharedCounter } from '../fair-use.ts';
import { languageChoice } from './language.ts';
import { pickLanguage, type Language } from './messages.ts';

export interface RouteLimit {
  /** Names the count: one per rule and address. */
  readonly name: string;
  readonly methods: readonly string[];
  /** Matched against the path, without its query. */
  readonly path: RegExp;
  readonly limit: number;
  readonly windowMs: number;
}

export interface RouteLimitDeps {
  readonly counter: Pick<SharedCounter, 'hit'>;
  readonly rules: readonly RouteLimit[];
  /**
   * The page a browser is shown instead of bare text: in the language of the page it came from, with the wait. It may set its own
   * headers on the reply (the store hosts' security headers). Without it, or for a client that does not ask for HTML, the answer is data.
   */
  readonly page?: (language: Language, waitSeconds: number, reply: FastifyReply) => string;
}

const ADDRESS_MAX = 64;

export function installRouteLimits(app: FastifyInstance, deps: RouteLimitDeps): void {
  app.addHook('onRequest', async (request, reply): Promise<unknown> => {
    const url = request.raw.url ?? '/';
    const at = url.indexOf('?');
    const path = at === -1 ? url : url.slice(0, at);
    const rule = deps.rules.find((r) => r.methods.includes(request.method) && r.path.test(path));
    if (rule === undefined) return undefined;
    const wait = deps.counter.hit(`ip:${rule.name}:${request.ip.toLowerCase().slice(0, ADDRESS_MAX)}`, rule.limit, rule.windowMs);
    if (wait === undefined) return undefined;
    const refused = reply.code(429).header('retry-after', String(wait)).header('cache-control', 'private, no-store');
    const accept = request.headers.accept ?? '';
    if (deps.page !== undefined && /text\/html/iu.test(accept)) {
      const asked = new URLSearchParams(at === -1 ? '' : url.slice(at + 1)).get('lang');
      const language = languageChoice(asked) ?? pickLanguage(request.headers['accept-language']);
      const html = deps.page(language, wait, refused);
      return refused.header('content-type', 'text/html; charset=utf-8').send(html);
    }
    if (/application\/json/iu.test(accept)) return refused.header('content-type', 'application/json; charset=utf-8').send({ code: 'error.limit', message: 'Too many requests', details: { retryAfterSeconds: wait } });
    return refused.header('content-type', 'text/plain; charset=utf-8').send('Too many requests');
  });
}
