// SEC-5, the other half: the guard only helps if nothing goes around it. Every
// file in src/ that makes an outgoing request by itself (the global fetch, node's
// http or https) is named here with why it is not the guard's business. A new
// one fails this test until someone reads that reason and writes its own.
import { readFile } from 'node:fs/promises';
import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { listFilesRecursive } from '../support/list-files.ts';

const SRC = fileURLToPath(new URL('../../src/', import.meta.url));

/** File (from the repo root) -> why it may make its own requests. */
const ALLOWED: Readonly<Record<string, string>> = {
  'src/kernel/http/fetch-guard.ts': 'it is the guard',
  'src/modules/studio/infra/engine/wire.ts': 'talks to the build engine inside a workshop, an address the platform itself chose',
  'src/modules/studio/infra/tools/fal-image-provider.ts': 'one fixed provider endpoint (a setting); the picture address it returns goes through the guard',
  'src/modules/studio/infra/workshop/docker-api.ts': 'the local Docker socket, not a network address',
};

const OUTGOING = /\bglobalThis\.fetch\b|\btypeof fetch = fetch\b|^import (?!type\b)[^\n]*from 'node:https?'|\bundici\b/mu;

describe('SEC-5: every outgoing request goes through the guard or is named here', () => {
  it('finds no file that makes its own request without a reason on the list', async () => {
    const found: string[] = [];
    for (const file of (await listFilesRecursive(SRC)).filter((p) => p.endsWith('.ts'))) {
      if (OUTGOING.test(await readFile(file, 'utf8'))) found.push(`src/${relative(SRC, file).replaceAll('\\', '/')}`);
    }
    expect(found.toSorted()).toEqual(Object.keys(ALLOWED).toSorted());
  });

  it('keeps the picture download of the image provider on the guard', async () => {
    const text = await readFile(fileURLToPath(new URL('../../src/modules/studio/infra/tools/fal-image-provider.ts', import.meta.url)), 'utf8');
    expect(text).toContain("from '../../../../kernel/http/fetch-guard.ts'");
    expect(text).toContain('fetchPicture(address');
    expect(text).not.toMatch(/request\(address\b/u);
  });
});
