// The program's measurements (spec 18.1, OBS-2), in one Prometheus registry that belongs to this object, not to the process:
// two programs in one test never share a count. Nothing here names a store: a label with a store in it is a series per
// store, which is a bill that grows with the customers. The store is in the request line only.
//
// Callers see typed methods, never a metric: `requests` is the server's telemetry, `pools` is what the database reports,
// `pageCache`, `jobRun` and `providerCall` are called where those things happen, `outboxAge` is read when scraped.
import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from 'prom-client';
import { systemClock, type Clock } from '../clock.ts';
import type { PoolObserver, PoolStats } from '../db/pool-observer.ts';
import type { RequestRecord, RequestTelemetry } from '../http/request-telemetry.ts';

/** Seconds: from a page served in a few milliseconds to a model call that takes a minute. */
const DURATION_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60];
/** Seconds waiting for a database connection: nearly always nothing, and a second is already an outage. */
const POOL_WAIT_BUCKETS = [0.001, 0.005, 0.025, 0.1, 0.5, 1, 2, 5];

export interface ProviderCall {
  readonly provider: string;
  readonly outcome: 'ok' | 'error' | 'timeout' | 'circuit_open';
  readonly seconds: number;
}

/** What the database says about the platform, read when a scrape asks (spec 18: build success, builds, the day's cost). */
export interface PlatformReading {
  /** Share of the newest real build jobs that succeeded, 0 to 1; undefined while too few jobs say nothing. */
  readonly buildSuccessRatio: number | undefined;
  readonly buildJobsByState: Readonly<Record<string, number>>;
  readonly aiSpendTodayUsd: number;
  /** The daily cut-off in force: the figure the breaker opens at. */
  readonly aiDailyCapUsd: number;
}

/** A scrape reads several gauges one after another; one reading of the database serves them all. */
const READING_TTL_MS = 2000;

export interface Metrics {
  /** The server's report of each request: the duration histogram and the requests in flight. */
  readonly requests: RequestTelemetry;
  readonly pools: PoolObserver;
  readonly pageCache: (result: 'hit' | 'miss') => void;
  /** How a run ended, and how often the job should run (seconds): a job whose last success is older than three intervals is stalled. */
  readonly jobRun: (job: string, result: 'ok' | 'failed', intervalSeconds: number) => void;
  /** A store day whose report aggregates differ from the raw tables (spec 18.10, the daily check). */
  readonly reportsMismatch: () => void;
  /** For whoever calls a provider (spec 18.1: no call without a timeout and a breaker). */
  readonly providerCall: (call: ProviderCall) => void;
  /** The age in seconds of the oldest event not yet delivered, read when a scrape asks; absent while it cannot be read. */
  readonly outboxAge: (read: () => Promise<number | undefined>) => void;
  /** Starts reading the platform's health from the database when a scrape asks; absent while it cannot be read. */
  readonly platform: (read: () => Promise<PlatformReading | undefined>) => void;
  readonly render: () => Promise<string>;
  readonly contentType: string;
}

/** `200` → `2xx`: a label of five values, not of sixty. */
export function statusClass(status: number): string {
  return `${String(Math.floor(status / 100))}xx`;
}

function requestMetrics(registry: Registry): RequestTelemetry {
  const duration = new Histogram({
    name: 'http_request_duration_seconds',
    help: 'Time to answer a request, by listener, route template, method and status class.',
    labelNames: ['listener', 'route', 'method', 'status_class'],
    buckets: DURATION_BUCKETS,
    registers: [registry],
  });
  const inFlight = new Gauge({ name: 'http_requests_in_flight', help: 'Requests taken and not yet answered.', labelNames: ['listener'], registers: [registry] });
  return {
    begin: (listener) => inFlight.inc({ listener }),
    end(record: RequestRecord) {
      inFlight.dec({ listener: record.listener });
      duration.observe({ listener: record.listener, route: record.route, method: record.method, status_class: statusClass(record.status) }, record.durationMs / 1000);
    },
  };
}

function poolMetrics(registry: Registry): PoolObserver {
  const readers = new Map<string, () => PoolStats>();
  const gauge = (name: string, help: string, pick: (stats: PoolStats) => number): void => {
    registry.registerMetric(
      new Gauge({
        name,
        help,
        labelNames: ['role'],
        registers: [],
        collect() {
          this.reset();
          for (const [role, stats] of readers) this.set({ role }, pick(stats()));
        },
      }),
    );
  };
  gauge('db_pool_connections', 'Connections the pool holds, in use or idle.', (s) => s.total);
  gauge('db_pool_idle_connections', 'Connections the pool holds that nobody is using.', (s) => s.idle);
  gauge('db_pool_waiting_requests', 'Callers waiting for a connection.', (s) => s.waiting);
  const wait = new Histogram({
    name: 'db_pool_acquire_wait_seconds',
    help: 'Time a caller waited for a database connection, by role.',
    labelNames: ['role'],
    buckets: POOL_WAIT_BUCKETS,
    registers: [registry],
  });
  return {
    pool: (role, stats) => void readers.set(role, stats),
    acquired: (role, waitedSeconds) => wait.observe({ role }, waitedSeconds),
  };
}

/** The oldest-event gauge, read from the database when scraped: the returned function says how to read it. */
function outboxMetric(registry: Registry): Metrics['outboxAge'] {
  let read: (() => Promise<number | undefined>) | undefined;
  registry.registerMetric(
    new Gauge({
      name: 'outbox_oldest_event_age_seconds',
      help: 'Age of the oldest event not yet delivered; 0 when none waits. NaN while it cannot be read.',
      registers: [],
      async collect() {
        this.set((await read?.()) ?? Number.NaN);
      },
    }),
  );
  return (reader) => void (read = reader);
}

/** The jobs' last success and rhythm: the two numbers `time() - last > 3 * interval` needs. */
function jobMetrics(registry: Registry, clock: Clock): Metrics['jobRun'] {
  const runs = new Counter({ name: 'job_runs_total', help: 'Background job runs, by job and result.', labelNames: ['job', 'result'], registers: [registry] });
  const lastSuccess = new Gauge({ name: 'job_last_success_timestamp_seconds', help: 'When the job last ran to the end on this process, in Unix seconds.', labelNames: ['job'], registers: [registry] });
  const interval = new Gauge({ name: 'job_interval_seconds', help: 'How often the job is meant to run.', labelNames: ['job'], registers: [registry] });
  return (job, result, intervalSeconds) => {
    runs.inc({ job, result });
    interval.set({ job }, intervalSeconds);
    if (result === 'ok') lastSuccess.set({ job }, Math.floor(clock.now().getTime() / 1000));
  };
}

/** Build success, builds by state and the day's AI cost, read from the database at scrape time (NaN while it cannot be). */
function platformMetrics(registry: Registry, clock: Clock): Metrics['platform'] {
  let read: (() => Promise<PlatformReading | undefined>) | undefined;
  let cached: { readonly at: number; readonly reading: Promise<PlatformReading | undefined> } | undefined;
  const current = (): Promise<PlatformReading | undefined> => {
    const now = clock.now().getTime();
    if (cached === undefined || now - cached.at > READING_TTL_MS) cached = { at: now, reading: (read?.() ?? Promise.resolve(undefined)).catch(() => undefined) };
    return cached.reading;
  };
  const gauge = (name: string, help: string, pick: (reading: PlatformReading) => number): void => {
    registry.registerMetric(
      new Gauge({
        name,
        help,
        registers: [],
        async collect() {
          const reading = await current();
          this.set(reading === undefined ? Number.NaN : pick(reading));
        },
      }),
    );
  };
  gauge('build_success_ratio', 'Share of the newest real build jobs that succeeded, 0 to 1. NaN while too few jobs say nothing.', (r) => r.buildSuccessRatio ?? Number.NaN);
  gauge('ai_spend_today_usd', "The day's AI cost so far, in US dollars (UTC day).", (r) => r.aiSpendTodayUsd);
  gauge('ai_daily_cap_usd', 'The daily AI cut-off in force: the breaker opens here.', (r) => r.aiDailyCapUsd);
  registry.registerMetric(
    new Gauge({
      name: 'build_jobs_by_state',
      help: 'Build jobs, by state.',
      labelNames: ['state'],
      registers: [],
      async collect() {
        this.reset();
        const reading = await current();
        for (const [state, count] of Object.entries(reading?.buildJobsByState ?? {})) this.set({ state }, count);
      },
    }),
  );
  return (reader) => void (read = reader);
}

export function createMetrics(clock: Clock = systemClock): Metrics {
  const registry = new Registry();
  // Includes `nodejs_eventloop_lag_seconds` (and its mean, p50, p90, p99 and max): a blocked loop is every request slow.
  collectDefaultMetrics({ register: registry });
  const cache = new Counter({ name: 'storefront_page_cache_total', help: 'Store pages asked of the page cache, by whether it had them.', labelNames: ['result'], registers: [registry] });
  const providerCalls = new Counter({ name: 'provider_calls_total', help: 'Calls to outside providers, by provider and outcome.', labelNames: ['provider', 'outcome'], registers: [registry] });
  const providerSeconds = new Histogram({ name: 'provider_call_duration_seconds', help: 'Time a call to an outside provider took.', labelNames: ['provider'], buckets: DURATION_BUCKETS, registers: [registry] });
  const mismatches = new Counter({ name: 'reports_aggregate_mismatch_total', help: 'Store days whose report aggregates differ from the raw tables.', registers: [registry] });
  const readOutboxAge = outboxMetric(registry);
  return {
    requests: requestMetrics(registry),
    pools: poolMetrics(registry),
    pageCache: (result) => cache.inc({ result }),
    jobRun: jobMetrics(registry, clock),
    reportsMismatch: () => mismatches.inc(),
    providerCall(call) {
      providerCalls.inc({ provider: call.provider, outcome: call.outcome });
      providerSeconds.observe({ provider: call.provider }, call.seconds);
    },
    outboxAge: readOutboxAge,
    platform: platformMetrics(registry, clock),
    render: () => registry.metrics(),
    contentType: registry.contentType,
  };
}
