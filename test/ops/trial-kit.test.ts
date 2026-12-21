// The trial deploy kit (ops/trial) keeps the promises that make it safe on a server shared with another product: it is named
// arabfy-trial, listens on loopback ports of its own, holds no Docker socket, has limits and log rotation, every site block of the
// Caddy file takes its certificate by DNS-01, and the env template carries no secret value and names every setting.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { readEnvSchema } from '../../tools/ops/env-reference.ts';

const root = new URL('../../', import.meta.url);
const read = (path: string): string => readFileSync(fileURLToPath(new URL(path, root)), 'utf8');
const code = (text: string): string => text.split('\n').filter((line) => !/^\s*#/u.test(line)).join('\n');

describe('the trial compose file', () => {
  const compose = code(read('ops/trial/docker-compose.trial.yml'));

  it('is the project arabfy-trial and names its images and networks with it', () => {
    expect(compose).toMatch(/^name: arabfy-trial$/mu);
    expect(compose).toContain('image: arabfy-trial-app:');
    expect(compose).toContain('arabfy-trial-core');
  });

  it('publishes only loopback ports, none of those the server already uses', () => {
    const published = [...compose.matchAll(/^\s*- "([^"]+:\d+)"$/gmu)].map((m) => m[1] ?? '');
    expect(published.length).toBeGreaterThan(0);
    for (const entry of published) expect(entry, entry).toMatch(/^127\.0\.0\.1:/u);
    for (const taken of ['22', '80', '443', '4200', '8443', '8444']) expect(compose).not.toMatch(new RegExp(`:${taken}:`, 'u'));
    expect(compose).toContain('TRIAL_PLATFORM_PORT:-8180');
    expect(compose).toContain('TRIAL_STOREFRONT_PORT:-8181');
  });

  it('mounts no Docker socket and no host path but the repository directories read-only', () => {
    expect(compose).not.toContain('docker.sock');
    for (const mount of compose.matchAll(/^\s*- (\.\.?\/[^\s]+|\/[^\s]+)$/gmu)) expect(mount[1], mount[1]).toMatch(/:ro$/u);
  });

  it('limits the CPU and memory of every service, restarts the long-lived ones and rotates their logs', () => {
    expect(compose).toMatch(/cpus: 2\n\s+mem_limit: 3g/u);
    expect(compose).toMatch(/cpus: 1\n\s+mem_limit: 2g/u);
    expect((compose.match(/restart: unless-stopped/gu) ?? []).length).toBe(2);
    expect(compose).toContain('max-size: "10m"');
    expect(compose).toContain('max-file: "5"');
    expect((compose.match(/logging: \*logging/gu) ?? []).length).toBe(2);
  });

  it('gives the program the trial settings and not the superuser password', () => {
    expect(compose).toContain('env_file: ${ARABFY_APP_ENV_FILE:-/etc/arabfy-trial/app.env}');
    expect(compose).toContain('CORE_ADDRESS: 10.231.30.10');
    expect(compose).toContain('TRUST_PROXY: ${TRUST_PROXY:?');
  });
});

describe('the Caddy file', () => {
  const caddy = code(read('ops/trial/arabfy.caddy'));

  it('takes every certificate by DNS-01 through the shared Cloudflare token', () => {
    expect(caddy).toMatch(/\(arabfy_tls\) \{\n\ttls \{\n\t\tissuer acme \{\n\t\t\tdns cloudflare \{env\.CLOUDFLARE_API_TOKEN\}/u);
    const sites = [...caddy.matchAll(/^([^\s(][^\n{]*) \{$/gmu)].map((m) => m[1]);
    expect(sites).toEqual(['arabfy.sawiha.net', 'admin.arabfy.sawiha.net', '*.shop.sawiha.net']);
    expect((caddy.match(/import arabfy_tls/gu) ?? []).length).toBe(sites.length);
  });

  it('sends the platform names to the platform listener and every store name to the storefront listener, over the core network', () => {
    expect(caddy).toMatch(/\nadmin\.arabfy\.sawiha\.net \{[^}]*\n\treverse_proxy 10\.231\.30\.10:8080/u);
    expect(caddy).toMatch(/\narabfy\.sawiha\.net \{[\s\S]*?handle \{\n\t\treverse_proxy 10\.231\.30\.10:8080/u);
    expect(caddy).toMatch(/\*\.shop\.sawiha\.net \{[^}]*\n\treverse_proxy 10\.231\.30\.10:8081/u);
    expect(caddy).not.toMatch(/on_demand|127\.0\.0\.1/u);
  });

  it('opens the E2B workshop gateway on the platform name only, and only under /_workshop/', () => {
    const gateway = [...caddy.matchAll(/reverse_proxy 10\.231\.30\.10:8092/gu)];
    expect(gateway).toHaveLength(1);
    expect(caddy).toMatch(/\narabfy\.sawiha\.net \{[\s\S]*?handle \/_workshop\/\* \{\n\t\treverse_proxy 10\.231\.30\.10:8092/u);
  });
});

describe('the env template', () => {
  const template = read('ops/trial/env.example');
  const assigned = [...template.matchAll(/^#? ?([A-Z][A-Z0-9_]*)=(.*)$/gmu)].map((m) => ({ name: m[1] ?? '', value: m[2] ?? '' }));

  it('names every setting of the program that the trial must decide, with the trial values for the switches', () => {
    const names = new Set(assigned.map((a) => a.name));
    for (const name of ['PLATFORM_DOMAIN', 'STORES_DOMAIN', 'PUBLIC_SCHEME', 'SOURCE_SALT', 'INDEXING', 'MAIL_TRANSPORT', 'MAIL_URL', 'MAIL_KEY', 'MAIL_FROM', 'WORKSHOP_PROVIDER', 'E2B_API_KEY', 'E2B_WORKSHOP_TEMPLATE', 'E2B_EXTRACT_TEMPLATE', 'WORKSHOP_PUBLIC_BASE_URL', 'TRUST_PROXY', 'MEDIA_DIR', 'JOB_CAP_USD']) expect(names, name).toContain(name);
    const inSchema = new Set(readEnvSchema(read('src/config.ts')).map((v) => v.name));
    for (const a of assigned) if (!/^(ARABFY_|POSTGRES_|BACKUP_|TRIAL_|WORKSHOP_PROVIDER|E2B_|PG)/u.test(a.name)) expect(inSchema, a.name).toContain(a.name);
    expect(template).toMatch(/^PLATFORM_DOMAIN=arabfy\.sawiha\.net$/mu);
    expect(template).toMatch(/^STORES_DOMAIN=shop\.sawiha\.net$/mu);
    expect(template).toMatch(/^INDEXING=off$/mu);
    expect(template).toMatch(/^MAIL_TRANSPORT=http$/mu);
  });

  it('holds no value for a secret', () => {
    const secrets = /PASSWORD|_KEY$|^SOURCE_SALT$|TOKEN|^MAIL_URL$/u;
    for (const a of assigned.filter((x) => secrets.test(x.name))) expect(a.value, a.name).toBe('');
  });
});
