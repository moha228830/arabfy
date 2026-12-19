// Summarises `--cpu-prof` profiles: where the CPU time of a thread goes, by
// category and by function, idle time left out.
//
//   node tools/perf/profile-summary.ts .prof/CPU.….cpuprofile [--top 25]
//
// One profile per thread (the main thread's has `.0.001.` in its name, worker
// threads follow). Pass several files to add them up.
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { z } from 'zod';

const NodeSchema = z.object({
  id: z.number(),
  callFrame: z.object({ functionName: z.string(), url: z.string(), lineNumber: z.number() }),
});
const ProfileSchema = z.object({
  nodes: z.array(NodeSchema),
  samples: z.array(z.number()),
  timeDeltas: z.array(z.number()),
});

const { values, positionals } = parseArgs({ options: { top: { type: 'string', default: '25' } }, allowPositionals: true });

function category(functionName: string, url: string): string {
  if (functionName === '(idle)') return 'idle';
  if (functionName === '(garbage collector)') return 'gc';
  if (functionName === '(program)' || functionName === '(root)') return 'program/native';
  if (url.includes('/node_modules/liquidjs/')) return 'liquidjs';
  if (url.includes('/node_modules/pg')) return 'pg driver';
  if (url.includes('/node_modules/fastify') || url.includes('/node_modules/find-my-way') || url.includes('/node_modules/light-my-request')) return 'fastify';
  if (url.includes('/node_modules/kysely')) return 'kysely';
  if (url.includes('/src/modules/themes/infra/render/')) return 'src render';
  if (url.includes('/src/modules/themes/infra/data/')) return 'src data';
  if (url.includes('/src/')) return 'src other';
  if (url.startsWith('node:')) return `node internal`;
  if (url === '') return 'native/v8';
  return 'other';
}

const microsByFunction = new Map<string, number>();
const microsByCategory = new Map<string, number>();
let busy = 0;
let idle = 0;
for (const file of positionals) {
  const profile = ProfileSchema.parse(JSON.parse(await readFile(file, 'utf8')));
  const nodes = new Map(profile.nodes.map((n) => [n.id, n.callFrame]));
  for (const [i, id] of profile.samples.entries()) {
    const micros = profile.timeDeltas[i] ?? 0;
    const frame = nodes.get(id);
    if (frame === undefined) continue;
    const cat = category(frame.functionName, frame.url);
    if (cat === 'idle') {
      idle += micros;
      continue;
    }
    busy += micros;
    microsByCategory.set(cat, (microsByCategory.get(cat) ?? 0) + micros);
    const where = frame.url.replace(/^.*\/(node_modules|src)\//u, '$1/');
    const key = `${frame.functionName || '(anonymous)'}  ${where}:${frame.lineNumber + 1}`;
    microsByFunction.set(key, (microsByFunction.get(key) ?? 0) + micros);
  }
}
const ms = (micros: number): string => (micros / 1000).toFixed(0).padStart(8);
console.log(`busy ${(busy / 1000).toFixed(0)} ms, idle ${(idle / 1000).toFixed(0)} ms`);
console.log('--- by category (ms, % of busy)');
for (const [cat, micros] of [...microsByCategory].toSorted((a, b) => b[1] - a[1])) console.log(`${ms(micros)} ${((100 * micros) / busy).toFixed(1).padStart(5)}%  ${cat}`);
console.log(`--- top ${values.top} functions by self time`);
for (const [key, micros] of [...microsByFunction].toSorted((a, b) => b[1] - a[1]).slice(0, Number(values.top))) console.log(`${ms(micros)} ${((100 * micros) / busy).toFixed(1).padStart(5)}%  ${key}`);
