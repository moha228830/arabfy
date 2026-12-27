// The ports the HTTP edge uses to turn a request into a Principal and then into
// an Actor in one store. The identity module implements the first, the stores
// module the second; the server composes them and never reads their tables.

import type { Actor, Principal } from '../actor.ts';

export interface SessionAuthenticator {
  /**
   * The Principal behind a bearer session token (spec 8: a random token kept by
   * the page and sent in `Authorization: Bearer`), or undefined when the token is
   * unknown, expired or revoked. It also refreshes the token's idle timer.
   */
  authenticate(bearerToken: string): Promise<Principal | undefined>;
}

/**
 * What a bearer token that is an API key (spec 18.12) stands for: the `api_key` actor of the key's one store, with exactly the
 * key's scopes, or undefined when the token is unknown, wrong, revoked, expired, or its store is closed or deleted.
 */
export interface ApiKeyAuthenticator {
  authenticate(token: string): Promise<Actor | undefined>;
}

export interface StoreActorResolver {
  /**
   * The Actor this principal is in a store: owner, staff with their scopes, or
   * platform_admin. Undefined when the principal has nothing to do with the
   * store, which the edge answers as 404, never 403 (spec 7.2, TEN-9).
   */
  actorIn(principal: Principal, storeId: string): Promise<Actor | undefined>;
}
