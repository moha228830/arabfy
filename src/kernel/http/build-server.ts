// The one place a Fastify server is built (spec 18.1, OBS-1). Every listener of the program (the app, the storefront, the
// doors of the studio, the platform's pages) comes from here, so every one of them has the same request id, the same
// `x-request-id` on its answers and the same report of each request to whoever watches. tools/gates/server-builder.gate.ts
// fails the build on a `Fastify(` call anywhere else.
import { randomUUID } from 'node:crypto';
import Fastify, { LogController, type FastifyInstance, type FastifyReply, type FastifyRequest, type FastifyServerOptions } from 'fastify';
import { runInRequestScope } from '../request-scope.ts';
import { redactingLogger } from './log-options.ts';
import { acceptableRequestId } from './security-headers.ts';
import { CLIENT_CLOSED_STATUS, UNMATCHED_ROUTE, type RequestTelemetry } from './request-telemetry.ts';

export interface ServerBuild {
  /** The listener's name in the request line and the metrics. */
  readonly listener: string;
  readonly logger?: FastifyServerOptions['logger'];
  readonly bodyLimitBytes?: number;
  /** The proxies whose X-Forwarded-For is believed. Absent: nobody is, and `request.ip` is the connection. */
  readonly trustProxy?: readonly string[];
  /** Told of every request as it starts and ends. Absent: the listener is not watched (the metrics door, which would watch itself). */
  readonly telemetry?: RequestTelemetry;
  /** Fastify adds a HEAD route for each GET unless this is false. */
  readonly exposeHeadRoutes?: boolean;
}

/** Tells the telemetry when this request starts and, once it is over (answered or abandoned), how it went. */
function report(listener: string, telemetry: RequestTelemetry, request: FastifyRequest, reply: FastifyReply, done: () => void): void {
  const started = performance.now();
  telemetry.begin(listener);
  // The scope is entered here so everything the request runs in (the handler, its queries) can say which store it is for.
  const scope = runInRequestScope(done, request.id);
  // `close` comes once per request, answered or abandoned: the one place a request is certainly over.
  reply.raw.once('close', () =>
    telemetry.end({
      listener,
      requestId: request.id,
      ...(scope.storeId === undefined ? {} : { storeId: scope.storeId }),
      route: request.routeOptions.url ?? UNMATCHED_ROUTE,
      method: request.method,
      status: reply.raw.writableFinished ? reply.statusCode : CLIENT_CLOSED_STATUS,
      durationMs: performance.now() - started,
    }),
  );
}

export function buildServer(build: ServerBuild): FastifyInstance {
  const app = Fastify({
    logger: redactingLogger(build.logger),
    ...(build.bodyLimitBytes === undefined ? {} : { bodyLimit: build.bodyLimitBytes }),
    requestIdHeader: false,
    genReqId: (req) => acceptableRequestId(req.headers['x-request-id']) ?? randomUUID(),
    // The request line below is the one line a request writes: the logger's own start and end lines would make three.
    logController: new LogController({ disableRequestLogging: true }),
    ...(build.exposeHeadRoutes === undefined ? {} : { exposeHeadRoutes: build.exposeHeadRoutes }),
    // Fastify takes a list as the exact proxies to believe; absent it is false.
    trustProxy: build.trustProxy === undefined ? false : [...build.trustProxy],
  });
  app.addHook('onRequest', (request, reply, done) => {
    reply.header('x-request-id', request.id);
    if (build.telemetry === undefined) done();
    else report(build.listener, build.telemetry, request, reply, done);
  });
  return app;
}
