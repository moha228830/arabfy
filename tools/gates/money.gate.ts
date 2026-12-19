// Spec §19: money never goes through floating point. Fails on any use of the
// number-to-string rounding method or the float parser anywhere under src/.
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const FORBIDDEN: readonly { readonly needle: string; readonly why: string }[] = [
  { needle: '.toFixed(', why: 'rounds a float; use Money and formatMoney' },
  { needle: 'parseFloat(', why: 'reads a float; use parseMoney' },
];

async function sourceFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return sourceFiles(path);
      return entry.name.endsWith('.ts') ? [path] : [];
    }),
  );
  return nested.flat().toSorted();
}

export async function run(): Promise<string[]> {
  const root = fileURLToPath(new URL('../../src', import.meta.url));
  const problems: string[] = [];
  for (const file of await sourceFiles(root)) {
    const lines = (await readFile(file, 'utf8')).split('\n');
    lines.forEach((line, index) => {
      for (const { needle, why } of FORBIDDEN) {
        if (line.includes(needle)) {
          problems.push(`${file.slice(root.length - 3)}:${index + 1} uses ${needle} (${why})`);
        }
      }
    });
  }
  return problems;
}
