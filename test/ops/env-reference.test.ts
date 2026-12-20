// The environment reference (docs/ops/env.md) is generated from src/config.ts and cannot drift from it: every variable
// the settings read is in it, and the file is exactly what the generator prints. The variables read outside config.ts
// are listed in the generator and checked here against the source, so a new one cannot be added without the reference.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { envReference, OUTSIDE_CONFIG, readEnvSchema } from '../../tools/ops/env-reference.ts';

const root = new URL('../../', import.meta.url);
const read = (path: string): string => readFileSync(fileURLToPath(new URL(path, root)), 'utf8');

describe('the environment reference', () => {
  it('lists every variable of the settings schema, with its default', () => {
    const found = readEnvSchema(read('src/config.ts'));
    expect(found.map((v) => v.name)).toEqual(expect.arrayContaining(['PLATFORM_DOMAIN', 'OPENROUTER_API_KEY', 'SOURCE_SALT', 'TRUST_PROXY', 'APP_PORT']));
    expect(found.find((v) => v.name === 'APP_PORT')?.default).toBe('8080');
    expect(found.find((v) => v.name === 'SOURCE_SALT')?.optional).toBe(true);
    expect(found.find((v) => v.name === 'PLATFORM_DOMAIN')?.default).toBe('arabfy.localhost');
  });

  it('is the file in the repository, byte for byte', () => {
    expect(read('docs/ops/env.md')).toBe(envReference(read('src/config.ts')));
  });

  it('knows every other environment variable the program reads', () => {
    const named = new Set(OUTSIDE_CONFIG.map((v) => v.name));
    const used = new Set<string>();
    for (const file of ['src/studio-runtime.ts', 'src/studio-uploads.ts', 'src/kernel/db/config.ts', 'src/modules/admin/infra/promote-cli.ts']) {
      for (const m of read(file).matchAll(/process\.env\['([A-Z][A-Z0-9_]+)'\]/gu)) used.add(m[1] ?? '');
    }
    for (const name of used) if (name !== 'NODE_ENV') expect(named, name).toContain(name);
  });
});
