// What it cost to send the whole theme to a worker with every render: the main
// thread's postMessage (serialize) and the worker's receive (deserialize) of
// the base theme's files, measured on this machine.
//
//   node tools/perf/clone-cost.ts
import { MessageChannel, Worker } from 'node:worker_threads';
import { readBaseTheme } from './seed-store.ts';

const files = await readBaseTheme();
const bytes = Object.values(files).reduce((n, text) => n + Buffer.byteLength(text, 'utf8'), 0);
const ROUNDS = 3000;

const { port1, port2 } = new MessageChannel();
const worker = new Worker(
  `const { parentPort, workerData } = require('node:worker_threads');
   let busy = 0n; let n = 0;
   workerData.port.on('message', () => { n += 1; if (n === workerData.rounds) parentPort.postMessage(Number(busy) / 1e6); });
   parentPort.postMessage('ready');`,
  { eval: true, workerData: { port: port2, rounds: ROUNDS }, transferList: [port2] },
);
await new Promise((resolve) => worker.once('message', resolve));
const done = new Promise<number>((resolve) => worker.once('message', (value: number) => resolve(value)));
const start = process.cpuUsage();
const wall = performance.now();
for (let i = 0; i < ROUNDS; i += 1) port1.postMessage({ files, template: 'index' });
const mainCpu = process.cpuUsage(start);
await done;
console.log(`PERF clone ${JSON.stringify({ files: Object.keys(files).length, kilobytes: Math.round(bytes / 1024), postMessageMsEach: Math.round(((mainCpu.user + mainCpu.system) / 1000 / ROUNDS) * 1000) / 1000, wallMsEach: Math.round(((performance.now() - wall) / ROUNDS) * 1000) / 1000 })}`);
await worker.terminate();
port1.close();
