// SCL-1 (spec 16, fair use between stores): a flood of requests on ONE store, far above its cap, makes
// only that store answer 503 (with Retry-After); another store, asked at an ordinary rate over the same
// server, the same render pool and the same database, keeps p95 under 200 ms and is never refused.
//
// The load is OPEN and comes from separate processes (tools/perf/load.ts), as in m1: two generators at
// once, one flooding store A with product pages that are all different, one asking store B gently.
// Two stores of 500 products each, as in the measurement conditions. Takes about a minute.
import { execFile } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { storeAdmission } from '../../src/compose/fair-use.ts';
import { createSharedCounter } from '../../src/kernel/fair-use.ts';
import { systemClock } from '../../src/kernel/clock.ts';
import { P95_LIMIT_MS } from '../../tools/perf/mix.ts';
import { seedPerfStore } from '../../tools/perf/seed-store.ts';
import type { StepResult } from '../../tools/perf/open-loop.ts';
import { startHarness, storeHost, type Harness } from '../themes/storefront-kit.ts';

const run = promisify(execFile);

/** The cap under test: renders per second for one store, counted per second. */
const CAP_PER_SECOND = 8;
const FLOOD_RATE = 300;
const GENTLE_RATE = 5;
const SECONDS = 8;
const FLOOD = 'flood-shop';
const GENTLE = 'gentle-shop';

let h: Harness;
let port = 0;

beforeAll(async () => {
  h = await startHarness({
    poolSize: Math.min(4, availableParallelism()),
    ...(process.env['ARABFY_FAIRNESS_CAP'] === 'off' ? {} : { admission: storeAdmission(createSharedCounter({ clock: systemClock }), CAP_PER_SECOND) }),
  });
  await seedPerfStore(h.td.admin, FLOOD);
  await seedPerfStore(h.td.admin, GENTLE);
  await h.app.listen({ host: '127.0.0.1', port: 0 });
  const address = h.app.server.address();
  if (address === null || typeof address === 'string') throw new Error('the server did not report a port');
  port = address.port;
  // Every render worker has loaded both stores' theme before the clock starts.
  for (const subdomain of [FLOOD, GENTLE]) {
    for (let i = 0; i < 12; i += 1) await h.get(storeHost(subdomain), `/products/product-${1 + i}`);
  }
}, 300_000);

afterAll(async () => {
  await h.close();
});

function isStep(value: unknown): value is StepResult {
  return typeof value === 'object' && value !== null && 'all' in value && 'statuses' in value;
}

async function generate(subdomain: string, rate: number): Promise<StepResult> {
  const args = ['tools/perf/load.ts', '--port', String(port), '--host-header', storeHost(subdomain), '--mix', 'products', '--rate', String(rate), '--seconds', String(SECONDS), '--warmup', '0'];
  const { stdout } = await run(process.execPath, args, { cwd: process.cwd(), maxBuffer: 16 * 1024 * 1024 });
  const line = stdout.split('\n').find((l) => l.startsWith('PERF step '));
  if (line === undefined) throw new Error(`the load generator reported no step:\n${stdout}`);
  const parsed: unknown = JSON.parse(line.slice('PERF step '.length));
  if (!isStep(parsed)) throw new Error(`unexpected step report: ${line}`);
  return parsed;
}

/** One flood against one gentle store, and every way the run fell short of what SCL-1 asks (none: it passed). */
async function attempt(): Promise<{ readonly problems: string[]; readonly summary: Record<string, unknown> }> {
  const loop = monitorEventLoopDelay({ resolution: 10 });
  loop.enable();
  const began = performance.now();
  const [flood, gentle] = await Promise.all([generate(FLOOD, FLOOD_RATE), generate(GENTLE, GENTLE_RATE)]);
  const elapsedSeconds = (performance.now() - began) / 1000;
  loop.disable();
  const summary = {
    loopP99Ms: Math.round(loop.percentile(99) / 1e4) / 100,
    flood: { rate: FLOOD_RATE, sent: flood.sent, statuses: flood.statuses, p95Ms: flood.all.p95Ms, lagMs: flood.generatorLagMaxMs },
    gentle: { rate: GENTLE_RATE, sent: gentle.sent, statuses: gentle.statuses, p50Ms: gentle.all.p50Ms, p95Ms: gentle.all.p95Ms, p99Ms: gentle.all.p99Ms, lagMs: gentle.generatorLagMaxMs },
  };
  console.log(`FAIRNESS ${JSON.stringify(summary)}`);
  const problems: string[] = [];
  // The generators kept their schedule: a slow generator would hide the flood.
  if (flood.generatorLagMaxMs >= 500 || gentle.generatorLagMaxMs >= 500) problems.push('a generator fell behind its schedule');
  // The flooded store: most of the flood is refused 503, and what is let through is its cap and no more.
  const ok = flood.statuses['200'] ?? 0;
  const refused = flood.statuses['503'] ?? 0;
  if (ok + refused !== flood.sent) problems.push(`the flood was answered with something besides 200 and 503: ${JSON.stringify(flood.statuses)}`);
  if (refused <= flood.sent * 0.5) problems.push('the flood was not mostly refused');
  if (ok > CAP_PER_SECOND * (Math.ceil(elapsedSeconds) + 1)) problems.push('the flooded store rendered more than its cap');
  // The other store: every page, and fast.
  if (JSON.stringify(gentle.statuses) !== JSON.stringify({ '200': gentle.sent })) problems.push(`the gentle store was refused: ${JSON.stringify(gentle.statuses)}`);
  if (gentle.all.p95Ms >= P95_LIMIT_MS) problems.push(`the gentle store's p95 was ${String(gentle.all.p95Ms)} ms`);
  return { problems, summary };
}

describe('SCL-1: one store flooded, another untouched', () => {
  // The machine under the test may be busy with other work (this one often is: other suites share it), and a stall of a
  // second on a starved CPU is not the server's. A run that misses is run again, up to three times; a server with no cap
  // misses every time (the gentle store's p50 is then seconds, and most of its pages are refused).
  it(`a flood of ${String(FLOOD_RATE)} requests a second on one store is answered 503 for that store alone; the other keeps p95 under ${String(P95_LIMIT_MS)} ms`, async () => {
    const misses: string[][] = [];
    for (let tries = 0; tries < 3; tries += 1) {
      const { problems } = await attempt();
      if (problems.length === 0) return;
      misses.push(problems);
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
    expect.fail(`three runs in a row fell short: ${JSON.stringify(misses)}`);
  }, 240_000);

  it('the refusal tells the flooded store to wait and leaves the other store\'s pages alone', async () => {
    let refusal: Awaited<ReturnType<Harness['get']>> | undefined;
    for (let i = 0; i < 400 && refusal === undefined; i += 1) {
      const res = await h.get(storeHost(FLOOD), `/products/product-${1 + (i % 400)}`);
      if (res.statusCode === 503) refusal = res;
    }
    expect(refusal, 'the flooded store is refused within a window').toBeDefined();
    expect(Number(refusal?.headers['retry-after'])).toBeGreaterThan(0);
    expect(refusal?.headers['cache-control']).toContain('no-store');
    const other = await h.get(storeHost(GENTLE), '/products/product-1');
    expect(other.statusCode).toBe(200);
  });
});
