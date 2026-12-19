// Spec 16, the m1 numbers: the storefront server-side p95 under load. A store
// with 500 products in Postgres, the home, collection and product pages of the
// base theme over real HTTP, through the storefront plugin and the real render
// pool on the render role.
//
// The load is OPEN, as the spec means by "50 users": 50 requests per second at
// a fixed rate, whether or not earlier ones came back, each latency measured
// from the moment the request was meant to leave. The generator is a process of
// its own (tools/perf/load.ts), so it does not take CPU from the server.
//
// Switched off by default (it takes over a minute): ARABFY_PERF=1 turns it on.
// A skipped run is not a pass. The spec asks for five minutes; this runs
// ARABFY_PERF_SECONDS (60 unless said) after a warm-up that is not counted.
//
//   docker compose run --rm -e ARABFY_PERF=1 dev pnpm vitest run test/themes/perf-render.test.ts
import { execFile } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { machineInfo, P95_LIMIT_MS, PERF_HOST_HEADER } from '../../tools/perf/mix.ts';
import { PERF_SUBDOMAIN, seedPerfStore } from '../../tools/perf/seed-store.ts';
import type { StepResult } from '../../tools/perf/open-loop.ts';
import { startHarness, storeHost, type Harness } from './storefront-kit.ts';

const ENABLED = process.env['ARABFY_PERF'] === '1';
const RATE = Number(process.env['ARABFY_PERF_RATE'] ?? '50');
const SECONDS = Number(process.env['ARABFY_PERF_SECONDS'] ?? '60');
const WARM_UP_SECONDS = 10;

const run = promisify(execFile);

let h: Harness;
let port = 0;

beforeAll(async () => {
  if (!ENABLED) return;
  h = await startHarness({ poolSize: availableParallelism() });
  await seedPerfStore(h.td.admin);
  await h.app.listen({ host: '127.0.0.1', port: 0 });
  const address = h.app.server.address();
  if (address === null || typeof address === 'string') throw new Error('the server did not report a port');
  port = address.port;
}, 300_000);

afterAll(async () => {
  if (ENABLED) await h.close();
});

function isStep(value: unknown): value is StepResult {
  return typeof value === 'object' && value !== null && 'all' in value && 'errors' in value && 'statuses' in value;
}

/** Runs the load generator as a separate process and returns the one step it reports. */
async function generate(): Promise<StepResult> {
  const args = [
    'tools/perf/load.ts',
    '--port', String(port),
    '--host-header', PERF_HOST_HEADER,
    '--rate', String(RATE),
    '--seconds', String(SECONDS),
    '--warmup', String(WARM_UP_SECONDS),
  ];
  const { stdout } = await run(process.execPath, args, { cwd: process.cwd(), maxBuffer: 16 * 1024 * 1024 });
  const line = stdout.split('\n').find((l) => l.startsWith('PERF step '));
  if (line === undefined) throw new Error(`the load generator reported no step:\n${stdout}`);
  const parsed: unknown = JSON.parse(line.slice('PERF step '.length));
  if (!isStep(parsed)) throw new Error(`unexpected step report: ${line}`);
  return parsed;
}

describe('storefront speed (spec 16)', () => {
  it.skipIf(!ENABLED)(
    `${RATE} requests per second, open loop, for ${SECONDS} s on a store of 500 products: p95 under ${P95_LIMIT_MS} ms and nothing but 200`,
    async () => {
      expect(storeHost(PERF_SUBDOMAIN)).toBe(PERF_HOST_HEADER);
      const result = await generate();
      console.log(`PERF machine ${JSON.stringify({ ...machineInfo(), renderWorkers: h.pool.stats().size })}`);
      console.log(`PERF result  ${JSON.stringify({ ...result, poolAfter: h.pool.stats() })}`);

      expect(result.statuses, 'every request answers 200').toEqual({ '200': result.sent });
      expect(result.errors).toBe(0);
      expect(result.generatorLagMaxMs, 'the generator kept its schedule').toBeLessThan(250);
      expect(result.all.p95Ms, `p95 over ${P95_LIMIT_MS} ms`).toBeLessThan(P95_LIMIT_MS);
    },
    (SECONDS + WARM_UP_SECONDS + 120) * 1000,
  );
});
