// Open-loop flows for the m8 load test (spec 16): the same fixed-rate arrival as open-loop.ts, but each arrival is a
// whole scenario of several requests (add to cart, start the checkout, place the order), and every request of it is
// timed on its own and reported under its own name. Requests carry any Host header, which `fetch` cannot do.
import http from 'node:http';
import { summarise, type Percentiles, type Sample } from './open-loop.ts';

export interface Reply {
  readonly status: number;
  readonly headers: http.IncomingHttpHeaders;
  readonly body: string;
}

export interface Call {
  readonly host: string;
  readonly port: number;
  readonly hostHeader: string;
  readonly method: 'GET' | 'POST';
  readonly path: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
}

export interface Timed {
  readonly reply: Reply;
  readonly ms: number;
}

/** One request on a shared keep-alive agent. A request that fails before any answer is status 0. */
export function send(agent: http.Agent, call: Call, timeoutMs: number): Promise<Timed> {
  return new Promise((resolve) => {
    const began = performance.now();
    let done = false;
    const finish = (reply: Reply): void => {
      if (done) return;
      done = true;
      resolve({ reply, ms: performance.now() - began });
    };
    const headers: Record<string, string> = { host: call.hostHeader, ...call.headers };
    if (call.body !== undefined) headers['content-length'] = String(Buffer.byteLength(call.body));
    const req = http.request({ agent, host: call.host, port: call.port, path: call.path, method: call.method, headers, timeout: timeoutMs }, (res) => {
      const parts: Buffer[] = [];
      res.on('data', (chunk: Buffer) => parts.push(chunk));
      res.on('end', () => finish({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(parts).toString('utf8') }));
      res.on('error', () => finish({ status: 0, headers: {}, body: '' }));
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => finish({ status: 0, headers: {}, body: '' }));
    req.end(call.body);
  });
}

/** What a flow records: one sample per request, under the name of the step. A step is good when `ok` says so. */
export interface Recorder {
  record(kind: string, timed: Timed, ok: (status: number) => boolean): void;
}

export interface FlowReport {
  readonly name: string;
  readonly rate: number;
  readonly seconds: number;
  readonly arrivals: number;
  readonly flowsFailed: number;
  readonly steps: Readonly<Record<string, Percentiles & { readonly errors: number; readonly statuses: Readonly<Record<string, number>> }>>;
  readonly generatorLagMaxMs: number;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** `flow(n, recorder)` runs once per arrival, at `rate` per second for `seconds`; the run waits for every flow to end. */
export async function runFlows(name: string, options: { readonly rate: number; readonly seconds: number }, flow: (n: number, recorder: Recorder) => Promise<boolean>): Promise<FlowReport> {
  const samples: (Sample & { ok: boolean })[] = [];
  const recorder: Recorder = {
    record(kind, timed, ok) {
      samples.push({ kind, ms: timed.ms, status: timed.reply.status, retryAfter: timed.reply.headers['retry-after'] !== undefined, ok: ok(timed.reply.status) });
    },
  };
  const total = Math.round(options.rate * options.seconds);
  const interval = 1000 / options.rate;
  const pending: Promise<boolean>[] = [];
  const start = performance.now();
  let lag = 0;
  for (let n = 0; n < total; n += 1) {
    const intended = start + n * interval;
    const wait = intended - performance.now();
    if (wait > 1) await sleep(wait - 1);
    lag = Math.max(lag, performance.now() - intended);
    pending.push(flow(n, recorder).catch(() => false));
  }
  const results = await Promise.all(pending);
  const kinds = [...new Set(samples.map((s) => s.kind))];
  const steps = Object.fromEntries(
    kinds.map((kind) => {
      const of = samples.filter((s) => s.kind === kind);
      const statuses: Record<string, number> = {};
      for (const s of of) statuses[String(s.status)] = (statuses[String(s.status)] ?? 0) + 1;
      return [kind, { ...summarise(of), errors: of.filter((s) => !s.ok).length, statuses }];
    }),
  );
  return { name, rate: options.rate, seconds: options.seconds, arrivals: total, flowsFailed: results.filter((ok) => !ok).length, steps, generatorLagMaxMs: Math.round(lag * 10) / 10 };
}
