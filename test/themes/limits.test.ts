// THM-4: a theme that runs forever is killed from outside at the timeout, and a
// request for another store at the same moment is not slowed (spec §11.6, §16).
import { afterEach, describe, expect, it } from 'vitest';
import { LIMITS } from '../../src/modules/themes/domain/contract.ts';
import type { RenderResult } from '../../src/modules/themes/domain/render-types.ts';
import { createRenderPool, type RenderPool } from '../../src/modules/themes/infra/render/index.ts';
import { renderRequest, themeWithSection } from '../support/fake-storefront.ts';

const FAKE = new URL('../support/fake-storefront.ts', import.meta.url);
// liquidjs' own limits switched off: they would end these loops first, and this
// file tests the external timer that must hold even when they fail (CVE class, §11.6).
const NO_COOPERATIVE_LIMITS = { renderLimit: Infinity, memoryLimit: Infinity, parseLimit: 1_000_000 } as const;

const NESTED = '{% for i in (1..10000000) %}{% for j in (1..10000000) %}{% endfor %}{% endfor %}';
// Nested so it can never finish on any machine: one flat loop of 10 million
// finished inside the timeout on a fast CI processor, so the test proved nothing there.
const EMPTY_BODY = '{% for i in (1..100000) %}{% for j in (1..100000) %}{% endfor %}{% endfor %}';
const INFLATED_DATE = '{% for i in (1..100) %}{{ "now" | date: "%100000000N" | size }}{% endfor %}';

let pool: RenderPool | undefined;
afterEach(async () => {
  await pool?.close();
  pool = undefined;
});

async function timed(run: Promise<RenderResult>): Promise<{ result: RenderResult; ms: number }> {
  const start = performance.now();
  const result = await run;
  return { result, ms: performance.now() - start };
}

describe('THM-4: runaway renders are killed at the timeout', () => {
  it.each([
    ['a nested huge loop', NESTED],
    ['an empty-body loop', EMPTY_BODY],
    ['an inflated date filter', INFLATED_DATE],
  ])('%s is killed while another store renders in its normal time', async (_name, body) => {
    pool = createRenderPool({ size: 3, dataModule: FAKE, liquidLimits: NO_COOPERATIVE_LIMITS });
    await pool.ready();
    // Warm the engine caches so the timing below is the steady state.
    const warm = themeWithSection('hello');
    expect((await pool.render(renderRequest(warm, { data: { kind: 'store', storeId: 'other' } }))).ok).toBe(true);

    const killer = timed(pool.render(renderRequest(themeWithSection(body), { data: { kind: 'store', storeId: 'attacker' } })));
    const neighbour = timed(pool.render(renderRequest(warm, { data: { kind: 'store', storeId: 'other' } })));

    const [{ result: killed, ms: killMs }, { result: normal, ms: normalMs }] = await Promise.all([killer, neighbour]);
    expect(killed.ok).toBe(false);
    if (!killed.ok) expect(killed.failure).toEqual({ kind: 'timeout' });
    expect(killMs).toBeGreaterThanOrEqual(LIMITS.renderTimeoutMs - 50);
    expect(killMs).toBeLessThan(LIMITS.renderTimeoutMs + 700);
    expect(normal.ok).toBe(true);
    expect(normalMs).toBeLessThan(500);
  });

  it('with liquidjs limits on, a runaway loop still ends in time and never succeeds', async () => {
    pool = createRenderPool({ size: 2, dataModule: FAKE });
    await pool.ready();
    const { result, ms } = await timed(pool.render(renderRequest(themeWithSection(EMPTY_BODY))));
    expect(result.ok).toBe(false);
    expect(ms).toBeLessThan(LIMITS.renderTimeoutMs + 700);
  });

  it('a killed worker is replaced, so the pool is full again and renders', async () => {
    pool = createRenderPool({ size: 2, dataModule: FAKE, renderTimeoutMs: 200, liquidLimits: NO_COOPERATIVE_LIMITS });
    await pool.ready();
    const killed = await pool.render(renderRequest(themeWithSection(EMPTY_BODY)));
    expect(killed.ok).toBe(false);
    await pool.ready();
    expect(pool.stats().alive).toBe(2);
    expect((await pool.render(renderRequest(themeWithSection('fine')))).ok).toBe(true);
  });

  it('a request that waits in the queue too long resolves as a timeout without running', async () => {
    pool = createRenderPool({ size: 1, dataModule: FAKE, renderTimeoutMs: 300, liquidLimits: NO_COOPERATIVE_LIMITS });
    await pool.ready();
    const first = pool.render(renderRequest(themeWithSection(EMPTY_BODY)));
    const second = pool.render(renderRequest(themeWithSection('hi')));
    const results = await Promise.all([first, second]);
    expect(results[0].ok).toBe(false);
    expect(results[1].ok).toBe(false);
  });

  it('close resolves pending renders as timeout and later renders too', async () => {
    pool = createRenderPool({ size: 1, dataModule: FAKE, liquidLimits: NO_COOPERATIVE_LIMITS });
    await pool.ready();
    const pending = pool.render(renderRequest(themeWithSection(EMPTY_BODY)));
    await new Promise((r) => setTimeout(r, 100));
    await pool.close();
    const result = await pending;
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.failure).toEqual({ kind: 'timeout' });
    const after = await pool.render(renderRequest(themeWithSection('x')));
    expect(after.ok).toBe(false);
  });
});
