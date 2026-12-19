// TEN-5: a route with an id that the TEN-4 test does not cover fails the build.
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { hasIdParam, paramsOf } from '../../src/kernel/http/routes.ts';
import { createFixture } from '../support/http-fixture.ts';
import { EXPLICIT_COVERAGE, coverageProblems } from '../support/route-coverage.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const ORDERS = 'GET /v1/orders/:orderId';

async function withOrdersRoute() {
  // Bare: the check is judged on this one route, not on the modules' routes (those are judged above).
  const fx = await createFixture({
    bare: true,
    extra: [(routes) => routes.get('/v1/orders/:orderId', { kind: 'principal' }, () => ({ ok: true }))],
  });
  const routes = fx.routes();
  await fx.server.close();
  return routes;
}

async function inTempRepo<T>(files: Readonly<Record<string, string>>, run: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'ten5-'));
  try {
    await mkdir(join(dir, 'test'));
    for (const [name, text] of Object.entries(files)) await writeFile(join(dir, name), text);
    return await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe('routes with an id', () => {
  it('are all covered by TEN-4 or named with the test that covers them', async () => {
    const fx = await createFixture();
    const problems = await coverageProblems(fx.routes(), EXPLICIT_COVERAGE, ROOT);
    await fx.server.close();
    expect(problems).toEqual([]);
  });

  it.each([
    ['/v1/orders/:orderId', true],
    ['/v1/orders/:id', true],
    ['/v1/files/:path', false],
    ['/v1/me', false],
  ])('are recognised by their param names: %s', (path, expected) => {
    expect(hasIdParam({ params: paramsOf(path) })).toBe(expected);
  });

  describe('the check itself', () => {
    it('fails for a principal-level route with an id that nothing asks', async () => {
      const problems = await coverageProblems(await withOrdersRoute(), {}, ROOT);
      expect(problems).toEqual([expect.stringContaining(ORDERS)]);
    });

    it('passes once a test that mentions the route is named', async () => {
      const problems = await inTempRepo({ 'test/orders.test.ts': `it('${ORDERS} from another store is 404', () => {});\n` }, async (dir) =>
        coverageProblems(await withOrdersRoute(), { [ORDERS]: 'test/orders.test.ts' }, dir),
      );
      expect(problems).toEqual([]);
    });

    it('fails when the named test does not mention the route', async () => {
      const problems = await inTempRepo({ 'test/other.test.ts': "it('something else', () => {});\n" }, async (dir) =>
        coverageProblems(await withOrdersRoute(), { [ORDERS]: 'test/other.test.ts' }, dir),
      );
      expect(problems).toEqual([expect.stringContaining('does not mention')]);
    });

    it('fails when the named test does not exist', async () => {
      const problems = await inTempRepo({}, async (dir) => coverageProblems(await withOrdersRoute(), { [ORDERS]: 'test/missing.test.ts' }, dir));
      expect(problems).toEqual([expect.stringContaining('does not exist')]);
    });

    it('fails when a route named as covered is no longer registered', async () => {
      const problems = await inTempRepo({ 'test/orders.test.ts': `${ORDERS}\n` }, async (dir) =>
        coverageProblems(await withOrdersRoute(), { [ORDERS]: 'test/orders.test.ts', 'GET /v1/gone/:goneId': 'test/orders.test.ts' }, dir),
      );
      expect(problems).toEqual([expect.stringContaining('not a registered route')]);
    });
  });
});
