// The authentication of a request that carries an API key (spec 18.12): the key becomes the `api_key` actor of its store, inside
// the limits, then the same scope check as any actor plus the areas closed to keys (key-access.ts). Counts are the shared
// counter's (fair-use.ts), so the limits hold across instances. The token itself is never logged, stored or echoed.
import type { FastifyReply, FastifyRequest } from 'fastify';
import { requireScope, type Actor } from '../actor.ts';
import { AppError, isAppError } from '../errors.ts';
import type { SharedCounter } from '../fair-use.ts';
import type { ApiKeyAuthenticator } from './auth.ts';
import { keyMayCall } from './key-access.ts';
import type { DeclaredRoute } from './routes.ts';

export const API_KEY_PREFIX = 'arf_';

export interface ApiKeyDeps {
  readonly keys: ApiKeyAuthenticator;
  readonly counter: Pick<SharedCounter, 'hit' | 'used'>;
}

/** The limits of spec 18.12: a burst of 40 and 2 a second per key, 6 a second per store, and 30 failed sign-ins a minute per address. */
export const KEY_LIMITS = { windowMs: 20_000, perKey: 40, perStore: 120, failWindowMs: 60_000, failPerAddress: 30 } as const;

const ADDRESS_MAX = 64;

function refusedFor(reply: FastifyReply, wait: number): never {
  void reply.header('retry-after', String(wait));
  throw new AppError('limit', 'api_key.limit', { details: { retryAfterSeconds: wait } });
}

/** Seconds left in the fixed window the counter is in. */
function resetSeconds(now: number): number {
  return Math.max(1, Math.ceil((KEY_LIMITS.windowMs - (now % KEY_LIMITS.windowMs)) / 1000));
}

function failureKey(request: FastifyRequest): string {
  return `apikey:fail:${request.ip.toLowerCase().slice(0, ADDRESS_MAX)}`;
}

/** Throws to refuse; returns the actor. `refuse` writes the audit line of a 403 and throws it. */
export async function authenticateKey(
  token: string,
  request: FastifyRequest,
  reply: FastifyReply,
  route: DeclaredRoute,
  storeId: string,
  deps: ApiKeyDeps,
  refuse: (actor: Actor, error: AppError) => Promise<never>,
): Promise<Actor> {
  const counter = deps.counter;
  const failures = failureKey(request);
  // An address that keeps failing is stopped before the database is asked.
  if (counter.used(failures, KEY_LIMITS.failWindowMs) >= KEY_LIMITS.failPerAddress) {
    refusedFor(reply, Math.ceil(KEY_LIMITS.failWindowMs / 1000));
  }
  const actor = await deps.keys.authenticate(token);
  if (actor === undefined) {
    counter.hit(failures, KEY_LIMITS.failPerAddress, KEY_LIMITS.failWindowMs);
    throw new AppError('unauthenticated', 'auth.invalid');
  }
  // Another store's key is as unknown as anyone else's: 404, never 403 (TEN-9).
  if (actor.storeId !== storeId) throw new AppError('not_found', 'store.not_found');

  const keyCount = `apikey:${actor.id}`;
  const storeCount = `apikey:store:${actor.storeId}`;
  let wait = counter.hit(keyCount, KEY_LIMITS.perKey, KEY_LIMITS.windowMs);
  // A request over its own key's limit does not count against the store.
  wait ??= counter.hit(storeCount, KEY_LIMITS.perStore, KEY_LIMITS.windowMs);
  void reply.header('x-ratelimit-limit', String(KEY_LIMITS.perKey));
  void reply.header('x-ratelimit-remaining', String(Math.max(0, KEY_LIMITS.perKey - counter.used(keyCount, KEY_LIMITS.windowMs))));
  void reply.header('x-ratelimit-reset', String(resetSeconds(Date.now())));
  void reply.header('x-store-ratelimit-remaining', String(Math.max(0, KEY_LIMITS.perStore - counter.used(storeCount, KEY_LIMITS.windowMs))));
  if (wait !== undefined) refusedFor(reply, wait);

  if (!keyMayCall(route)) await refuse(actor, new AppError('forbidden', 'api_key.route_closed'));
  try {
    requireScope(actor, storeId, route.access.kind === 'store' ? route.access.scope : 'read_products');
  } catch (error) {
    if (isAppError(error) && error.kind === 'forbidden') await refuse(actor, error);
    throw error;
  }
  return actor;
}
