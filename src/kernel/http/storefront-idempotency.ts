// `Idempotency-Key` on the storefront listener (SCL-16): the cart, the forms, the checkout's start. A shopper's retry of a
// cart add or a form is answered with the first answer instead of running twice.
//
// A visitor is no account, so the key is kept under a hash of the store's host, the cookies the browser sent (the cart
// cookie among them) and the address: one shopper's key never meets another's, nor another store's. All of it sits under
// the platform scope, since the store is named by the host and not resolved at this point. A cart answer sets the cart cookie
// each time: it is kept when the browser already sent a cookie (the replay needs no new one, and the cookie is never stored),
// and not kept for the very first add, which creates the cart cookie, so a retry of that one still runs.
// The checkout page keeps the order's own key (spec 10.2) and is left alone.
import { createHash } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { AppError } from '../errors.ts';
import { PLATFORM_SCOPE, type IdempotencyScope } from './idempotency.ts';

/** The route templates that keep keys of their own: the order is placed under the checkout session's key. */
const OWN_KEYS: ReadonlySet<string> = new Set(['/c/:token']);

export function storefrontScope(request: FastifyRequest, key: string): IdempotencyScope {
  const visitor = createHash('sha256').update(`${request.headers.host ?? ''}\n${request.headers.cookie ?? ''}\n${request.ip}`).digest('hex').slice(0, 32);
  return { storeId: PLATFORM_SCOPE, caller: `shop:${visitor}`, key };
}

export function storefrontKeepsOwnKey(request: FastifyRequest): boolean {
  return OWN_KEYS.has(request.routeOptions.url ?? '');
}

/** A shopper who already carries a cookie has what the answer would set. */
export function storefrontKeepsCookieAnswers(request: FastifyRequest): boolean {
  return request.headers.cookie !== undefined;
}

const REFUSAL_STATUS: Readonly<Record<string, number>> = { invalid: 400, unprocessable: 422, conflict: 409 };

/** The storefront has no error handler of the main listener: a refusal is its code, as JSON. */
export async function storefrontRefusal(reply: FastifyReply, error: AppError): Promise<void> {
  await reply.code(REFUSAL_STATUS[error.kind] ?? 400).header('cache-control', 'no-store').send({ code: error.code });
}
