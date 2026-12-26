// Gate (spec 18.4, APP-5): an app never touches the database, a module's infrastructure or the disk. An app is a file under
// `src/apps/`; the framework hands it its settings, its keys and one guarded door out, and that is all it has. The gate fails on
// an import, in any file there, of
//   - the database: the kernel's `db` folder, `pg`, `kysely`, a Postgres client;
//   - a module's infrastructure (`modules/<m>/infra/…`), or any inside file of a module: an app uses a module only through its
//     `index.ts`, and only for the types it implements;
//   - the keys' vault (`kernel/secrets`): an app is given the keys it needs, it does not go and get them;
//   - the disk (`node:fs`, `node:fs/promises`, `fs`), nor a child process or a raw socket (`node:child_process`, `node:net`,
//     `node:http`, `node:https`, `node:dgram`, `node:tls`): the only way out is the door it is given.
import { readFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanImports } from './lib/imports.ts';
import { listFiles } from './lib/walk.ts';

const FORBIDDEN_PACKAGES: readonly string[] = ['pg', 'pg-pool', 'pg-native', 'postgres', 'kysely', 'mysql2', 'better-sqlite3', 'sqlite3', 'ioredis', 'redis'];
const FORBIDDEN_NODE: readonly string[] = ['fs', 'fs/promises', 'child_process', 'net', 'http', 'https', 'http2', 'dgram', 'tls', 'worker_threads', 'cluster', 'vm'];

function nodeName(specifier: string): string | undefined {
  const bare = specifier.startsWith('node:') ? specifier.slice(5) : specifier;
  return FORBIDDEN_NODE.includes(bare) ? bare : undefined;
}

export async function check(rootDir: string): Promise<string[]> {
  const srcDir = join(rootDir, 'src');
  const appsDir = join(srcDir, 'apps');
  const files = await listFiles(appsDir, ['.ts']);
  const problems: string[] = [];
  for (const file of files) {
    const where = relative(rootDir, file).split(sep).join('/');
    for (const { specifier, line } of scanImports(await readFile(file, 'utf8'))) {
      const at = `${where}:${String(line)} imports ${specifier}`;
      if (!specifier.startsWith('.')) {
        const node = nodeName(specifier);
        if (node !== undefined) problems.push(`${at}: an app has no ${node}; it works through the door it is given`);
        else if (FORBIDDEN_PACKAGES.includes(specifier) || FORBIDDEN_PACKAGES.some((p) => specifier.startsWith(`${p}/`))) problems.push(`${at}: an app never touches a database`);
        continue;
      }
      const target = relative(srcDir, resolve(dirname(file), specifier.replace(/\.js$/u, '.ts'))).split(sep).join('/');
      if (target.startsWith('..')) {
        problems.push(`${at}: an app imports nothing from outside src/`);
        continue;
      }
      const parts = target.split('/');
      if (parts[0] === 'kernel' && (parts[1] === 'db' || parts[1] === 'secrets')) problems.push(`${at}: an app never touches the database or the keys' vault; it is handed its settings and its keys`);
      else if (parts[0] === 'modules' && !(parts.length === 3 && parts[2] === 'index.ts') && !(parts.length === 3 && parts[2] === 'index')) problems.push(`${at}: an app reaches a module only through modules/<module>/index.ts`);
      else if (parts[0] === 'compose' || parts[0] === 'main.ts') problems.push(`${at}: an app does not reach the composition root`);
    }
  }
  return problems;
}

export async function run(): Promise<string[]> {
  return check(fileURLToPath(new URL('../..', import.meta.url)));
}
