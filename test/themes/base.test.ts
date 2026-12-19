// THM-1 (everything that needs no browser): the base theme passes the gate's
// static checks, its renders and its speed check on the sample data. The full
// eleven checks, browser included, are in base.browser.test.ts.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GATE_CHECKS, type GateResult } from '../../src/modules/themes/domain/gate-types.ts';
import { createGateDeps, runGate } from '../../src/modules/themes/infra/gate/index.ts';
import { createRenderPool, type RenderPool } from '../../src/modules/themes/infra/render/index.ts';
import { baseTheme, codesOf, failed, noBrowser, outcomeOf } from './fixtures/gate/helpers.ts';

let pool: RenderPool;
let result: GateResult;

beforeAll(async () => {
  pool = createRenderPool({ size: 2 });
  await pool.ready();
  result = await runGate(await baseTheme(), createGateDeps({ renderer: pool, browser: noBrowser }));
}, 120_000);
afterAll(async () => {
  await pool.close();
});

describe('THM-1: the base theme and the gate (without the browser)', () => {
  it('reports all eleven checks, in order', () => {
    expect(result.checks.map((c) => c.id)).toEqual([...GATE_CHECKS]);
  });

  it.each(['b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'b9', 'b10', 'b11'] as const)('passes %s on the sample data', (id) => {
    expect(codesOf(result, id)).toEqual([]);
    expect(outcomeOf(result, id)).toBe('pass');
  });

  it('fails b7 and b8 only because no browser ran, and says so', () => {
    expect(failed(result)).toEqual(['b7', 'b8']);
    expect(codesOf(result, 'b7')).toEqual(['infra.browser_unavailable']);
    expect(result.passed).toBe(false);
  });

  it('gives every check a measured time and the gate a total', () => {
    for (const check of result.checks) expect(check.ms).toBeGreaterThanOrEqual(0);
    expect(result.ms).toBeGreaterThan(0);
    expect(result.contractVersion).toBe(1);
  });
});
