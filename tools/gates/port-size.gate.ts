// Spec 18.2 (PLT-8): a port is a small promise. An interface in an application
// port file (`*port*.ts` under `application/`) declares at most MAX_METHODS methods.
// The ports that were already larger are listed in tools/gates/port-size-allowlist.json as
//   [{ "file": "src/…/ports.ts", "interface": "Name", "methods": 43, "reason": "…" }]
// and may only shrink: more methods than recorded is an error, and so is fewer (the
// record is then lowered, so what was won stays won). An entry needs a reason, and an
// entry whose interface is gone or back under the limit is an error.
import { readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { interfaceMethods } from './lib/interfaces.ts';
import { listFiles } from './lib/walk.ts';

export const MAX_METHODS = 20;
export const ALLOWLIST = 'tools/gates/port-size-allowlist.json';

const Entry = z.object({
  file: z.string().min(1),
  interface: z.string().min(1),
  methods: z.number().int().positive(),
  reason: z.string().trim().min(1),
});

export type PortSizeEntry = z.infer<typeof Entry>;

export async function readPortAllowlist(rootDir: string): Promise<{ entries: PortSizeEntry[]; problems: string[] }> {
  let raw: string;
  try {
    raw = await readFile(join(rootDir, ALLOWLIST), 'utf8');
  } catch {
    return { entries: [], problems: [] };
  }
  const parsed = z.array(Entry).safeParse(JSON.parse(raw));
  if (!parsed.success) return { entries: [], problems: [`${ALLOWLIST}: every entry needs file, interface, methods and a reason`] };
  return { entries: parsed.data, problems: [] };
}

const isPortFile = (path: string): boolean => path.includes('/application/') && /port[s]?\.ts$/u.test(path.split('/').at(-1) ?? '');

export async function check(rootDir: string): Promise<string[]> {
  const { entries, problems } = await readPortAllowlist(rootDir);
  const allowed = new Map(entries.map((e) => [`${e.file}#${e.interface}`, e]));
  const seen = new Set<string>();
  for (const abs of await listFiles(join(rootDir, 'src'), ['.ts'])) {
    const file = relative(rootDir, abs).split(sep).join('/');
    if (!isPortFile(file)) continue;
    for (const found of interfaceMethods(await readFile(abs, 'utf8'))) {
      const key = `${file}#${found.name}`;
      const entry = allowed.get(key);
      if (entry !== undefined) seen.add(key);
      if (found.methods <= MAX_METHODS) {
        if (entry !== undefined) problems.push(`${file}:${found.line} ${found.name} is back to ${found.methods} methods: remove it from ${ALLOWLIST}`);
      } else if (entry === undefined) {
        problems.push(`${file}:${found.line} ${found.name} declares ${found.methods} methods (limit ${MAX_METHODS}): split the port by what its callers need`);
      } else if (found.methods > entry.methods) {
        problems.push(`${file}:${found.line} ${found.name} grew to ${found.methods} methods (recorded ${entry.methods}): an allowed port may only shrink`);
      } else if (found.methods < entry.methods) {
        problems.push(`${file}:${found.line} ${found.name} shrank to ${found.methods} methods: lower its record in ${ALLOWLIST} to ${found.methods}`);
      }
    }
  }
  for (const key of allowed.keys()) {
    if (!seen.has(key)) problems.push(`${ALLOWLIST}: ${key} no longer exists: remove the entry`);
  }
  return problems;
}

export async function run(): Promise<string[]> {
  return check(fileURLToPath(new URL('../..', import.meta.url)));
}
