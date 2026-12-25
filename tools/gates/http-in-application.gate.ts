// Spec 18.2 (PLT-8): the application layer knows nothing of HTTP. A file under
// `src/modules/*/application/` may not load the web framework, node's HTTP
// servers, a module's `http/` folder, or a kernel HTTP helper that itself loads
// the framework. Pure helpers that happen to live in `src/kernel/http/` (URL
// building, subdomain rules) stay usable. There is no allowlist: none is needed.
import { readFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanImports } from './lib/imports.ts';
import { listFiles } from './lib/walk.ts';

const FRAMEWORK = /^(hono|hono\/.*|@hono\/.*|node:https?|node:http2)$/u;

const posix = (path: string): string => path.split(sep).join('/');

async function loadsFramework(abs: string, cache: Map<string, boolean>): Promise<boolean> {
  const known = cache.get(abs);
  if (known !== undefined) return known;
  let source: string;
  try {
    source = await readFile(abs, 'utf8');
  } catch {
    cache.set(abs, false);
    return false;
  }
  const result = scanImports(source).some((ref) => FRAMEWORK.test(ref.specifier));
  cache.set(abs, result);
  return result;
}

export async function check(rootDir: string): Promise<string[]> {
  const problems: string[] = [];
  const cache = new Map<string, boolean>();
  for (const abs of await listFiles(join(rootDir, 'src/modules'), ['.ts'])) {
    const file = posix(relative(rootDir, abs));
    if (!/^src\/modules\/[^/]+\/application\//u.test(file)) continue;
    for (const ref of scanImports(await readFile(abs, 'utf8'))) {
      if (FRAMEWORK.test(ref.specifier)) {
        problems.push(`${file}:${ref.line} loads ${ref.specifier}: the application layer takes plain values, the http layer reads requests`);
        continue;
      }
      if (!ref.specifier.startsWith('.')) continue;
      const target = posix(relative(rootDir, resolve(dirname(abs), ref.specifier)));
      if (/^src\/modules\/[^/]+\/http\//u.test(target)) {
        problems.push(`${file}:${ref.line} loads ${target} from the http layer: move what it needs into application or domain`);
      } else if (target.startsWith('src/kernel/http/') && (await loadsFramework(join(rootDir, target), cache))) {
        problems.push(`${file}:${ref.line} loads ${target}, which loads the web framework`);
      }
    }
  }
  return problems;
}

export async function run(): Promise<string[]> {
  return check(fileURLToPath(new URL('../..', import.meta.url)));
}
