// What every answer of the stores' listener says about itself (spec 11.3, 17): the one content security policy of a
// store address, written once from the same address config as every other URL, and the headers that go with it.
// The theme's page, its 404, the engine's own pages, the policy pages and the doors of the cart and the forms all take
// it from here, so no route carries a policy of its own that someone has to keep equal by hand.
import type { FastifyReply } from 'fastify';
import { checkoutOrigin, mediaOrigin, platformOrigin, type UrlConfig } from './urls.ts';

const HSTS = 'max-age=63072000; includeSubDomains';

export function storefrontCsp(urls: UrlConfig): string {
  return [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' ${mediaOrigin(urls)}`,
    "font-src 'self'",
    "connect-src 'self'",
    `form-action 'self' ${checkoutOrigin(urls)}`,
    "base-uri 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    "object-src 'none'",
    `frame-ancestors ${platformOrigin(urls)}`,
  ].join('; ');
}

/** The policy, `nosniff`, no referrer, and HSTS where the scheme is https. Caching is the route's own business. */
export function setStorefrontHeaders(reply: FastifyReply, urls: UrlConfig, policy: string = storefrontCsp(urls)): FastifyReply {
  reply.header('content-security-policy', policy).header('x-content-type-options', 'nosniff').header('referrer-policy', 'no-referrer');
  if (urls.scheme === 'https') reply.header('strict-transport-security', HSTS);
  return reply;
}

/** What a store's pixels add to a page's policy (spec 18.16): documented provider hosts, per directive. */
export interface AddedSources {
  readonly script: readonly string[];
  readonly connect: readonly string[];
  readonly img: readonly string[];
  readonly frame: readonly string[];
}

/** The policy with these sources added. A directive the policy does not have starts from `'self'` (a frame directive from nothing); `'none'` is replaced. */
export function addPolicySources(policy: string, added: AddedSources): string {
  const directives = policy.split('; ');
  for (const [name, sources] of [['script-src', added.script], ['connect-src', added.connect], ['img-src', added.img], ['frame-src', added.frame]] as const) {
    if (sources.length === 0) continue;
    const at = directives.findIndex((d) => d.startsWith(`${name} `));
    const current = at === -1 ? (name === 'frame-src' ? name : `${name} 'self'`) : (directives[at] ?? name).replace(" 'none'", '');
    const next = [current, ...sources].join(' ');
    if (at === -1) directives.push(next);
    else directives[at] = next;
  }
  return directives.join('; ');
}
