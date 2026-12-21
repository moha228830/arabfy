// The E2B templates (e2b/) are made from the same files as the Docker images (docker/): this keeps the two
// from drifting apart. Nothing here builds a template or calls E2B: the builders only describe one.
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Template } from 'e2b';
import { describe, expect, it } from 'vitest';
import { EXTRACT_FILES, EXTRACT_PROGRAMS, extractTemplate } from '../../e2b/extract/template.ts';
import { E2B_SANDBOX_USER } from '../../e2b/sandbox-user.ts';
import { pinOf, WORKSHOP_FILES, workshopTemplate } from '../../e2b/workshop/template.ts';

const path = (p: string): string => fileURLToPath(new URL(`../../${p}`, import.meta.url));
const read = (p: string): string => readFileSync(path(p), 'utf8');
/** The template's steps as text. JSON.stringify of a template is '{}', so a check on it would pass on anything. */
const steps = (template: Parameters<typeof Template.toDockerfile>[0]): string => Template.toDockerfile(template);

describe('the build workshop template', () => {
  it('reads the engine pin from the Dockerfile and from nowhere else', () => {
    const pin = pinOf(read('docker/workshop/Dockerfile'));
    expect(pin.version).toMatch(/^\d+\.\d+\.\d+/u);
    expect(pin.integrity).toMatch(/^sha512-/u);
    expect(read('docker/workshop/package-lock.json')).toContain(`"integrity": "${pin.integrity}"`);
    expect(() => pinOf('FROM node:24')).toThrow(/pin/u);
  });

  it('stages only files that exist in docker/workshop, and every file the Dockerfile copies', () => {
    for (const name of WORKSHOP_FILES) expect(existsSync(path(`docker/workshop/${name}`)), name).toBe(true);
    const dockerfile = read('docker/workshop/Dockerfile');
    for (const name of ['package.json', 'package-lock.json', 'dsh-package.json', 'arabfy-tools.mjs', 'arabfy-forward.mjs']) expect(dockerfile).toContain(name);
  });

  it('describes a template without touching the network, and puts no key in it', () => {
    const template = workshopTemplate(pinOf(read('docker/workshop/Dockerfile')));
    expect(steps(template)).toContain('npm ci --omit=dev');
    expect(steps(template)).not.toMatch(/E2B_API_KEY|OPENROUTER|FAL_API_KEY/u);
  });
});

describe('the extraction template', () => {
  it('stages exactly the programs and the requirement the Dockerfile copies', () => {
    const dockerfile = read('docker/extract/Dockerfile');
    const copied = /^COPY ((?:\S+\.py ?)+)\/opt\/arabfy-extract\//mu.exec(dockerfile)?.[1]?.trim().split(/\s+/u) ?? [];
    expect(copied.toSorted()).toEqual([...EXTRACT_PROGRAMS].toSorted());
    for (const name of EXTRACT_FILES) expect(existsSync(path(`docker/extract/${name}`)), name).toBe(true);
    expect(dockerfile).toContain('--require-hashes --no-deps --only-binary=:all:');
  });

  it('describes a template with no node, no engine and no key', () => {
    const template = extractTemplate();
    expect(steps(template)).toContain('pip install');
    expect(steps(template)).not.toMatch(/E2B_API_KEY|OPENROUTER|FAL_API_KEY|dsh|npm/u);
  });
});

// E2B runs every command as its own sandbox user (`user`, uid 1001 on the node image, whose uid 1000 is
// `node`). The first trial build failed on `mkdir /work/theme: Permission denied` because /work was given
// to uid 1000. Each template must hand /work to the user the commands really run as.
describe('the work directory of both templates', () => {
  const templates = {
    workshop: () => workshopTemplate(pinOf(read('docker/workshop/Dockerfile'))),
    extract: () => extractTemplate(),
  };
  for (const [name, make] of Object.entries(templates)) {
    it(`${name}: /work belongs to the sandbox user E2B runs commands as`, () => {
      const text = steps(make());
      expect(E2B_SANDBOX_USER).toBe('user');
      expect(text).toContain(`chown ${E2B_SANDBOX_USER}:${E2B_SANDBOX_USER} /work`);
      expect(text).not.toMatch(/chown 1000/u);
    });
  }
});
