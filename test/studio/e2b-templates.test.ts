// The E2B templates (e2b/) are made from the same files as the Docker images (docker/): this keeps the two
// from drifting apart. Nothing here builds a template or calls E2B: the builders only describe one.
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { EXTRACT_FILES, EXTRACT_PROGRAMS, extractTemplate } from '../../e2b/extract/template.ts';
import { pinOf, WORKSHOP_FILES, workshopTemplate } from '../../e2b/workshop/template.ts';

const path = (p: string): string => fileURLToPath(new URL(`../../${p}`, import.meta.url));
const read = (p: string): string => readFileSync(path(p), 'utf8');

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
    expect(JSON.stringify(template)).not.toMatch(/E2B_API_KEY|OPENROUTER|FAL_API_KEY/u);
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
    expect(JSON.stringify(template)).not.toMatch(/E2B_API_KEY|OPENROUTER|FAL_API_KEY|dsh|npm/u);
  });
});
