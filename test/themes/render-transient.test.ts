// A database that is busy or gone is not the theme's fault and not a bug: the
// render says so (`data`, `transient`), so the storefront can answer 503 and
// ask the visitor to come back (spec 11.6, 15). A bug stays a bug.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RenderFailure } from '../../src/modules/themes/domain/render-types.ts';
import { createRenderPool, type RenderPool } from '../../src/modules/themes/infra/render/index.ts';
import { renderRequest, themeWithSection } from '../support/fake-storefront.ts';

const DATA = new URL('./render-transient-data.ts', import.meta.url);
const FILES = themeWithSection('shop {{ shop.name }}');

let pool: RenderPool;
beforeAll(async () => {
  pool = createRenderPool({ size: 1, dataModule: DATA });
  await pool.ready();
});
afterAll(async () => {
  await pool.close();
});

async function failureOf(storeId: string): Promise<RenderFailure> {
  const result = await pool.render(renderRequest(FILES, { themeVersionId: 'transient', data: { kind: 'store', storeId } }));
  if (result.ok) throw new Error(`${storeId} rendered`);
  return result.failure;
}

describe('a busy or lost database is a transient data failure', () => {
  it.each(['statement-timeout', 'too-many-clients', 'admin-shutdown', 'lost-connection', 'reset-socket'])('%s while a page is read', async (storeId) => {
    expect(await failureOf(storeId)).toMatchObject({ kind: 'data', transient: true });
  });

  it.each(['open-refused', 'open-too-many'])('%s while the data is opened', async (storeId) => {
    expect(await failureOf(storeId)).toMatchObject({ kind: 'data', transient: true });
  });
});

describe('a bug is not mistaken for a busy database', () => {
  it.each(['undefined-table', 'plain-bug'])('%s stays a liquid failure, not transient', async (storeId) => {
    const failure = await failureOf(storeId);
    expect(failure.kind).toBe('liquid');
    expect(failure).not.toHaveProperty('transient');
  });

  it('a failure to open the data that is not about the connection is a plain data failure', async () => {
    const failure = await failureOf('open-bug');
    expect(failure).toMatchObject({ kind: 'data', message: 'the opener is broken' });
    expect(failure).not.toHaveProperty('transient');
  });
});

describe("liquidjs' own render limit is a time limit, so running out of it is a timeout", () => {
  // The limit counts wall-clock time, waiting for the database included: under load a perfectly good page can run past it.
  const LIMITS_ON = { renderLimit: 100, memoryLimit: Infinity, parseLimit: 1_000_000 };
  let limited: RenderPool;
  beforeAll(async () => {
    limited = createRenderPool({ size: 1, dataModule: DATA, liquidLimits: LIMITS_ON });
    await limited.ready();
  });
  afterAll(async () => {
    await limited.close();
  });

  it('a page that waits on a slow database past the limit is a timeout (503), not a theme error (500)', async () => {
    const result = await limited.render(renderRequest(FILES, { themeVersionId: 'slow', data: { kind: 'store', storeId: 'slow-data' } }));
    expect(result).toMatchObject({ ok: false, failure: { kind: 'timeout' } });
  });


  it('other liquidjs limits stay theme errors: the memory limit is a liquid failure', async () => {
    const small = createRenderPool({ size: 1, dataModule: DATA, liquidLimits: { renderLimit: Infinity, memoryLimit: 1000, parseLimit: 1_000_000 } });
    try {
      await small.ready();
      const big = themeWithSection("{% assign s = 'x' | append: 'yyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy' %}{% for i in (1..200) %}{% assign s = s | append: s %}{% endfor %}{{ s | size }}");
      const result = await small.render(renderRequest(big, { themeVersionId: 'memory', data: { kind: 'store', storeId: 'fake' } }));
      expect(result).toMatchObject({ ok: false, failure: { kind: 'liquid' } });
    } finally {
      await small.close();
    }
  });
});
