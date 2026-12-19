// The route registry (spec 15, 15.1, 17). Every route is declared: its method,
// its path, who may call it and, for a store route, which param holds the store
// id. A route that is not declared does not exist (the server refuses it), so
// "every route needs a session" (SEC-3), "every route with a store id answers
// 404 from another store" (TEN-4) and "the panel lives under /v1" (PLT-1) are
// facts about this list, which the generated tests walk.
import type { IncomingHttpHeaders } from 'node:http';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Actor, Principal, Scope } from '../actor.ts';

export type RouteMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/**
 * Who may call a route.
 *  - public: anyone, no session.
 *  - principal: a signed-in account or platform admin (account-level use cases).
 *  - store: an actor holding `scope` in the store named by the `storeParam` path param.
 *  - platform_admin: a platform admin. `credential` says how it signs in: a bearer
 *    token (the default) or the admin host's cookie session (spec 8).
 */
export interface PublicAccess {
  readonly kind: 'public';
}
export interface PrincipalAccess {
  readonly kind: 'principal';
}
export interface StoreAccess {
  readonly kind: 'store';
  readonly scope: Scope;
  readonly storeParam: string;
}
export interface AdminAccess {
  readonly kind: 'platform_admin';
  readonly credential?: 'bearer' | 'admin_cookie';
}
export type RouteAccess = PublicAccess | PrincipalAccess | StoreAccess | AdminAccess;

/** `v1`: the public API. `api`: nobel's compatibility API. `page`: anything else (public pages only). */
export type Surface = 'v1' | 'api' | 'page';

export interface RouteDeclaration<A extends RouteAccess = RouteAccess> {
  readonly method: RouteMethod;
  /** Fastify style: `/v1/stores/:storeId/products`. */
  readonly path: string;
  readonly access: A;
  /** A larger (or smaller) body limit than the server's, in bytes. */
  readonly bodyLimit?: number;
}

export interface DeclaredRoute {
  /** `GET /v1/stores/:storeId/products`: the pattern, never a real url. Safe for logs and the audit. */
  readonly key: string;
  readonly method: RouteMethod;
  readonly path: string;
  readonly surface: Surface;
  readonly access: RouteAccess;
  readonly params: readonly string[];
  readonly bodyLimit?: number;
}

export function surfaceOf(path: string): Surface {
  if (path.startsWith('/v1/')) return 'v1';
  if (path.startsWith('/api/')) return 'api';
  return 'page';
}

const PARAM = /:([A-Za-z0-9_]+)/gu;

export function paramsOf(path: string): string[] {
  return [...path.matchAll(PARAM)].map((m) => m[1] ?? '');
}

const ID_PARAM = /^(id|[A-Za-z0-9_]*Id)$/u;

/** A route with an id in its path: `:id`, `:storeId`, `:orderId`. */
export function hasIdParam(route: Pick<DeclaredRoute, 'params'>): boolean {
  return route.params.some((p) => ID_PARAM.test(p));
}

export function storeRoutes(routes: readonly DeclaredRoute[]): DeclaredRoute[] {
  return routes.filter((r) => r.access.kind === 'store');
}

export class RouteRegistry {
  private readonly routes = new Map<string, DeclaredRoute>();

  /** Validates and records a declaration; throws when the route breaks a rule. */
  declare(declaration: RouteDeclaration): DeclaredRoute {
    const { method, path, access } = declaration;
    const key = `${method} ${path}`;
    if (!path.startsWith('/')) throw new Error(`route ${key}: a path must start with /`);
    if (path.includes('//') || path.includes('*')) throw new Error(`route ${key}: wildcards and empty segments are not declared routes`);
    const surface = surfaceOf(path);
    const params = paramsOf(path);
    if (new Set(params).size !== params.length) throw new Error(`route ${key}: a param name is used twice`);
    if (access.kind === 'store') {
      if (!params.includes(access.storeParam)) throw new Error(`route ${key}: storeParam ${access.storeParam} is not a param of the path`);
    }
    if ((access.kind === 'store' || access.kind === 'platform_admin') && surface !== 'v1') {
      throw new Error(`route ${key}: store and platform routes live under /v1 (PLT-1)`);
    }
    if (access.kind === 'principal' && surface === 'page') {
      throw new Error(`route ${key}: a page path is public; a signed-in route lives under /v1 or /api`);
    }
    if (this.routes.has(key)) throw new Error(`route ${key} is already declared (twice)`);
    const declared: DeclaredRoute = {
      key,
      method,
      path,
      surface,
      access,
      params,
      ...(declaration.bodyLimit === undefined ? {} : { bodyLimit: declaration.bodyLimit }),
    };
    this.routes.set(key, declared);
    return declared;
  }

  has(method: string, path: string): boolean {
    return this.routes.has(`${method} ${path}`);
  }

  get(method: string, path: string): DeclaredRoute | undefined {
    return this.routes.get(`${method} ${path}`);
  }

  list(): readonly DeclaredRoute[] {
    return [...this.routes.values()];
  }
}

// What a handler receives, by how its route is declared. A public handler gets
// the request and the reply; a principal or admin route adds who signed in; a
// store route adds the actor in that store, with its scopes. The use cases take
// exactly these (spec 7.2, 15.1).
export interface PublicCall {
  readonly request: FastifyRequest;
  readonly reply: FastifyReply;
}
export interface PrincipalCall extends PublicCall {
  readonly principal: Principal;
}
export interface StoreCall extends PrincipalCall {
  readonly actor: Actor;
}

/**
 * A handler returns the body (sent as 200 JSON) or undefined (204), or sends the
 * reply itself and returns it.
 */
export type PublicHandler = (call: PublicCall) => unknown;
export type PrincipalHandler = (call: PrincipalCall) => unknown;
export type StoreHandler = (call: StoreCall) => unknown;

export interface RouteOptions {
  readonly bodyLimit?: number;
}

export interface RouteMethodOverloads {
  (declaration: RouteDeclaration<PublicAccess>, handler: PublicHandler): void;
  (declaration: RouteDeclaration<StoreAccess>, handler: StoreHandler): void;
  (declaration: RouteDeclaration<PrincipalAccess | AdminAccess>, handler: PrincipalHandler): void;
}

export interface VerbOverloads {
  (path: string, access: PublicAccess, handler: PublicHandler, options?: RouteOptions): void;
  (path: string, access: StoreAccess, handler: StoreHandler, options?: RouteOptions): void;
  (path: string, access: PrincipalAccess | AdminAccess, handler: PrincipalHandler, options?: RouteOptions): void;
}

/**
 * What a module's route plugin is given: the only way to add a route. There is no
 * way to add one without saying who may call it.
 *
 *   routes.get('/v1/stores/:storeId/products', { kind: 'store', scope: 'read_products', storeParam: 'storeId' },
 *     ({ actor }) => listProducts(actor, ...));
 */
export interface RouteScope {
  readonly route: RouteMethodOverloads;
  readonly get: VerbOverloads;
  readonly post: VerbOverloads;
  readonly put: VerbOverloads;
  readonly patch: VerbOverloads;
  readonly delete: VerbOverloads;
}

/** A module's http layer exports one of these; main.ts passes it to `server.register`. */
export type RoutePlugin = (routes: RouteScope) => void | Promise<void>;

export type RequestHeaders = IncomingHttpHeaders;
