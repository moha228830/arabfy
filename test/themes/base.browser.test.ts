// THM-1: the base theme passes the whole gate, all eleven checks, in a real
// browser. `passed` and the database's own rule (every check present, none
// failed) both hold, and the total time is reported against the 120 s target.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LIMITS } from '../../src/modules/themes/domain/contract.ts';
import { GATE_CHECKS, gatePassed, type GateResult } from '../../src/modules/themes/domain/gate-types.ts';
import { createGateDeps, createPlaywrightChecks, runGate } from '../../src/modules/themes/infra/gate/index.ts';
import { browserTestRenderer, baseTheme, failed } from './fixtures/gate/helpers.ts';

let pool: ReturnType<typeof browserTestRenderer>;
let result: GateResult;
let wall = 0;

beforeAll(async () => {
  pool = browserTestRenderer();
  const started = Date.now();
  result = await runGate(await baseTheme(), createGateDeps({ renderer: pool, browser: createPlaywrightChecks() }));
  wall = Date.now() - started;
  console.log(`gate on the base theme, full, with the browser (renderer: ${pool.kind}): ${wall} ms`);
  console.log(result.checks.map((c) => `${c.id}=${c.outcome} ${c.ms}ms`).join('  '));
}, 180_000);
afterAll(async () => {
  await pool.close();
});

describe('THM-1: the base theme passes the whole gate in a real browser', () => {
  it('passes, with all eleven checks present and none failed', () => {
    expect(result.checks.map((c) => c.id)).toEqual([...GATE_CHECKS]);
    expect(failed(result)).toEqual([]);
    expect(result.passed).toBe(true);
    expect(gatePassed(result.checks)).toBe(true);
  });

  it('really ran b7 and b8: they passed, they were not skipped', () => {
    for (const id of ['b7', 'b8'] as const) {
      expect(result.checks.find((c) => c.id === id)?.outcome).toBe('pass');
    }
  });

  it('finishes inside the gate time limit and the 120 s target', () => {
    expect(result.ms).toBeLessThan(LIMITS.gateTotalMs);
    expect(wall).toBeLessThan(120_000);
  });
});
