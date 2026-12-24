// SCL-18 (spec 18.1, scaling out): one instance serves 500 cached storefront pages a second with p95 under 150 ms and no
// errors; two instances serve at least 1.8× that at the same latency; creating an order stays under p95 400 ms.
//
// Needs a machine of its own (the instances, the generator and Postgres must not fight over CPUs), so it is skipped unless
// ARABFY_LOAD=1. ARABFY_SCALE_CPUS="2-3;4-5" pins one CPU list per instance (Linux, taskset); pin this run's own process
// to other CPUs, e.g. `taskset -c 0-1 pnpm vitest run test/load/scale-out.test.ts`. The tool itself is
// tools/perf/scale-out.ts; its report is printed here and can be written with ARABFY_SCALE_REPORT=path.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { ONE_INSTANCE_RPS, ORDER_P95_LIMIT_MS, SCALE_FACTOR } from '../../tools/perf/scale-limits.ts';

const run = promisify(execFile);

interface Scale {
  readonly one: number;
  readonly two: number;
  readonly ratio: number;
  readonly orderP95: number;
}

function parseScale(stdout: string): Scale {
  const line = stdout.split('\n').find((l) => l.startsWith('PERF scale '));
  if (line === undefined) throw new Error(`the tool reported no scale line:\n${stdout.slice(-2000)}`);
  const parsed = JSON.parse(line.slice('PERF scale '.length)) as Partial<Record<keyof Scale, unknown>>;
  const numbers = [parsed.one, parsed.two, parsed.ratio, parsed.orderP95];
  if (!numbers.every((n) => typeof n === 'number')) throw new Error(`unexpected scale report: ${line}`);
  return parsed as Scale;
}

describe.skipIf(process.env['ARABFY_LOAD'] !== '1')('SCL-18: two instances carry the storefront and keep orders fast', () => {
  it(`one instance holds ${String(ONE_INSTANCE_RPS)}/s, two hold ${String(SCALE_FACTOR)}× that, and an order p95 is under ${String(ORDER_P95_LIMIT_MS)} ms`, async () => {
    const args = ['tools/perf/scale-out.ts'];
    const cpus = process.env['ARABFY_SCALE_CPUS'];
    if (cpus !== undefined) args.push('--cpus', cpus);
    const report = process.env['ARABFY_SCALE_REPORT'];
    if (report !== undefined) args.push('--report', report);
    const { stdout } = await run(process.execPath, args, { cwd: process.cwd(), maxBuffer: 64 * 1024 * 1024 });
    const scale = parseScale(stdout);
    console.log(`SCALE ${JSON.stringify(scale)}`);
    expect(scale.one).toBeGreaterThanOrEqual(ONE_INSTANCE_RPS);
    expect(scale.two / scale.one).toBeGreaterThanOrEqual(SCALE_FACTOR);
    expect(scale.orderP95).toBeLessThan(ORDER_P95_LIMIT_MS);
  }, 1_800_000);
});
