// The panel and admin pages forbid eval in their policy, and Zod probes `new Function` the first time a schema
// is built unless `z.config({ jitless: true })` ran before. That probe alone is reported as a policy violation
// (m7: four new schema files skipped the setup and three browser runs logged `script-src eval`). So every file of
// those apps that imports zod must import its app's zod-setup first, before zod itself.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '../..');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

const IMPORT = /^import\s.*?from\s+'([^']+)';|^import\s+'([^']+)';/;

function importsOf(text: string): string[] {
  return text.split('\n').flatMap((line) => {
    const found = IMPORT.exec(line.trim());
    return found === null ? [] : [found[1] ?? found[2] ?? ''];
  });
}

describe.each(['apps/panel/src', 'apps/admin/src'])('%s', (app) => {
  const files = sources(join(ROOT, app)).filter((file) => !file.endsWith('zod-setup.ts'));
  const users = files.filter((file) => importsOf(readFileSync(file, 'utf8')).includes('zod'));

  it('has a zod-setup that switches the compiled parsers off', () => {
    if (users.length === 0) return;
    const setups = sources(join(ROOT, app)).filter((file) => file.endsWith('zod-setup.ts'));
    expect(setups.map((file) => relative(ROOT, file))).toHaveLength(1);
    expect(readFileSync(setups[0] ?? '', 'utf8')).toContain('z.config({ jitless: true })');
  });

  it('imports zod-setup before zod in every file that builds schemas', () => {
    const late = users.filter((file) => {
      const imports = importsOf(readFileSync(file, 'utf8'));
      const setup = imports.findIndex((spec) => spec.endsWith('zod-setup.ts'));
      return setup === -1 || setup > imports.indexOf('zod');
    });
    expect(late.map((file) => relative(ROOT, file).replaceAll('\\', '/'))).toEqual([]);
  });
});
