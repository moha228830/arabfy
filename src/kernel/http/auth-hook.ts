// The per-route authentication step (spec 7.2, 8, 15.1): a bearer token becomes a
// Principal, a Principal and a store id become an Actor, and a missing scope is a
// 403 that is logged. It runs before the body is read, and is built FROM the
// route's declaration, so what a route needs is exactly what it declared.
//   - an unknown, foreign or malformed store id: 404, never 403 (TEN-9);
//   - a scope the actor lacks: 403, logged to the audit with who, where and what.
import type { FastifyReply, FastifyRequest } from 'fastify';
import { auditActorOf, requireScope, type Actor, type Principal } from '../actor.ts';
import { AppError, isAppError } from '../errors.ts';
import type { AdminSessionGuard } from './admin-session.ts';
import { API_KEY_PREFIX, authenticateKey, type ApiKeyDeps } from './api-key-auth.ts';
import type { AuditLog } from './audit.ts';
import type { SessionAuthenticator, StoreActorResolver } from './auth.ts';
import type { DeclaredRoute } from './routes.ts';

export interface Identity {
  readonly route: DeclaredRoute;
  readonly principal?: Principal;
  readonly actor?: Actor;
}

export interface AuthDeps {
  readonly authenticator: SessionAuthenticator;
  readonly storeActors: StoreActorResolver;
  readonly audit: AuditLog;
  readonly adminSessions: AdminSessionGuard | undefined;
  /** API keys (spec 18.12). Absent: a key is as unknown as any other token. */
  readonly apiKeys?: ApiKeyDeps | undefined;
  readonly warn: (request: FastifyRequest, event: string, error: unknown) => void;
}

/** Who a request proved to be, by request. Read by the handler wrapper and the audit hook. */
// disposable-cache: keyed by the request object, lives as long as the request
export const identities = new WeakMap<FastifyRequest, Identity>();
/** Requests whose refusal the auth step already wrote to the audit. */
// disposable-cache: keyed by the request object, lives as long as the request
export const audited = new WeakSet<FastifyRequest>();

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

function bearerOf(header: string | undefined): string | undefined {
  if (header === undefined) return undefined;
  return /^Bearer\s+(\S+)$/iu.exec(header.trim())?.[1];
}

async function bearerPrincipal(request: FastifyRequest, deps: AuthDeps): Promise<Principal> {
  const token = bearerOf(request.headers.authorization);
  if (token === undefined) throw new AppError('unauthenticated', 'auth.required');
  const principal = await deps.authenticator.authenticate(token);
  if (principal === undefined) throw new AppError('unauthenticated', 'auth.invalid');
  return principal;
}

async function refuse(request: FastifyRequest, deps: AuthDeps, route: DeclaredRoute, who: Principal | Actor, error: AppError): Promise<never> {
  audited.add(request);
  const scope = route.access.kind === 'store' ? route.access.scope : undefined;
  try {
    await deps.audit.append({
      ...auditActorOf(who),
      ...('storeId' in who ? { storeId: who.storeId } : {}),
      action: route.key,
      outcome: 'denied',
      ...(scope === undefined ? {} : { scope }),
      status: 403,
      requestId: request.id,
    });
  } catch (auditError) {
    deps.warn(request, 'audit.append_failed', auditError);
  }
  throw error;
}

function storeIdOf(request: FastifyRequest, param: string): string {
  const params: unknown = request.params;
  const value: unknown = typeof params === 'object' && params !== null ? Reflect.get(params, param) : undefined;
  // Not an id at all answers like an id nobody has.
  if (typeof value !== 'string' || !UUID.test(value)) throw new AppError('not_found', 'store.not_found');
  return value.toLowerCase();
}

/** Authenticates and authorizes one request for the route; throws an AppError to refuse it. */
export async function authenticate(request: FastifyRequest, reply: FastifyReply, route: DeclaredRoute, deps: AuthDeps): Promise<void> {
  const access = route.access;
  if (access.kind === 'public') return;

  if (access.kind === 'platform_admin' && access.credential === 'admin_cookie') {
    if (deps.adminSessions === undefined) throw new AppError('internal', 'auth.admin_sessions_not_configured');
    const principal = await deps.adminSessions.authenticate(request);
    if (principal.kind !== 'platform_admin') await refuse(request, deps, route, principal, new AppError('forbidden', 'auth.admin_only'));
    identities.set(request, { route, principal });
    return;
  }

  // A key works on a store's routes alone; anywhere else it is a token no session knows.
  const bearer = bearerOf(request.headers.authorization);
  if (access.kind === 'store' && deps.apiKeys !== undefined && bearer?.startsWith(API_KEY_PREFIX) === true) {
    const storeId = storeIdOf(request, access.storeParam);
    const actor = await authenticateKey(bearer, request, reply, route, storeId, deps.apiKeys, (who, error) => refuse(request, deps, route, who, error));
    identities.set(request, { route, actor });
    return;
  }

  const principal = await bearerPrincipal(request, deps);
  if (access.kind === 'principal') {
    identities.set(request, { route, principal });
    return;
  }
  if (access.kind === 'platform_admin') {
    if (principal.kind !== 'platform_admin') await refuse(request, deps, route, principal, new AppError('forbidden', 'auth.admin_only'));
    identities.set(request, { route, principal });
    return;
  }

  const storeId = storeIdOf(request, access.storeParam);
  const actor = await deps.storeActors.actorIn(principal, storeId);
  // No role in the store, or an actor answering for another store: the store is not there for this caller.
  if (actor === undefined || actor.storeId !== storeId) throw new AppError('not_found', 'store.not_found');
  try {
    requireScope(actor, storeId, access.scope);
  } catch (error) {
    if (isAppError(error) && error.kind === 'forbidden') await refuse(request, deps, route, actor, error);
    throw error;
  }
  identities.set(request, { route, principal, actor });
}
