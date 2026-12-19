// The headers every answer carries (spec 17): HSTS, nosniff, no referrer, a
// policy that lets nothing load and nothing frame the answer, and no caching of
// what is private. A route that sets one of these itself (a page with its own
// policy) keeps its value.
import type { FastifyInstance } from 'fastify';

/** An API answer is data: nothing may load from it, and nothing may frame it. */
export const API_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
const HSTS = 'max-age=63072000; includeSubDomains';

export function installSecurityHeaders(app: FastifyInstance, policy: string = API_CSP): void {
  app.addHook('onSend', (_request, reply, payload, done) => {
    const defaults: Readonly<Record<string, string>> = {
      'strict-transport-security': HSTS,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'content-security-policy': policy,
      'cache-control': 'no-store',
    };
    for (const [name, value] of Object.entries(defaults)) {
      if (!reply.hasHeader(name)) reply.header(name, value);
    }
    done(null, payload);
  });
}

/** A request id is kept when it is short and plain; otherwise a fresh one is made. */
const SAFE_REQUEST_ID = /^[A-Za-z0-9._-]{8,64}$/u;

export function acceptableRequestId(value: string | string[] | undefined): string | undefined {
  return typeof value === 'string' && SAFE_REQUEST_ID.test(value) ? value : undefined;
}
