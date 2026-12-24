// OBS-2 (spec 18.1): /metrics is on an internal port only, never on the two public listeners, and carries the request
// durations by route template, the requests in flight, the connection pools by role, the page cache's hits and misses,
// the oldest event's age, the jobs, the provider calls and the event loop's lag. No store appears in any name or label.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.ts';
import { isWildcardAddress } from '../../src/kernel/http/binding.ts';
import { createFixedClock } from '../../src/kernel/clock.ts';
import { createMetrics, statusClass, type PlatformReading } from '../../src/kernel/observability/metrics.ts';
import { startApplication, type Application } from '../../src/main.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';
import { startHarness, storeHost, type Harness } from '../themes/storefront-kit.ts';

const PORTS = { APP_PORT: '0', STOREFRONT_PORT: '0', METRICS_PORT: '0' };
const STORE = '7a1f0c52-3d0e-4b57-9a54-6f1d2b8c9e10';
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/u;

let td: TestDatabase;
const SAVED_DATABASE = process.env['PGDATABASE'];
// The program starts on a copy of the migrated database, as the other tests of the running program do.
beforeAll(async () => {
  td = await createTestDatabase();
  process.env['PGDATABASE'] = td.name;
});
afterAll(async () => {
  if (SAVED_DATABASE === undefined) delete process.env['PGDATABASE'];
  else process.env['PGDATABASE'] = SAVED_DATABASE;
  await td.drop();
});

let running: Application | undefined;
afterEach(async () => {
  await running?.stop();
  running = undefined;
});

function portOf(app: Application, name: string): number {
  const port = app.listeners.addresses().find((a) => a.name === name)?.port;
  if (port === undefined) throw new Error(`no listener ${name}`);
  return port;
}

async function scrape(app: Application): Promise<string> {
  const res = await fetch(`http://127.0.0.1:${String(portOf(app, 'metrics'))}/metrics`);
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toContain('text/plain');
  return res.text();
}

describe('OBS-2: the metrics door', () => {
  it('is a listener of its own, internal, and exists only when METRICS_PORT is set', async () => {
    running = await startApplication(loadConfig({ APP_PORT: '0', STOREFRONT_PORT: '0' }));
    expect(running.listeners.addresses().map((a) => a.name)).not.toContain('metrics');
    await running.stop();
    running = await startApplication(loadConfig(PORTS));
    const metrics = running.listeners.addresses().find((a) => a.name === 'metrics');
    expect(metrics?.address).toBe('127.0.0.1');
    expect(isWildcardAddress(metrics?.address ?? '')).toBe(false);
  }, 60_000);

  it('is not answered on the app listener or the storefront listener', async () => {
    running = await startApplication(loadConfig(PORTS));
    for (const name of ['app', 'storefront']) {
      const res = await fetch(`http://127.0.0.1:${String(portOf(running, name))}/metrics`);
      expect(res.status, name).toBe(404);
      expect(await res.text(), name).not.toContain('http_request_duration_seconds');
    }
  }, 60_000);

  it('refuses to share a port with a public listener', () => {
    expect(() => loadConfig({ APP_PORT: '8080', STOREFRONT_PORT: '8081', METRICS_PORT: '8080' })).toThrow(/two listeners on port 8080/u);
  });

  it('measures request time by listener, route template, method and status class, and the requests in flight', async () => {
    running = await startApplication(loadConfig(PORTS));
    await (await fetch(`http://127.0.0.1:${String(portOf(running, 'app'))}/v1/health`)).text();
    await (await fetch(`http://127.0.0.1:${String(portOf(running, 'app'))}/v1/stores/${STORE}/profile`)).text();
    await (await fetch(`http://127.0.0.1:${String(portOf(running, 'storefront'))}/products/oud`)).text();
    await new Promise((resolve) => setTimeout(resolve, 100));
    const text = await scrape(running);
    expect(text).toContain('http_request_duration_seconds_count{listener="app",route="/v1/health",method="GET",status_class="2xx"} 1');
    expect(text).toMatch(/http_request_duration_seconds_count\{listener="app",route="\/v1\/stores\/:storeId\/profile",method="GET",status_class="4xx"\} 1/u);
    expect(text).toMatch(/http_request_duration_seconds_count\{listener="storefront",route="[^"]+",method="GET",status_class="[0-9]xx"\} 1/u);
    expect(text).toMatch(/http_request_duration_seconds_bucket\{le="0\.1",listener="app"/u);
    expect(text).toContain('http_requests_in_flight{listener="app"} 0');
    // The door that serves the numbers does not count itself.
    expect(text).not.toContain('listener="metrics"');
  }, 60_000);

  it('has the pool size and wait, the oldest event, the jobs and the event loop', async () => {
    running = await startApplication(loadConfig(PORTS), { background: { dispatchMs: 50 } });
    // The outbox dispatcher and the scrape's own reading of the oldest event use the platform role's pool.
    await (await fetch(`http://127.0.0.1:${String(portOf(running, 'storefront'))}/`, { headers: { host: 'nobody.stores.localhost' } })).text();
    await new Promise((resolve) => setTimeout(resolve, 300));
    const text = await scrape(running);
    for (const role of ['arabfy_platform']) {
      expect(text).toMatch(new RegExp(`db_pool_connections\\{role="${role}"\\} \\d+`, 'u'));
      expect(text).toMatch(new RegExp(`db_pool_idle_connections\\{role="${role}"\\} \\d+`, 'u'));
      expect(text).toMatch(new RegExp(`db_pool_waiting_requests\\{role="${role}"\\} \\d+`, 'u'));
      expect(text).toMatch(new RegExp(`db_pool_acquire_wait_seconds_count\\{role="${role}"\\} [1-9]`, 'u'));
    }
    expect(text).toMatch(/^outbox_oldest_event_age_seconds \d/mu);
    expect(text).toMatch(/job_runs_total\{job="outbox",result="ok"\} [1-9]/u);
    expect(text).toMatch(/^nodejs_eventloop_lag_seconds \d/mu);
  }, 60_000);

  it('names no store anywhere: not in a metric name, not in a label, not in a value', async () => {
    running = await startApplication(loadConfig(PORTS));
    const app = portOf(running, 'app');
    await (await fetch(`http://127.0.0.1:${String(app)}/v1/stores/${STORE}/profile?x=1`)).text();
    await (await fetch(`http://127.0.0.1:${String(app)}/v1/stores/${STORE}/orders`, { method: 'POST' })).text();
    await (await fetch(`http://127.0.0.1:${String(portOf(running, 'storefront'))}/products/oud`, { headers: { host: 'oud-shop.stores.localhost' } })).text();
    await new Promise((resolve) => setTimeout(resolve, 100));
    const text = await scrape(running);
    expect(text).not.toMatch(UUID);
    expect(text).not.toContain('oud-shop');
    expect(text).not.toMatch(/store_id|storeid=|\bstore=/iu);
  }, 60_000);
});

describe('OBS-2: the measurements other code reports', () => {
  it('counts job runs, provider calls and their time by name and result', async () => {
    const metrics = createMetrics();
    metrics.jobRun('retention', 'ok', 86_400);
    metrics.jobRun('retention', 'failed', 86_400);
    metrics.providerCall({ provider: 'openrouter', outcome: 'timeout', seconds: 5.2 });
    metrics.providerCall({ provider: 'openrouter', outcome: 'ok', seconds: 0.4 });
    const text = await metrics.render();
    expect(text).toContain('job_runs_total{job="retention",result="ok"} 1');
    expect(text).toContain('job_runs_total{job="retention",result="failed"} 1');
    expect(text).toContain('provider_calls_total{provider="openrouter",outcome="timeout"} 1');
    expect(text).toContain('provider_call_duration_seconds_count{provider="openrouter"} 2');
  });

  it('reads the pools when asked, so the numbers are the pool as it is now', async () => {
    const metrics = createMetrics();
    let waiting = 3;
    metrics.pools.pool('arabfy_app', () => ({ total: 10, idle: 2, waiting }));
    expect(await metrics.render()).toContain('db_pool_waiting_requests{role="arabfy_app"} 3');
    waiting = 0;
    expect(await metrics.render()).toContain('db_pool_waiting_requests{role="arabfy_app"} 0');
    metrics.pools.acquired('arabfy_app', 0.03);
    expect(await metrics.render()).toContain('db_pool_acquire_wait_seconds_count{role="arabfy_app"} 1');
  });

  it('reads the oldest event when asked, and says NaN, not 0, while it cannot be read', async () => {
    const metrics = createMetrics();
    let age: number | undefined = 42;
    metrics.outboxAge(() => Promise.resolve(age));
    expect(await metrics.render()).toMatch(/^outbox_oldest_event_age_seconds 42$/mu);
    age = undefined;
    expect(await metrics.render()).toMatch(/^outbox_oldest_event_age_seconds NaN$/imu);
  });

  it('tells when each job last succeeded and how often it should run, so a stalled job can be alerted on (OBS-4)', async () => {
    const clock = createFixedClock('2031-06-01T12:00:00Z');
    const metrics = createMetrics(clock);
    metrics.jobRun('outbox', 'ok', 2);
    clock.advance(60_000);
    metrics.jobRun('outbox', 'failed', 2);
    const text = await metrics.render();
    expect(text).toContain('job_last_success_timestamp_seconds{job="outbox"} 1938081600');
    expect(text).toContain('job_interval_seconds{job="outbox"} 2');
  });

  it('reads the platform health when asked: build success, builds by state and the day\'s AI spend against its cut-off', async () => {
    const clock = createFixedClock('2031-06-01T12:00:00Z');
    const metrics = createMetrics(clock);
    let reading: PlatformReading | undefined = { buildSuccessRatio: 0.93, buildJobsByState: { succeeded: 40, timed_out: 2 }, aiSpendTodayUsd: 812.5, aiDailyCapUsd: 1000 };
    metrics.platform(() => Promise.resolve(reading));
    const text = await metrics.render();
    expect(text).toMatch(/^build_success_ratio 0\.93$/mu);
    expect(text).toContain('build_jobs_by_state{state="timed_out"} 2');
    expect(text).toMatch(/^ai_spend_today_usd 812\.5$/mu);
    expect(text).toMatch(/^ai_daily_cap_usd 1000$/mu);
    reading = undefined;
    clock.advance(3000);
    expect(await metrics.render()).toMatch(/^build_success_ratio NaN$/imu);
  });

  it('says NaN for the build success ratio while too few jobs say nothing', async () => {
    const metrics = createMetrics();
    metrics.platform(() => Promise.resolve({ buildSuccessRatio: undefined, buildJobsByState: {}, aiSpendTodayUsd: 0, aiDailyCapUsd: 1000 }));
    expect(await metrics.render()).toMatch(/^build_success_ratio NaN$/imu);
  });

  it('keeps one registry per object: two programs in one process never share a count', async () => {
    const [a, b] = [createMetrics(), createMetrics()];
    a.pageCache('hit');
    expect(await b.render()).not.toContain('storefront_page_cache_total{result="hit"}');
  });

  it('groups statuses by class', () => {
    expect([200, 204, 304, 404, 499, 503].map(statusClass)).toEqual(['2xx', '2xx', '3xx', '4xx', '4xx', '5xx']);
  });
});

describe('OBS-2: the page cache hit rate', () => {
  const metrics = createMetrics();
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness({ pageCacheBytes: 4 * 1024 * 1024, onPageCache: metrics.pageCache });
    await h.seedLiveStore('metric-shop');
  });
  afterAll(async () => {
    await h.close();
  });

  it('counts a miss for the first request of a page and a hit for the second', async () => {
    const host = storeHost('metric-shop');
    expect((await h.get(host, '/')).statusCode).toBe(200);
    expect(await metrics.render()).toContain('storefront_page_cache_total{result="miss"} 1');
    expect((await h.get(host, '/')).statusCode).toBe(200);
    const text = await metrics.render();
    expect(text).toContain('storefront_page_cache_total{result="hit"} 1');
    expect(text).toContain('storefront_page_cache_total{result="miss"} 1');
  }, 60_000);
});

