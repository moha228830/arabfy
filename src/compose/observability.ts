// What the program tells the people who run it (spec 18.1): one line for every request, the measurements, and the
// internal door the measurements are read at. Built once in main.ts and handed to whoever reports something.
import type { FastifyInstance } from 'fastify';
import type { AppConfig } from '../config.ts';
import type { Clock } from '../kernel/clock.ts';
import type { Database } from '../kernel/db/index.ts';
import { buildServer } from '../kernel/http/build-server.ts';
import { combineTelemetry, type RequestRecord, type RequestTelemetry } from '../kernel/http/request-telemetry.ts';
import { createMetrics, type Metrics } from '../kernel/observability/metrics.ts';
import { createProviderCalls, type ProviderCalls } from '../kernel/providers/provider-calls.ts';
import { oldestOutboxAgeSeconds } from '../kernel/http/health.ts';
import { createPlatformReader } from '../modules/studio/infra/health/postgres-platform-reading.ts';
import { logLine } from './log.ts';

export interface Observability {
  readonly metrics: Metrics;
  /** Every call to an outside provider goes through it: its deadline, its breaker, its metric and its log line. */
  readonly providers: ProviderCalls;
  /** The request line and the request metrics, for every listener but the metrics door. */
  readonly telemetry: RequestTelemetry;
  /** The door `/metrics` is read at: a listener of its own, never one of the public two. */
  metricsServer(): FastifyInstance;
  /** Starts reading what needs the database (the oldest event, the platform's health): call once it exists. */
  readDatabase(db: Pick<Database, 'withPlatform'>, clock: Clock): void;
}

/** The one line a request writes. Ids, a template and numbers: no address, no query, no body, nothing a person typed. */
function requestLine(instance: string): RequestTelemetry {
  return {
    begin: () => undefined,
    end(record: RequestRecord) {
      logLine('request', {
        listener: record.listener,
        request_id: record.requestId,
        ...(record.storeId === undefined ? {} : { store_id: record.storeId }),
        route: record.route,
        method: record.method,
        status: record.status,
        duration_ms: Math.round(record.durationMs * 10) / 10,
        instance,
      });
    },
  };
}

export function composeObservability(config: Pick<AppConfig, 'instance' | 'studio'>): Observability {
  const metrics = createMetrics();
  return {
    metrics,
    providers: createProviderCalls({ metrics, log: logLine }),
    telemetry: combineTelemetry(requestLine(config.instance), metrics.requests),
    metricsServer() {
      const app = buildServer({ listener: 'metrics' });
      app.get('/metrics', async (_request, reply) => reply.header('content-type', metrics.contentType).header('cache-control', 'no-store').send(await metrics.render()));
      return app;
    },
    readDatabase(db, clock) {
      metrics.outboxAge(() => oldestOutboxAgeSeconds(db, clock).catch(() => undefined));
      metrics.platform(createPlatformReader({ db, clock, defaultDailyCapUsd: config.studio?.capsUsd.platformDaily }));
    },
  };
}
