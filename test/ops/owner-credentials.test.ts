// The running program holds no password of a database role that owns the tables or of the superuser (audit 2026-12-28):
// either can lift row-level security for every store. Only the one-off tools get them, from compose.env.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { refuseOwnerCredentials } from '../../src/config.ts';

const read = (path: string): string => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

describe('the program and the owners of the database', () => {
  it.each(['ARABFY_MIGRATOR_PASSWORD', 'ARABFY_ADMIN_PASSWORD', 'POSTGRES_PASSWORD'])('refuses to start in production with %s in its environment', (name) => {
    expect(() => refuseOwnerCredentials({ NODE_ENV: 'production', [name]: 'x' })).toThrow(new RegExp(name, 'u'));
  });

  it('starts without them, and an empty value counts as absent', () => {
    expect(() => refuseOwnerCredentials({ NODE_ENV: 'production', ARABFY_APP_PASSWORD: 'x', ARABFY_MIGRATOR_PASSWORD: '' })).not.toThrow();
  });

  it('lets a developer machine keep them', () => {
    expect(() => refuseOwnerCredentials({ NODE_ENV: 'development', POSTGRES_PASSWORD: 'x' })).not.toThrow();
  });

  it('keeps them out of the trial app.env template, and gives them to the tools service from compose.env', () => {
    const template = read('ops/trial/env.example');
    const appEnv = template.slice(template.indexOf('#### FILE: app.env'));
    for (const name of ['ARABFY_MIGRATOR_PASSWORD', 'ARABFY_ADMIN_USER', 'ARABFY_ADMIN_PASSWORD', 'POSTGRES_PASSWORD']) expect(appEnv, name).not.toMatch(new RegExp(`^#? ?${name}=`, 'mu'));
    const compose = read('ops/trial/docker-compose.trial.yml');
    const tools = compose.slice(compose.indexOf('\n  tools:'), compose.indexOf('\nnetworks:'));
    expect(tools).toContain('ARABFY_MIGRATOR_PASSWORD: ${ARABFY_MIGRATOR_PASSWORD:?}');
    expect(tools).toContain('ARABFY_ADMIN_PASSWORD: ${POSTGRES_PASSWORD:?}');
    const app = compose.slice(compose.indexOf('\n  app:'), compose.indexOf('\n  tools:'));
    expect(app).not.toMatch(/MIGRATOR_PASSWORD|ADMIN_PASSWORD|POSTGRES_PASSWORD/u);
  });

  it('calls the refusal before anything starts', () => {
    expect(read('src/main.ts')).toMatch(/refuseOwnerCredentials\(process\.env\);\n\s+const config = loadConfig\(process\.env\);/u);
  });
});
