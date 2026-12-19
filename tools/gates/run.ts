// Runs every gate in this folder (files named `*.gate.ts`). A gate exports
// `run(): Promise<string[]>` and returns one message per violation. Any
// violation fails the build (spec §20.3).
import { readdir } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join } from 'node:path';

async function runGate(mod: unknown, file: string): Promise<string[]> {
  if (typeof mod !== 'object' || mod === null || !('run' in mod) || typeof mod.run !== 'function') {
    throw new Error(`${file} does not export run()`);
  }
  const result: unknown = await Reflect.apply(mod.run, mod, []);
  if (!Array.isArray(result) || !result.every((p) => typeof p === 'string')) {
    throw new Error(`${file}: run() must resolve to string[]`);
  }
  return result;
}

const dir = fileURLToPath(new URL('.', import.meta.url));
const files = (await readdir(dir)).filter((f) => f.endsWith('.gate.ts')).toSorted();
let failed = 0;
for (const file of files) {
  const mod: unknown = await import(pathToFileURL(join(dir, file)).href);
  const problems = await runGate(mod, file);
  for (const p of problems) console.error(`${file}: ${p}`);
  failed += problems.length;
  console.log(`${file}: ${problems.length === 0 ? 'ok' : `${problems.length} problem(s)`}`);
}
if (files.length === 0) console.log('no gates yet');
process.exitCode = failed > 0 ? 1 : 0;
