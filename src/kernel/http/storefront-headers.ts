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
