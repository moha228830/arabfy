// SCL-5 (spec 18.1): no process holds what another request needs. The gate refuses state kept in a module, a write
// to the disk outside the disk adapters, and a read of the environment outside the configuration.
import { describe, expect, it } from 'vitest';
import { checkSource, run } from '../../tools/gates/statelessness.gate.ts';

const SERVICE = 'src/modules/orders/application/place.ts';

describe('statelessness gate', () => {
  it('passes the real tree', async () => {
    expect(await run()).toEqual([]);
  });

  it.each([
    ['a module-level Map', 'const seen = new Map<string, number>();'],
    ['an exported Set', 'export const ids = new Set<string>();'],
    ['a WeakMap', 'const owners = new WeakMap<object, string>();'],
    ['a WeakSet', 'const done = new WeakSet<object>();'],
    ['a module-level let', 'let current: Database | undefined;'],
    ['a module-level setInterval', 'setInterval(() => sweep(), 1000);'],
    ['a timer kept in a constant', 'const timer = setTimeout(() => sweep(), 1000);'],
    ['a Set that only looks constant: empty and writable', 'const SERVED: Set<string> = new Set();'],
    ['a comment that names no reason', '// disposable-cache:\nconst seen = new Map<string, number>();'],
  ])('refuses %s', (_what, source) => {
    expect(checkSource(SERVICE, source)).toHaveLength(1);
  });

  it.each([
    ['above', '// disposable-cache: rebuilt from the table on the next miss\nconst seen = new Map<string, number>();'],
    ['on the line', 'const seen = new Map<string, number>(); // disposable-cache: rebuilt from the table on a miss'],
    ['at the end of a comment block', '// What it keeps.\n// disposable-cache: only a speed-up\n// and nothing else.\nlet shared: Pool | undefined;'],
  ])('accepts state with a disposable-cache reason %s', (_where, source) => {
    expect(checkSource(SERVICE, source)).toEqual([]);
  });

  it('accepts a constant table: a read-only Set or Map built from its entries', () => {
    expect(checkSource(SERVICE, "const SERVED: ReadonlySet<string> = new Set(['active', 'pending_review']);")).toEqual([]);
    expect(checkSource(SERVICE, "export const TYPES: ReadonlyMap<string, string> = new Map([\n  ['a', 'b'],\n]);")).toEqual([]);
  });

  it('accepts a Map or a let inside a function, a class or a type', () => {
    expect(checkSource(SERVICE, 'export function f() {\n  const seen = new Map<string, number>();\n  let n = 0;\n  return [seen, n];\n}')).toEqual([]);
  });

  it.each([
    ["a named import of writeFile", "import { writeFile } from 'node:fs/promises';\nawait writeFile(a, b);"],
    ['a sync form', "import { mkdirSync } from 'node:fs';\nmkdirSync(a);"],
    ['an aliased import', "import { rm as remove } from 'node:fs/promises';\nawait remove(a);"],
    ['a namespace call', "import * as fs from 'node:fs';\nfs.createWriteStream(a);"],
    ['a promises call', "import fs from 'node:fs';\nawait fs.promises.unlink(a);"],
  ])('refuses %s outside the disk adapters', (_what, source) => {
    expect(checkSource(SERVICE, source)).toHaveLength(1);
  });

  it('lets a disk adapter write, and any file read', () => {
    expect(checkSource('src/modules/media/infra/disk-files.ts', "import { writeFile } from 'node:fs/promises';\nawait writeFile(a, b);")).toEqual([]);
    expect(checkSource(SERVICE, "import { readFile, readdir } from 'node:fs/promises';\nawait readFile(a);")).toEqual([]);
  });

  it('refuses process.env outside the configuration, and accepts it inside', () => {
    expect(checkSource(SERVICE, "const mode = process.env['MODE'];")).toHaveLength(1);
    expect(checkSource(SERVICE, 'const mode = process.env.MODE;')).toHaveLength(1);
    expect(checkSource('src/config.ts', "const mode = process.env['MODE'];")).toEqual([]);
  });

  it('ignores the words in a comment', () => {
    expect(checkSource(SERVICE, '// reads process.env and calls writeFile\n/* let x = new Map() */')).toEqual([]);
  });
});
