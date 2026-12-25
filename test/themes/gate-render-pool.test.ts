// R7 (gate under load): the gate renders with a pool whose limits are a gate's, so a server busy with other work does
// not fail a valid save, while a runaway template is still cut off from outside, and the shopper's pool keeps its 2 s.
import { afterEach, describe, expect, it } from 'vitest';
import { LIMITS } from '../../src/modules/themes/domain/contract.ts';
import { createGateRenderPool, createRenderPool, GATE_RENDER_LIMITS, type RenderPool } from '../../src/modules/themes/infra/render/index.ts';
import { gateLimitsHold } from '../../src/modules/themes/infra/render/gate-pool.ts';
import { renderRequest, themeWithSection } from '../support/fake-storefront.ts';

const FAKE = new URL('../support/fake-storefront.ts', import.meta.url);
const NO_COOPERATIVE_LIMITS = { renderLimit: Infinity, memoryLimit: Infinity, parseLimit: 1_000_000 } as const;
const EMPTY_BODY = '{% for i in (1..100000) %}{% for j in (1..100000) %}{% endfor %}{% endfor %}';

const pools: RenderPool[] = [];
afterEach(async () => {
  await Promise.all(pools.splice(0).map((pool) => pool.close()));
});
const open = async (pool: RenderPool): Promise<RenderPool> => {
  pools.push(pool);
  await pool.ready();
  return pool;
};

/**
 * A template whose render takes about `ms` here, found by growing a loop; null when it never got that slow. It is timed
 * without the cooperative limit, as the shopper's pool below renders it: checking that limit slows a render, so a loop
 * timed with it on can finish under the shopper's 2 s once the check is off, and the test would prove nothing.
 */
async function loopTakingAbout(ms: number): Promise<{ readonly body: string; readonly took: number }> {
  const probe = await open(createRenderPool({ size: 1, dataModule: FAKE, renderTimeoutMs: 20_000, liquidLimits: NO_COOPERATIVE_LIMITS }));
  // The work grows in the outer loop and the inner range stays 20,000 long: a range is built in memory, so one flat
  // loop long enough for a fast machine runs the worker out of memory before it runs past the time asked.
  for (let outer = 1; outer <= 1 << 16; outer *= 2) {
    const body = `{% for i in (1..${String(outer)}) %}{% for j in (1..20000) %}{% endfor %}{% endfor %}`;
    const started = performance.now();
    const result = await probe.render(renderRequest(themeWithSection(body)));
    const took = performance.now() - started;
    if (!result.ok) throw new Error(`the probe render failed at ${String(outer)} × 20,000 after ${String(Math.round(took))} ms: ${JSON.stringify(result.failure)}`);
    if (took >= ms) return { body, took };
  }
  throw new Error(`this machine never rendered a loop past ${String(ms)} ms`);
}

describe('the gate\'s render limits', () => {
  it('keep the order that protects: the cooperative limit under the kill timer, the timer over the shopper\'s, inside the gate\'s budget', () => {
    expect(gateLimitsHold()).toBe(true);
    expect(GATE_RENDER_LIMITS.renderTimeoutMs).toBeGreaterThan(LIMITS.renderTimeoutMs);
    expect(GATE_RENDER_LIMITS.renderTimeoutMs).toBeLessThan(LIMITS.gateTotalMs / 4);
  });

  it('a render that is slow but valid (past the shopper\'s 2 s) passes in the gate\'s pool and is killed in the shopper\'s', async () => {
    const slow = await loopTakingAbout(LIMITS.renderTimeoutMs + 300);
    expect(slow.took).toBeLessThan(GATE_RENDER_LIMITS.renderTimeoutMs - 1000);
    const request = renderRequest(themeWithSection(slow.body));
    const gate = await open(createGateRenderPool({ dataModule: FAKE }));
    const shopper = await open(createRenderPool({ size: 1, dataModule: FAKE, liquidLimits: NO_COOPERATIVE_LIMITS }));
    expect((await shopper.render(request)).ok).toBe(false);
    expect((await gate.render(request)).ok).toBe(true);
  }, 120_000);

  it('a runaway template is still killed from outside, in a gate pool, and the pool is whole again after', async () => {
    const gate = await open(createGateRenderPool({ dataModule: FAKE, renderTimeoutMs: 600, liquidLimits: NO_COOPERATIVE_LIMITS }));
    const killed = await gate.render(renderRequest(themeWithSection(EMPTY_BODY)));
    expect(killed.ok).toBe(false);
    if (!killed.ok) expect(killed.failure).toEqual({ kind: 'timeout' });
    await gate.ready();
    expect((await gate.render(renderRequest(themeWithSection('fine')))).ok).toBe(true);
  }, 60_000);

  it('with the cooperative limit on, a runaway loop ends before the kill timer of the gate', async () => {
    const gate = await open(createGateRenderPool({ dataModule: FAKE, renderTimeoutMs: 4000, liquidLimits: { renderLimit: 800 } }));
    const started = performance.now();
    const result = await gate.render(renderRequest(themeWithSection(EMPTY_BODY)));
    expect(result.ok).toBe(false);
    expect(performance.now() - started).toBeLessThan(4000);
  }, 60_000);
});
