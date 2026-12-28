// Gate: a migration does not copy a function whole to change it. `CREATE OR REPLACE FUNCTION` of a rule kept in one
// big function has to repeat every earlier rule, and a line lost in the copy drops a rule with nothing to say so: add
// a function (and a trigger) of its own instead. A migration numbered above BASELINE that defines a function an
// earlier migration defined fails, unless the function is listed in function-redefinition-allowlist.json as
//   [{ "function": "name", "reason": "why it must be redefined", "test": "test/…/file.test.ts" }]
// with a test file that exists and guards its rules. An entry no migration needs is an error. Earlier migrations are
// history and are not checked.
import { access, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const root = fileURLToPath(new URL('../..', import.meta.url));
export const BASELINE = 231;
export const ALLOWLIST = 'tools/gates/function-redefinition-allowlist.json';

const Entries = z.array(z.object({ function: z.string().min(1), reason: z.string().trim().min(1), test: z.string().min(1) }));

const DEFINITION = /\bCREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+((?:"[^"]+"|\w+)(?:\s*\.\s*(?:"[^"]+"|\w+))?)/gi;

/** The names of the functions a migration's text defines, comments ignored. */
export function definedFunctions(sql: string): string[] {
  const code = sql.replaceAll(/\/\*[\s\S]*?\*\//g, ' ').replaceAll(/--[^\n]*/g, ' ');
  const names = [...code.matchAll(DEFINITION)].map((m) => (m[1] ?? '').replaceAll(/["\s]/g, '').toLowerCase().replace(/^public\./, ''));
  return [...new Set(names)];
}

export async function run(rootDir: string = root): Promise<string[]> {
  let raw = '[]';
  try {
    raw = await readFile(join(rootDir, ALLOWLIST), 'utf8');
  } catch {
    // No list: nothing is allowed.
  }
  const parsed = Entries.safeParse(JSON.parse(raw));
  if (!parsed.success) return [`${ALLOWLIST}: every entry needs function, reason and test`];
  const problems: string[] = [];
  const allowed = new Set(parsed.data.map((e) => e.function));
  const needed = new Set<string>();
  const earlier = new Map<string, string>();
  const dir = join(rootDir, 'db', 'migrations');
  for (const file of (await readdir(dir)).filter((f) => f.endsWith('.sql')).toSorted()) {
    for (const name of definedFunctions(await readFile(join(dir, file), 'utf8'))) {
      const before = earlier.get(name);
      earlier.set(name, file);
      if (before === undefined || Number(file.slice(0, 4)) <= BASELINE) continue;
      needed.add(name);
      if (!allowed.has(name)) {
        problems.push(`${file}: redefines ${name}() of ${before}: put the new rule in a function of its own, or list it in ${ALLOWLIST} with a reason and its test`);
      }
    }
  }
  for (const entry of parsed.data) {
    if (!needed.has(entry.function)) problems.push(`${ALLOWLIST}: ${entry.function} is redefined by no checked migration: remove it`);
    try {
      await access(join(rootDir, entry.test));
    } catch {
      problems.push(`${ALLOWLIST}: ${entry.function} names a test that does not exist: ${entry.test}`);
    }
  }
  return problems;
}
