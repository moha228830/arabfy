// A server built the way main.ts builds it, with fakes for what the identity and
// stores modules will provide, and one fixture route per scope so that every
// cell of the permission table has a route to be asked. Real module routes join
// through test/support/module-routes.ts.
import { randomUUID } from 'node:crypto';
import { SCOPES, type Actor, type ActorKind, type Principal, type Scope } from '../../src/kernel/actor.ts';
import type { SessionAuthenticator, StoreActorResolver } from '../../src/kernel/http/auth.ts';
import type { AuditEntry, AuditLog } from '../../src/kernel/http/audit.ts';
import { createAdminSessionGuard } from '../../src/kernel/http/admin-session.ts';
import type { UrlConfig } from '../../src/kernel/http/urls.ts';
import { KERNEL_MESSAGES, createMessageCatalog } from '../../src/kernel/http/messages.ts';
import type { DeclaredRoute, RoutePlugin } from '../../src/kernel/http/routes.ts';
import { createHttpServer, type HttpServer, type HttpServerOptions } from '../../src/kernel/http/server.ts';
import { MODULE_ROUTE_PLUGINS } from './module-routes.ts';

/** The admin host of the fixture: a route declared with the admin cookie answers only there, and no session is ever known. */
export const FIXTURE_URLS: UrlConfig = { scheme: 'https', platformDomain: 'arabfy.localhost', storesDomain: 'stores.localhost' };
export const FIXTURE_ADMIN_HOST = 'admin.arabfy.localhost';

export class FakeAuthenticator implements SessionAuthenticator {
  private readonly sessions = new Map<string, Principal>();

  issue(principal: Principal): string {
    const token = `tok_${randomUUID()}`;
    this.sessions.set(token, principal);
    return token;
  }

  authenticate(bearerToken: string): Promise<Principal | undefined> {
    return Promise.resolve(this.sessions.get(bearerToken));
  }
}

export class FakeStoreActors implements StoreActorResolver {
  private readonly grants = new Map<string, Actor>();

  grant(principal: Principal, actor: Actor): void {
    this.grants.set(`${principal.id}:${actor.storeId}`, actor);
  }

  actorIn(principal: Principal, storeId: string): Promise<Actor | undefined> {
    return Promise.resolve(this.grants.get(`${principal.id}:${storeId}`));
  }
}

export class MemoryAudit implements AuditLog {
  readonly entries: AuditEntry[] = [];

  append(entry: AuditEntry): Promise<void> {
    this.entries.push(entry);
    return Promise.resolve();
  }
}

export const ACCOUNT_A: Principal = { kind: 'account', id: '11111111-1111-4111-8111-111111111111' };
export const ACCOUNT_B: Principal = { kind: 'account', id: '22222222-2222-4222-8222-222222222222' };
export const ADMIN: Principal = { kind: 'platform_admin', id: '33333333-3333-4333-8333-333333333333' };
export const STORE_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
export const STORE_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

export function actorOf(kind: ActorKind, id: string, storeId: string, scopes: Iterable<Scope>): Actor {
  return { kind, id, storeId, scopes: new Set(scopes) };
}

/** The path of a scope's fixture route: `read_products` is GET /v1/stores/:storeId/products. */
export function scopeRoutePath(scope: Scope): string {
  return `/v1/stores/:storeId/${scope.replace(/^(read|write)_/u, '')}`;
}

export function scopeRouteMethod(scope: Scope): 'GET' | 'POST' {
  return scope.startsWith('read_') ? 'GET' : 'POST';
}

export function routeKey(route: Pick<DeclaredRoute, 'method' | 'path'>): string {
  return `${route.method} ${route.path}`;
}

function ranOnce(hits: string[], key: string): { ok: true } {
  hits.push(key);
  return { ok: true };
}

/** One route per scope, one with a resource id besides the store id, and one of each other access kind. */
function fixtureRoutes(hits: string[]): RoutePlugin {
  return (routes) => {
    for (const scope of SCOPES) {
      const path = scopeRoutePath(scope);
      const method = scopeRouteMethod(scope);
      routes.route(
        { method, path, access: { kind: 'store', scope, storeParam: 'storeId' } },
        () => ranOnce(hits, `${method} ${path}`),
      );
    }
    routes.get(
      '/v1/stores/:storeId/products/:productId',
      { kind: 'store', scope: 'read_products', storeParam: 'storeId' },
      () => ranOnce(hits, 'GET /v1/stores/:storeId/products/:productId'),
    );
    routes.get('/v1/health', { kind: 'public' }, () => ranOnce(hits, 'GET /v1/health'));
    routes.get('/v1/me', { kind: 'principal' }, ({ principal }) => ({ ...ranOnce(hits, 'GET /v1/me'), id: principal.id }));
    routes.get('/v1/admin/stats', { kind: 'platform_admin' }, () => ranOnce(hits, 'GET /v1/admin/stats'));
    routes.get('/api/config', { kind: 'public' }, () => ranOnce(hits, 'GET /api/config'));
    routes.get('/api/fixture-list', { kind: 'principal' }, () => ranOnce(hits, 'GET /api/fixture-list'));
  };
}

export interface Fixture {
  readonly server: HttpServer;
  readonly authenticator: FakeAuthenticator;
  readonly actors: FakeStoreActors;
  readonly audit: MemoryAudit;
  /** The keys of the routes whose handler ran, in order. */
  readonly hits: string[];
  routes(): readonly DeclaredRoute[];
  /** A bearer token for a principal. */
  login(principal: Principal): string;
  /** Makes `principal` the given actor in the actor's store, and returns its token. */
  join(principal: Principal, actor: Actor): string;
}

export interface FixtureOptions {
  readonly extra?: readonly RoutePlugin[];
  readonly server?: Partial<HttpServerOptions>;
  /** Leave out the fixture routes: only what `extra` declares. */
  readonly bare?: boolean;
  /** Runs before the server is ready: the one moment a content-type parser may still be added. */
  readonly prepare?: (app: HttpServer['app']) => void;
}

export async function createFixture(options: FixtureOptions = {}): Promise<Fixture> {
  const authenticator = new FakeAuthenticator();
  const actors = new FakeStoreActors();
  const audit = new MemoryAudit();
  const hits: string[] = [];
  const server = createHttpServer({
    authenticator,
    storeActors: actors,
    audit,
    messages: createMessageCatalog(KERNEL_MESSAGES),
    adminSessions: createAdminSessionGuard({ sessions: { find: () => Promise.resolve(undefined) }, hosts: FIXTURE_URLS, urls: FIXTURE_URLS }),
    ...options.server,
  });
  options.prepare?.(server.app);
  const plugins = [...(options.bare === true ? [] : [fixtureRoutes(hits), ...MODULE_ROUTE_PLUGINS]), ...(options.extra ?? [])];
  for (const plugin of plugins) await server.register(plugin);
  await server.ready();
  return {
    server,
    authenticator,
    actors,
    audit,
    hits,
    routes: () => server.routes(),
    login: (principal) => authenticator.issue(principal),
    join(principal, actor) {
      actors.grant(principal, actor);
      return authenticator.issue(principal);
    },
  };
}

/** The URL of a route: the store param takes `storeId`, every other param a fresh id. */
export function materialize(route: DeclaredRoute, storeId: string): string {
  const storeParam = route.access.kind === 'store' ? route.access.storeParam : undefined;
  return route.path.replaceAll(/:([A-Za-z0-9_]+)/gu, (_all, name: string) => (name === storeParam ? storeId : randomUUID()));
}
