// Scale-out measurement (spec 18.1, SCL-18): the whole program on the 500-product store, as one instance and then as two on
// the same database, asked by this generator (its own process; pin it away from the instances with taskset yourself).
// Requests are spread round-robin over the instances' storefront ports, no proxy in between.
//
//   node tools/perf/scale-out.ts --cpus "2-3;4-5" --report docs/ops/scale-out-report.md
//   options: --steps 300,400,...,1000  --steps-two 600,...,2000  --seconds 20  --warmup 5
//            --order-rate 10 --order-seconds 60  --cooldown 8
//
// Prints `PERF scale {...}`. Creates the database `arabfy_perf_scale` and drops it at the end, children killed on any exit.
// Nothing here asserts a number: test/load/scale-out.test.ts does, on a machine set apart for it.
import { writeFile } from 'node:fs/promises';
import http from 'node:http';
import { parseArgs } from 'node:util';
import { dropDatabase, prepareDatabase, startServer, stopServer, type Running } from './app-fixture.ts';
import { runFlows, type FlowReport } from './flows.ts';
import { machineInfo, PERF_HOST_HEADER, perfPaths, PRODUCTS } from './mix.ts';
import { runStep, sleep, type StepResult } from './open-loop.ts';
import { placeOrder } from './order-flow.ts';
import { distinctPaths, parseCpuGroups, parseSteps, ratio, scaleSteps, searchHighest, type Search } from './scale-plan.ts';
import { P95_LIMIT_MS_SCALE } from './scale-limits.ts';
import { scaleReport, type ScaleResult } from './scale-report.ts';

const { values } = parseArgs({
  options: {
    report: { type: 'string' },
    cpus: { type: 'string' },
    steps: { type: 'string', default: '300,400,500,600,700,800,900,1000' },
    'steps-two': { type: 'string' },
    seconds: { type: 'string', default: '20' },
    warmup: { type: 'string', default: '5' },
    cooldown: { type: 'string', default: '8' },
    'order-rate': { type: 'string', default: '10' },
    'order-seconds': { type: 'string', default: '60' },
  },
});

const DATABASE = 'arabfy_perf_scale';
/** Passes over the pages still uncached, and the pause between them, which lets the store's render budget refill. */
const WARM_PASSES = 30;
const WARM_PAUSE_MS = 1500;
const log = (line: string): void => console.log(`PERF ${line}`);
const servers: Running[] = [];

async function addInstance(index: number): Promise<void> {
  const cpus = parseCpuGroups(values.cpus)[index];
  servers.push(await startServer({ database: DATABASE, instance: `perf-${String(index + 1)}`, ...(cpus === undefined ? {} : { cpus }) }));
}

/**
 * Asks every page of the mix on each instance until each is in its cache, so the measure is of cached pages (SCL-18) and
 * not of a cold start. A store may have only so many pages rendered a second (STORE_RENDERS_PER_SECOND, fair use): a page
 * refused for that is asked again after a pause, a few at a time, rather than counted against the instance.
 */
async function warmCache(ports: readonly number[]): Promise<void> {
  const paths = distinctPaths(perfPaths(), 3 * PRODUCTS);
  const agent = new http.Agent({ keepAlive: true, maxSockets: 4 });
  const ask = (port: number, path: string): Promise<number> =>
    new Promise((resolve) => {
      const req = http.get({ agent, host: '127.0.0.1', port, path, headers: { host: PERF_HOST_HEADER } }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode ?? 0));
      });
      req.on('error', () => resolve(0));
    });
  try {
    for (const port of ports) {
      let pending = [...paths];
      for (let pass = 1; pending.length > 0 && pass <= WARM_PASSES; pass += 1) {
        const queue = [...pending];
        const refused: string[] = [];
        await Promise.all(
          Array.from({ length: 4 }, async () => {
            for (let path = queue.shift(); path !== undefined; path = queue.shift()) {
              if ((await ask(port, path)) !== 200) refused.push(path);
            }
          }),
        );
        log(`warm ${JSON.stringify({ port, pass, pages: pending.length, refused: refused.length })}`);
        pending = refused;
        if (pending.length > 0) await sleep(WARM_PAUSE_MS);
      }
      if (pending.length > 0) throw new Error(`warm: ${String(pending.length)} pages never reached the cache of port ${String(port)}`);
    }
  } finally {
    agent.destroy();
  }
}

async function findHighest(label: string, steps: readonly number[]): Promise<Search> {
  const ports = servers.map((s) => s.storefrontPort);
  await warmCache(ports);
  const target = { host: '127.0.0.1', port: ports[0] ?? 0, ports, hostHeader: PERF_HOST_HEADER, paths: perfPaths() };
  const measure = async (rate: number): Promise<StepResult> => {
    await sleep(Number(values.cooldown) * 1000);
    const result = await runStep(target, { rate, seconds: Number(values.seconds), warmUpSeconds: Number(values.warmup), timeoutMs: 10_000 });
    log(`${label} ${JSON.stringify({ rate, p95Ms: result.all.p95Ms, errors: result.errors, statuses: result.statuses, lagMs: result.generatorLagMaxMs })}`);
    return result;
  };
  return searchHighest(steps, measure);
}

async function orders(): Promise<FlowReport> {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 2000 });
  try {
    const first = servers[0];
    if (first === undefined) throw new Error('no instance is running');
    return await runFlows('order_creation', { rate: Number(values['order-rate']), seconds: Number(values['order-seconds']) }, (n, recorder) => {
      const instance = servers[n % servers.length] ?? first;
      return placeOrder(agent, { port: instance.storefrontPort, zoneId: first.zoneId, variants: first.variants }, n, recorder);
    });
  } finally {
    agent.destroy();
  }
}

async function main(): Promise<void> {
  const oneSteps = parseSteps(values.steps ?? '');
  const twoSteps = values['steps-two'] === undefined ? scaleSteps(oneSteps, 2) : parseSteps(values['steps-two']);
  await prepareDatabase(DATABASE);
  await addInstance(0);
  const one = await findHighest('one', oneSteps);
  await addInstance(1);
  const two = await findHighest('two', twoSteps);
  const placing = await orders();
  const orderP95 = placing.steps['order_place']?.p95Ms ?? Number.POSITIVE_INFINITY;
  const result: ScaleResult = {
    finishedAt: new Date().toISOString(),
    machine: machineInfo(),
    cpus: values.cpus ?? null,
    p95LimitMs: P95_LIMIT_MS_SCALE,
    one,
    two,
    orders: placing,
  };
  log(`scale ${JSON.stringify({ one: one.highest, two: two.highest, ratio: ratio(one.highest, two.highest), orderP95, machineInfo: result.machine })}`);
  if (values.report !== undefined) await writeFile(values.report, scaleReport(result, ratio(one.highest, two.highest), orderP95), 'utf8');
}

async function cleanUp(): Promise<void> {
  await Promise.all(servers.splice(0).map(stopServer));
  await dropDatabase(DATABASE);
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => void cleanUp().finally(() => process.exit(130)));
try {
  await main();
} finally {
  await cleanUp();
}
