// Spec §19: no file in src/ or tools/ longer than 400 lines.
// Exceptions go in tools/gates/size-allowlist.json as
//   [{ "path": "src/x.ts", "reason": "why this file is exempt" }]
// A reason is required, and an entry for a file that is gone or within the limit is an error.
import { readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listFiles } from './lib/walk.ts';

export const MAX_LINES = 400;
const EXTENSIONS = ['.ts', '.tsx', '.js', '.mjs', '.cjs', '.py', '.sql'];

function countLines(text: string): number {
  if (text === '') return 0;
  const parts = text.split('\n').length;
  return text.endsWith('\n') ? parts - 1 : parts;
}

async function readAllowlist(rootDir: string, problems: string[]): Promise<Map<string, string>> {
  const allowed = new Map<string, string>();
  let raw: string;
  try {
    raw = await readFile(join(rootDir, 'tools/gates/size-allowlist.json'), 'utf8');
  } catch {
    return allowed;
  }
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    problems.push('tools/gates/size-allowlist.json must be an array');
    return allowed;
  }
  for (const entry of parsed as unknown[]) {
    const path = typeof entry === 'object' && entry !== null && 'path' in entry ? entry.path : undefined;
    const reason = typeof entry === 'object' && entry !== null && 'reason' in entry ? entry.reason : undefined;
    if (typeof path !== 'string' || typeof reason !== 'string' || reason.trim() === '') {
      problems.push(`size-allowlist.json: every entry needs a path and a reason (${JSON.stringify(entry)})`);
    } else {
      allowed.set(path, reason);
    }
  }
  return allowed;
}

export async function check(rootDir: string): Promise<string[]> {
  const problems: string[] = [];
  const allowed = await readAllowlist(rootDir, problems);
  const seen = new Set<string>();
  const files = [
    ...(await listFiles(join(rootDir, 'src'), EXTENSIONS)),
    ...(await listFiles(join(rootDir, 'tools'), EXTENSIONS)),
  ];
  for (const file of files) {
    const path = relative(rootDir, file).split(sep).join('/');
    const lines = countLines(await readFile(file, 'utf8'));
    if (lines <= MAX_LINES) continue;
    seen.add(path);
    if (!allowed.has(path)) problems.push(`${path} has ${lines} lines (limit ${MAX_LINES})`);
  }
  for (const path of allowed.keys()) {
    if (!seen.has(path)) problems.push(`size-allowlist.json: ${path} is missing or within the limit; remove the entry`);
  }
  return problems;
}

export async function run(): Promise<string[]> {
  return check(fileURLToPath(new URL('../..', import.meta.url)));
}
