// Spec §5: every table has one owning module (tools/gates/table-owners.json). A module writes only its own tables; to
// change another's it calls a port that module offers, on its own transaction. A table owned by `kernel` is written
// through a kernel helper, so no module writes it. Reads across modules are not checked. What the database itself
// writes (triggers, SQL functions) is not seen here, nor are writes outside src/modules (the composition, the kernel).
// Exceptions go in tools/gates/table-ownership-allow.json as
//   [{ "file": "src/modules/x/infra/y.ts", "table": "t", "reason": "why it cannot move yet" }]
// A reason is required, and an entry that no longer matches a write is an error.
import { readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { tokenize } from './lib/imports.ts';
import { listFiles } from './lib/walk.ts';

export const OWNERS = 'tools/gates/table-owners.json';
export const ALLOWLIST = 'tools/gates/table-ownership-allow.json';

const Owners = z.record(z.string(), z.string().min(1));
const Allow = z.array(z.object({ file: z.string().min(1), table: z.string().min(1), reason: z.string().trim().min(1) }));

export interface Write {
  /** The table's name, or undefined when the statement builds it at run time. */
  readonly table: string | undefined;
  /** A verb in capitals: certainly a statement, not a sentence that happens to hold the word. */
  readonly certain: boolean;
  readonly line: number;
}

// `FOR UPDATE`, `DO UPDATE SET` and `ON UPDATE` name no table.
const STATEMENT = /(?<!\b(?:for|do|on|key)\s+)\b(insert\s+into|update|delete\s+from|merge\s+into|truncate(?:\s+table)?)\s+(?:only\s+)?(\$\{|"?(?:public\.)?"?([a-z_][a-z0-9_]*))/giu;
const BUILDER = new Set(['insertInto', 'updateTable', 'deleteFrom', 'replaceInto', 'mergeInto']);

/** Every write a TypeScript file holds: SQL in its strings and templates, and the query builder's calls. Comments are not read. */
export function writesOf(source: string): Write[] {
  const tokens = tokenize(source);
  const found: Write[] = [];
  for (const [i, token] of tokens.entries()) {
    if (token.kind === 'string') {
      const text = token.raw ?? token.text;
      for (const m of text.matchAll(STATEMENT)) {
        const [, verb = '', target, name] = m;
        if (name?.toLowerCase() === 'set') continue;
        const line = token.line + text.slice(0, m.index).split('\n').length - 1;
        found.push({ table: target === '${' ? undefined : name?.toLowerCase(), certain: verb === verb.toUpperCase(), line });
      }
    } else if (token.kind === 'word' && BUILDER.has(token.text) && tokens[i + 1]?.text === '(') {
      const argument = tokens[i + 2];
      const name = argument?.kind === 'string' ? argument.text.split(/\s/u)[0] : undefined;
      found.push({ table: name === undefined || name === '' ? undefined : name, certain: true, line: token.line });
    }
  }
  return found;
}

async function readJson(rootDir: string, path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(join(rootDir, path), 'utf8'));
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
    throw error;
  }
}

export async function check(rootDir: string): Promise<string[]> {
  const owners = Owners.safeParse((await readJson(rootDir, OWNERS)) ?? {});
  if (!owners.success) return [`${OWNERS} must map each table to the module that owns it`];
  const allow = Allow.safeParse((await readJson(rootDir, ALLOWLIST)) ?? []);
  if (!allow.success) return [`${ALLOWLIST}: every entry needs a file, a table and a reason`];
  const table = new Map(Object.entries(owners.data));
  const used = new Set<(typeof allow.data)[number]>();
  const problems: string[] = [];

  for (const file of await listFiles(join(rootDir, 'src', 'modules'), ['.ts', '.tsx'])) {
    const path = relative(rootDir, file).split(sep).join('/');
    const module = path.split('/')[2];
    for (const write of writesOf(await readFile(file, 'utf8'))) {
      const at = `${path}:${write.line}`;
      if (write.table === undefined) {
        problems.push(`${at}: writes a table named at run time, so its owner cannot be checked`);
        continue;
      }
      const owner = table.get(write.table);
      if (owner === undefined) {
        if (write.certain) problems.push(`${at}: writes ${write.table}, which has no owner in ${OWNERS}`);
        continue;
      }
      if (owner === module) continue;
      const entry = allow.data.find((e) => e.file === path && e.table === write.table);
      if (entry === undefined) problems.push(`${at}: module ${module} writes ${write.table}, which ${owner === 'kernel' ? 'the kernel' : `module ${owner}`} owns; ask the owner through a port`);
      else used.add(entry);
    }
  }
  for (const entry of allow.data) {
    if (!used.has(entry)) problems.push(`${ALLOWLIST}: ${entry.file} no longer writes ${entry.table} against its owner; remove the entry`);
  }
  return problems;
}

export async function run(): Promise<string[]> {
  return check(fileURLToPath(new URL('../..', import.meta.url)));
}
