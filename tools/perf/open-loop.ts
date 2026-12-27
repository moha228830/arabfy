// An open-loop load generator (spec 16): requests leave at a fixed rate whether
// or not earlier ones came back, and each latency is measured from the moment
// the request was MEANT to leave, not from when it was actually sent. A server
// that stalls therefore shows the queue it caused instead of hiding it
// (coordinated omission). The generator is meant to run in its own process.
import http from 'node:http';

export interface Target {
  readonly host: string;
  readonly port: number;
  /** When given, request n goes to `ports[n % ports.length]` (client-side balancing across instances) and `port` is ignored. */
  readonly ports?: readonly number[];
  /** The Host header: which store is asked. */
  readonly hostHeader: string;
  readonly paths: (n: number) => { readonly kind: string; readonly path: string; readonly method?: string; readonly body?: string; readonly headers?: Readonly<Record<string, string>> };
}

export interface Sample {
  readonly kind: string;
  readonly ms: number;
  /** 0 when the request failed before any response. */
  readonly status: number;
  readonly retryAfter: boolean;
}

export interface StepOptions {
  readonly rate: number;
  readonly seconds: number;
  /** Requests that run but are not counted (code loading, caches). */
  readonly warmUpSeconds: number;
  /** A request unanswered after this long is an error. */
  readonly timeoutMs: number;
}

export interface Percentiles {
  readonly n: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly p99Ms: number;
  readonly maxMs: number;
}

export interface StepResult {
  readonly rate: number;
  readonly seconds: number;
  readonly sent: number;
  readonly achievedRps: number;
  readonly errors: number;
  readonly statuses: Readonly<Record<string, number>>;
  readonly all: Percentiles;
  readonly byKind: Readonly<Record<string, Percentiles>>;
  /** Intended-to-actual send lag of the generator itself: a high figure means the generator, not the server, is the limit. */
  readonly generatorLagMaxMs: number;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] ?? 0;
}

const round1 = (value: number): number => Math.round(value * 10) / 10;

export function summarise(samples: readonly Sample[]): Percentiles {
  const sorted = samples.map((s) => s.ms).toSorted((a, b) => a - b);
  return {
    n: sorted.length,
    p50Ms: round1(percentile(sorted, 50)),
    p95Ms: round1(percentile(sorted, 95)),
    p99Ms: round1(percentile(sorted, 99)),
    maxMs: round1(sorted.at(-1) ?? 0),
  };
}

/** The port request n is sent to: round-robin over `ports` when given. */
export function pickPort(target: Pick<Target, 'port' | 'ports'>, n: number): number {
  const { ports } = target;
  return ports === undefined || ports.length === 0 ? target.port : (ports[n % ports.length] ?? target.port);
}

function fire(agent: http.Agent, target: Target, n: number, intendedAt: number, timeoutMs: number): Promise<Sample> {
  const { kind, path, method, body, headers } = target.paths(n);
  return new Promise((resolve) => {
    let done = false;
    const finish = (status: number, retryAfter: boolean): void => {
      if (done) return;
      done = true;
      resolve({ kind, ms: performance.now() - intendedAt, status, retryAfter });
    };
    const req = http.request(
      { agent, host: target.host, port: pickPort(target, n), path, method: method ?? 'GET', headers: { host: target.hostHeader, ...headers }, timeout: timeoutMs },
      (res) => {
        const retryAfter = res.headers['retry-after'] !== undefined;
        res.resume();
        res.on('end', () => finish(res.statusCode ?? 0, retryAfter));
        res.on('error', () => finish(0, false));
      },
    );
    req.on('timeout', () => req.destroy());
    req.on('error', () => finish(0, false));
    req.end(body);
  });
}

/** Sends at `rate` per second for `seconds`, then waits for every answer. Latency is from the intended send time. */
async function run(agent: http.Agent, target: Target, rate: number, seconds: number, timeoutMs: number, firstN: number): Promise<{ samples: Sample[]; lagMaxMs: number; sent: number }> {
  const total = Math.round(rate * seconds);
  const intervalMs = 1000 / rate;
  const pending: Promise<Sample>[] = [];
  const start = performance.now();
  let lagMaxMs = 0;
  for (let i = 0; i < total; i += 1) {
    const intendedAt = start + i * intervalMs;
    // Never early: a request sent before its time would show a latency below the true one (even below zero).
    // A timer that fires late is fine, since the lateness is counted from the intended time.
    for (let wait = intendedAt - performance.now(); wait > 0; wait = intendedAt - performance.now()) await sleep(wait);
    lagMaxMs = Math.max(lagMaxMs, performance.now() - intendedAt);
    pending.push(fire(agent, target, firstN + i, intendedAt, timeoutMs));
  }
  return { samples: await Promise.all(pending), lagMaxMs, sent: total };
}

export async function runStep(target: Target, options: StepOptions): Promise<StepResult> {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 2000 });
  try {
    let n = 0;
    if (options.warmUpSeconds > 0) {
      // Half the rate: enough to load the theme in every worker without queueing.
      const warm = await run(agent, target, Math.max(1, options.rate / 2), options.warmUpSeconds, options.timeoutMs, 0);
      n = warm.sent;
    }
    const began = performance.now();
    const { samples, lagMaxMs, sent } = await run(agent, target, options.rate, options.seconds, options.timeoutMs, n);
    const elapsed = (performance.now() - began) / 1000;
    const good = samples.filter((s) => s.status === 200);
    const statuses: Record<string, number> = {};
    for (const s of samples) statuses[String(s.status)] = (statuses[String(s.status)] ?? 0) + 1;
    const kinds = [...new Set(samples.map((s) => s.kind))].toSorted();
    return {
      rate: options.rate,
      seconds: options.seconds,
      sent,
      achievedRps: round1(sent / Math.max(elapsed, options.seconds)),
      errors: samples.length - good.length,
      statuses,
      // Percentiles over every request that was sent: a failure is slow or absent, never skipped.
      all: summarise(samples),
      byKind: Object.fromEntries(kinds.map((kind) => [kind, summarise(samples.filter((s) => s.kind === kind))])),
      generatorLagMaxMs: round1(lagMaxMs),
    };
  } finally {
    agent.destroy();
  }
}

export { sleep };
