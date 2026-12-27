// The one HTTP server every route lives in (spec 5, 15, 17). A module never
// touches Fastify: its http layer exports a RoutePlugin, and main.ts hands it to
// `register`, which gives it a RouteScope. Adding a route through the scope
// needs a declaration (method, path, who may call it), and a route added any
// other way is refused when it is registered. So the lists the generated tests
// walk (SEC-3, TEN-4, TEN-5, PLT-1, PLT-3, IDN-2) are the routes that exist.
//
//   server.register((routes) => {
//     routes.get('/v1/stores/:storeId/products',
//       { kind: 'store', scope: 'read_products', storeParam: 'storeId' },
//       ({ actor, request }) => listProducts(actor, parseInput(query, request.query)));
//   });
import type { FastifyInstance, FastifyReply, FastifyRequest, FastifyServerOptions } from 'fastify';
import { auditActorOf } from '../actor.ts';
import { AppError } from '../errors.ts';
import type { AdminSessionGuard } from './admin-session.ts';
import type { ApiKeyDeps } from './api-key-auth.ts';
import type { AuditLog } from './audit.ts';
import type { SessionAuthenticator, StoreActorResolver } from './auth.ts';
import { audited, authenticate, identities, type AuthDeps, type Identity } from './auth-hook.ts';
import { installErrorHandling, type NotFoundPageFor } from './error-handler.ts';
import { installIdempotency, type IdempotencyStore } from './idempotency.ts';
import { buildServer } from './build-server.ts';
import type { MessageCatalog } from './messages.ts';
import {
  RouteRegistry,
  type DeclaredRoute,
  type RouteAccess,
  type RouteDeclaration,
  type RouteMethod,
  type RouteOptions,
  type RoutePlugin,
  type RouteScope,
  type StoreCall,
  type StoreHandler,
} from './routes.ts';
import type { RequestTelemetry } from './request-telemetry.ts';
import { installSecurityHeaders } from './security-headers.ts';

export interface HttpServerOptions {
  readonly authenticator: SessionAuthenticator;
  readonly storeActors: StoreActorResolver;
  readonly audit: AuditLog;
  readonly messages: MessageCatalog;
  /** Needed only by routes declared with `credential: 'admin_cookie'`. */
  readonly adminSessions?: AdminSessionGuard;
  /** API keys and their limits (spec 18.12). */
  readonly apiKeys?: ApiKeyDeps;
  /** The largest body any route takes unless it declares its own limit. Default 1 MiB. */
  readonly bodyLimitBytes?: number;
  readonly logger?: FastifyServerOptions['logger'];
  /** The proxies whose X-Forwarded-For is believed (request.ip is then the client). Absent: nobody is, and request.ip is the connection. */
  readonly trustProxy?: readonly string[];
  /** The page an unmatched request is answered with, where there is one for it (the platform host's 404 page). */
  readonly notFoundPage?: NotFoundPageFor;
  /** Told of every request as it starts and ends (the request line, the metrics). */
  readonly telemetry?: RequestTelemetry;
  /** Keeps the answers of requests that carry an `Idempotency-Key` (SCL-16). Absent: the header is ignored. */
  readonly idempotency?: IdempotencyStore;
}

export interface HttpServer {
  /** For `inject` and `listen`. Adding a route to it directly is refused: use `register`. */
  readonly app: FastifyInstance;
  register(plugin: RoutePlugin): Promise<void>;
  /** Every declared route, in registration order. */
  routes(): readonly DeclaredRoute[];
  ready(): Promise<void>;
  close(): Promise<void>;
}

const DEFAULT_BODY_LIMIT = 1024 * 1024;
const SAFE_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS']);

function mustHave<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new AppError('internal', 'route.identity_missing', { details: { what } });
  return value;
}

/**
 * What a handler receives. The fields a route did not declare throw when read, so
 * a handler declared public that reaches for the actor fails loudly, never silently.
 */
function callOf(request: FastifyRequest, reply: FastifyReply, identity: Identity | undefined): StoreCall {
  return {
    request,
    reply,
    get principal() {
      return mustHave(identity?.principal, 'principal');
    },
    get actor() {
      return mustHave(identity?.actor, 'actor');
    },
  };
}

function auditOutcome(status: number): 'ok' | 'denied' | 'failed' {
  if (status < 400) return 'ok';
  return status === 403 ? 'denied' : 'failed';
}

export function createHttpServer(options: HttpServerOptions): HttpServer {
  const registry = new RouteRegistry();
  const app = buildServer({
    listener: 'app',
    logger: options.logger,
    bodyLimitBytes: options.bodyLimitBytes ?? DEFAULT_BODY_LIMIT,
    exposeHeadRoutes: false,
    ...(options.trustProxy === undefined ? {} : { trustProxy: options.trustProxy }),
    ...(options.telemetry === undefined ? {} : { telemetry: options.telemetry }),
  });

  // The guard of the rule: a route the registry does not know is not allowed to exist.
  app.addHook('onRoute', (routeOptions) => {
    const methods = Array.isArray(routeOptions.method) ? routeOptions.method : [routeOptions.method];
    for (const method of methods) {
      if (!registry.has(method, routeOptions.url)) {
        throw new Error(`route ${method} ${routeOptions.url} has no declaration: add it through server.register (who may call it, and for a store route its store param)`);
      }
    }
  });
  installSecurityHeaders(app);
  installErrorHandling(app, options.messages, options.notFoundPage);

  const auth: AuthDeps = {
    authenticator: options.authenticator,
    storeActors: options.storeActors,
    audit: options.audit,
    adminSessions: options.adminSessions,
    apiKeys: options.apiKeys,
    warn: (request, event, error) => request.log.error({ err: error, requestId: request.id }, event),
  };

  if (options.idempotency !== undefined) {
    installIdempotency(app, { store: options.idempotency, warn: auth.warn });
  }

  // Every write by someone who signed in leaves a line naming who (PLT-2); a key's reads leave one too (spec 18.12, KEY-8).
  // Refusals the auth step logged are not repeated.
  app.addHook('onResponse', async (request, reply) => {
    const identity = identities.get(request);
    if (identity === undefined || audited.has(request)) return;
    if (SAFE_METHODS.has(request.method) && identity.actor?.kind !== 'api_key') return;
    const who = identity.actor ?? identity.principal;
    if (who === undefined) return;
    try {
      await options.audit.append({
        ...auditActorOf(who),
        ...(identity.actor === undefined ? {} : { storeId: identity.actor.storeId }),
        action: identity.route.key,
        outcome: auditOutcome(reply.statusCode),
        status: reply.statusCode,
        requestId: request.id,
      });
    } catch (error) {
      request.log.error({ err: error, requestId: request.id }, 'audit.append_failed');
    }
  });

  function add(declaration: RouteDeclaration, handler: StoreHandler): void {
    const route = registry.declare(declaration);
    app.route({
      method: route.method,
      url: route.path,
      ...(route.bodyLimit === undefined ? {} : { bodyLimit: route.bodyLimit }),
      // Before the body is read: nobody unauthenticated makes the server parse anything.
      onRequest: async (request, reply) => {
        await authenticate(request, reply, route, auth);
      },
      handler: async (request, reply) => {
        const result: unknown = await handler(callOf(request, reply, identities.get(request)));
        if (reply.sent) return reply;
        if (result === undefined) return reply.code(204).send();
        return result;
      },
    });
  }

  const verb =
    (method: RouteMethod) =>
    (path: string, access: RouteAccess, handler: StoreHandler, routeOptions?: RouteOptions): void =>
      add({ method, path, access, ...(routeOptions?.bodyLimit === undefined ? {} : { bodyLimit: routeOptions.bodyLimit }) }, handler);

  const scope: RouteScope = {
    route: add,
    get: verb('GET'),
    post: verb('POST'),
    put: verb('PUT'),
    patch: verb('PATCH'),
    delete: verb('DELETE'),
  };

  return {
    app,
    async register(plugin) {
      await plugin(scope);
    },
    routes: () => registry.list(),
    ready: async () => {
      await app.ready();
    },
    close: () => app.close(),
  };
}
