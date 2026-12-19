// THM-21: killing renders leaks nothing: the pool refills, every data source
// opened was closed or went down with its worker, and memory stays bounded (§11.6).
import { runInNewContext } from 'node:vm';
import { setFlagsFromString } from 'node:v8';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRenderPool, type RenderPool } from '../../src/modules/themes/infra/render/index.ts';
import { newCounters, readCounters, renderRequest, themeWithSection } from '../support/fake-storefront.ts';

const FAKE = new URL('../support/fake-storefront.ts', import.meta.url);
const SIZE = 4;
const KILLS = 50;
const LOOP = '{% for i in (1..10000000) %}{% endfor %}';
// --expose-gc is not available to the test runner, so the collector is
// reached through V8 flags at run time; the bound below is generous on purpose.
const MAX_HEAP_GROWTH_MB = 50;

function collectGarbage(): void {
  setFlagsFromString('--expose-gc');
  const gc: unknown = runInNewContext('gc');
  if (typeof gc === 'function') gc();
}

const heapMb = (): number => process.memoryUsage().heapUsed / (1024 * 1024);

let pool: RenderPool;
const counters = newCounters();

beforeAll(async () => {
  pool = createRenderPool({
    size: SIZE,
    dataModule: FAKE,
    renderTimeoutMs: 150,
    liquidLimits: { renderLimit: Infinity, memoryLimit: Infinity, parseLimit: 1_000_000 },
    workerExtra: { counters },
  });
  await pool.ready();
});
afterAll(async () => {
  await pool.close();
});

describe('THM-21: killing renders leaks no worker, connection or memory', () => {
  it('50 consecutive kills leave a full pool that renders normally', async () => {
    const files = themeWithSection('ok {{ shop.name }}');
    expect((await pool.render(renderRequest(files))).ok).toBe(true);
    collectGarbage();
    const before = heapMb();

    for (let i = 0; i < KILLS; i += 1) {
      // A replacement still booting would make the next render wait in the queue instead of running.
      await pool.ready();
      const result = await pool.render(renderRequest(themeWithSection(LOOP), { themeVersionId: `loop_${i % 3}` }));
      expect(result).toMatchObject({ ok: false, failure: { kind: 'timeout' } });
    }
    await pool.ready();
    expect(pool.stats().alive).toBe(SIZE);
    expect(pool.stats().killed).toBe(KILLS);
    const normal = await pool.render(renderRequest(files));
    expect(normal.ok).toBe(true);

    collectGarbage();
    expect(heapMb() - before).toBeLessThan(MAX_HEAP_GROWTH_MB);
  }, 120_000);

  it('every opened data source was closed, or its worker was terminated', async () => {
    const before = readCounters(counters);
    // One render that finishes, one whose template fails, one that is killed.
    expect((await pool.render(renderRequest(themeWithSection('fine')))).ok).toBe(true);
    expect((await pool.render(renderRequest(themeWithSection('{% include "x" %}')))).ok).toBe(false);
    const killedBefore = pool.stats().killed;
    expect((await pool.render(renderRequest(themeWithSection(LOOP)))).ok).toBe(false);
    const after = readCounters(counters);
    const kills = pool.stats().killed - killedBefore;

    expect(after.opens - before.opens).toBe(3);
    expect(after.closes - before.closes).toBe(2);
    expect(kills).toBe(1);
    // The overall books balance: opened = closed + the sources of killed workers.
    expect(after.opens).toBe(after.closes + pool.stats().killed);
  });
});
