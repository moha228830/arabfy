// Gate: no process holds state another request needs (spec 18.1, SCL-5). Under src/ it fails on
//   - a module-level Map, Set, WeakMap or WeakSet, a module-level `let`/`var`, or a setInterval/setTimeout started at
//     module scope, unless a `// disposable-cache: <reason>` comment on the line or above it says why losing it is
//     harmless. A read-only Set or Map built from its entries is a constant table, not state;
//   - a write to the disk (writeFile, appendFile, createWriteStream, mkdir, rename, rm, unlink, their Sync and promise
//     forms) outside the disk adapters (src/modules/<m>/infra/disk-*.ts) and the allowlist below;
//   - a read of process.env outside src/config.ts and the allowlist below.
// Durable state lives in Postgres or S3; a second instance would otherwise not see it.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { relative } from 'node:path';
import { listFiles } from './lib/walk.ts';

/** Files that may write to the disk besides the disk adapters, each with the reason. */
export const DISK_WRITERS: Readonly<Record<string, string>> = {};

/** Files that may read process.env besides src/config.ts, each with the reason. */
export const ENV_READERS: Readonly<Record<string, string>> = {
  'src/main.ts': 'composition root: hands process.env to loadConfig, once',
  'src/studio-runtime.ts': 'composition root of the studio: the production refusal of test seams and the workshop image name',
  'src/studio-uploads.ts': 'composition root of the upload extractor: the production refusal of a stand-in and the extract image name',
  'src/kernel/db/config.ts': 'connection settings per database role (password, direct host and port), the PG* variables of the driver; secrets are not carried in Config',
  'src/kernel/db/migrate-cli.ts': 'command line entry: the migrator connects as the database administrator named in its environment',
  'src/modules/media/infra/object-store-migrate-cli.ts': 'command line entry: loads the configuration once',
  'src/kernel/secrets/rotate-cli.ts': 'command line entry: loads the configuration once',
  'src/modules/themes/infra/data/render-session.ts': 'render session connects directly to the database with the PG* variables, as the driver does',
  'src/modules/themes/infra/gate/semaphore.ts': 'default argument of a function whose callers can pass their own environment',
  'src/modules/studio/infra/engine/overlay.ts': 'text of a Docker Compose overlay (`!!js process.env.X` is read by the compose tool), not a read here',
};

const DISK_ADAPTER = /^src\/modules\/[^/]+\/infra\/disk-[^/]+\.ts$/;
const MARKER = /disposable-cache:[ \t]*\S/;
const CONSTANT_TABLE = /:\s*Readonly(?:Set|Map)\b[^=]*=\s*new\s+(?:Set|Map)\b/;
const COLLECTION = /^(?:export\s+)?const\s+\w+[^=]*=\s*new\s+(?:Map|Set|WeakMap|WeakSet)\b/;
const MODULE_LET = /^(?:export\s+)?(?:let|var)\s/;
const MODULE_TIMER = /^(?:(?:export\s+)?(?:const|let|var)\s+\w+[^=]*=\s*)?set(?:Interval|Timeout)\(/;
const WRITES = ['writeFile', 'appendFile', 'createWriteStream', 'mkdir', 'rename', 'rm', 'unlink'].flatMap((name) => [name, `${name}Sync`]);
const FS_IMPORT = /import\s+(?:(?<named>\{[^}]*\})|(?:\*\s+as\s+)?(?<space>\w+))\s+from\s+'(?:node:)?fs(?:\/promises)?'/g;

function isComment(line: string): boolean {
  return /^\s*(?:\/\/|\/\*|\*)/.test(line);
}

function hasMarker(lines: readonly string[], index: number): boolean {
  if (MARKER.test(lines[index] ?? '')) return true;
  for (let i = index - 1; i >= 0 && isComment(lines[i] ?? ''); i -= 1) {
    if (MARKER.test(lines[i] ?? '')) return true;
  }
  return false;
}

function moduleState(file: string, lines: readonly string[]): string[] {
  const problems: string[] = [];
  lines.forEach((line, index) => {
    if (CONSTANT_TABLE.test(line)) return;
    const what = MODULE_TIMER.test(line) ? 'starts a timer at module scope' : COLLECTION.test(line) ? 'keeps a collection at module scope' : MODULE_LET.test(line) ? 'keeps a mutable variable at module scope' : undefined;
    if (what !== undefined && !hasMarker(lines, index)) {
      problems.push(`${file}:${String(index + 1)} ${what}; put it in Postgres or S3, or say why losing it is harmless with "// disposable-cache: <reason>"`);
    }
  });
  return problems;
}

/** The names under which this file can call a disk write: named imports (with their aliases) and `ns.` prefixes. */
function writeCalls(code: string): RegExp[] {
  const calls: RegExp[] = [];
  for (const match of code.matchAll(FS_IMPORT)) {
    const { named, space } = match.groups ?? {};
    if (space !== undefined) calls.push(new RegExp(String.raw`\b${space}\.(?:promises\.)?(?:${WRITES.join('|')})\(`));
    for (const item of (named ?? '').replaceAll(/[{}]/g, '').split(',')) {
      const [name, alias] = item.trim().split(/\s+as\s+/);
      if (name !== undefined && WRITES.includes(name)) calls.push(new RegExp(String.raw`(?<![.\w])${alias ?? name}\(`));
    }
  }
  return calls;
}

/** Problems found in one source file (`file` is its path from the repository root, with `/`). */
export function checkSource(file: string, source: string): string[] {
  const lines = source.split('\n');
  const problems = moduleState(file, lines);
  const code = lines.map((line) => (isComment(line) ? '' : line));
  if (!DISK_ADAPTER.test(file) && !(file in DISK_WRITERS)) {
    const calls = writeCalls(code.join('\n'));
    code.forEach((line, index) => {
      if (calls.some((call) => call.test(line))) problems.push(`${file}:${String(index + 1)} writes to the disk outside a disk adapter; durable files go to the BlobStore`);
    });
  }
  if (file !== 'src/config.ts' && !(file in ENV_READERS)) {
    code.forEach((line, index) => {
      if (/\bprocess\.env\b/.test(line)) problems.push(`${file}:${String(index + 1)} reads process.env outside src/config.ts; add the setting to the configuration`);
    });
  }
  return problems;
}

export async function run(): Promise<string[]> {
  const root = fileURLToPath(new URL('../..', import.meta.url));
  const problems: string[] = [];
  for (const abs of await listFiles(`${root}src`, ['.ts'])) {
    const file = relative(root, abs).replaceAll('\\', '/');
    problems.push(...checkSource(file, await readFile(abs, 'utf8')));
  }
  return problems;
}
