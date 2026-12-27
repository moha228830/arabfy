// The load generator's command line (spec 16). Run it in its own process,
// against a server started elsewhere (tools/perf/server.ts):
//
//   node tools/perf/load.ts --port 3000 --rate 50 --seconds 300
//   node tools/perf/load.ts --port 3000 --steps 50,100,150,200 --seconds 60
//
// It prints one JSON line per step, prefixed `PERF `, and a final `PERF max`
// line for a stepped run: the highest rate with p95 under the limit and no errors.
import { parseArgs } from 'node:util';
import { beaconPaths, machineInfo, P95_LIMIT_MS, passes, PERF_HOST_HEADER, perfPaths, productPaths, visitPaths } from './mix.ts';
import { runStep, sleep, type Target } from './open-loop.ts';

const { values } = parseArgs({
  options: {
    host: { type: 'string', default: '127.0.0.1' },
    port: { type: 'string' },
    'host-header': { type: 'string', default: PERF_HOST_HEADER },
    rate: { type: 'string', default: '50' },
    steps: { type: 'string' },
    seconds: { type: 'string', default: '60' },
    warmup: { type: 'string', default: '10' },
    timeout: { type: 'string', default: '10000' },
    // The page mix: 'perf' is m1's (home, collection, product); 'products' asks only product pages, one address each (the fairness test's flood);
    // 'visit' is 'perf' with a beacon after each page; 'beacon' is the beacon alone (both need the server's --traffic).
    mix: { type: 'string', default: 'perf' },
    cooldown: { type: 'string', default: '8' },
    // A stepped run stops at the first step that fails; this runs every step (a stall of the machine is not the server's knee).
    'keep-going': { type: 'boolean', default: false },
  },
});
if (values.port === undefined) throw new Error('--port is required');

const mixes: Readonly<Record<string, () => Target['paths']>> = { perf: perfPaths, products: productPaths, visit: visitPaths, beacon: beaconPaths };
const mix = mixes[values.mix];
if (mix === undefined) throw new Error(`no mix ${values.mix}`);
const target: Target = { host: values.host, port: Number(values.port), hostHeader: values['host-header'], paths: mix() };
const rates = (values.steps ?? values.rate).split(',').map(Number);
console.log(`PERF machine ${JSON.stringify(machineInfo())}`);
let best: number | undefined;
for (const [index, rate] of rates.entries()) {
  if (index > 0) await sleep(Number(values.cooldown) * 1000);
  const result = await runStep(target, {
    rate,
    seconds: Number(values.seconds),
    warmUpSeconds: index === 0 ? Number(values.warmup) : 2,
    timeoutMs: Number(values.timeout),
  });
  console.log(`PERF step ${JSON.stringify(result)}`);
  if (passes(result)) best = rate;
  else if (values.steps !== undefined && !values['keep-going']) break;
}
if (values.steps !== undefined) console.log(`PERF max ${JSON.stringify({ highestPassingRate: best ?? null, p95LimitMs: P95_LIMIT_MS })}`);
