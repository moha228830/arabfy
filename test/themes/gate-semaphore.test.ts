// R7 (gate under load): how many gate browser runs execute at once in a process is bounded, in order, whatever
// happens to a run; the gate takes its turn before its browser starts and does not count the wait as its own time.
import { describe, expect, it } from 'vitest';
import type { BrowserChecks, BrowserOutcome } from '../../src/modules/themes/application/gate/types.ts';
import { createGateDeps, runGate } from '../../src/modules/themes/infra/gate/index.ts';
import { createSemaphore, defaultGateBrowserRuns } from '../../src/modules/themes/infra/gate/semaphore.ts';
import { baseTheme, noBrowser } from './fixtures/gate/helpers.ts';
import { browserTestRenderer } from './fixtures/gate/helpers.ts';

const later = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('the semaphore', () => {
  it('lets only its permits run at once, and the rest wait in order', async () => {
    const gate = createSemaphore(2);
    const order: number[] = [];
    let running = 0;
    let most = 0;
    await Promise.all(
      [1, 2, 3, 4, 5].map((n) =>
        gate.within(async () => {
          running += 1;
          most = Math.max(most, running);
          order.push(n);
          await later(15);
          running -= 1;
        }),
      ),
    );
    expect(most).toBe(2);
    expect(order).toEqual([1, 2, 3, 4, 5]);
    expect(gate.stats()).toEqual({ permits: 2, running: 0, waiting: 0 });
  });

  it('gives the permit back when the work throws, and when a release is called twice', async () => {
    const gate = createSemaphore(1);
    await expect(gate.within(() => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    expect(gate.stats().running).toBe(0);
    const give = await gate.acquire();
    give();
    give();
    const second = await gate.acquire();
    expect(gate.stats()).toEqual({ permits: 1, running: 1, waiting: 0 });
    second();
    expect(gate.stats().running).toBe(0);
  });

  it('is sized for the machine: a third of the cores, at least one, or what the operator says', () => {
    expect(defaultGateBrowserRuns({}, 6)).toBe(2);
    expect(defaultGateBrowserRuns({}, 2)).toBe(1);
    expect(defaultGateBrowserRuns({}, 16)).toBe(5);
    expect(defaultGateBrowserRuns({ ARABFY_GATE_BROWSERS: '4' }, 6)).toBe(4);
    expect(defaultGateBrowserRuns({ ARABFY_GATE_BROWSERS: 'many' }, 6)).toBe(2);
    expect(defaultGateBrowserRuns({ ARABFY_GATE_BROWSERS: '0' }, 6)).toBe(2);
  });
});

describe('the gate and the semaphore', () => {
  it('runs one browser at a time when four gates start together, and every one of them passes b7 and b8', async () => {
    const pool = browserTestRenderer();
    try {
      const gate = createSemaphore(1);
      let running = 0;
      let most = 0;
      const browser: BrowserChecks = {
        turn: () => gate.acquire(),
        async run(request): Promise<BrowserOutcome> {
          running += 1;
          most = Math.max(most, running);
          await later(40);
          running -= 1;
          return { available: true, findings: [], pagesChecked: request.pages.length };
        },
      };
      const theme = await baseTheme();
      const results = await Promise.all([1, 2, 3, 4].map(() => runGate(theme, createGateDeps({ renderer: pool, browser }))));
      expect(most).toBe(1);
      for (const result of results) for (const id of ['b7', 'b8'] as const) expect(result.checks.find((c) => c.id === id)?.outcome).toBe('pass');
    } finally {
      await pool.close();
    }
  }, 120_000);

  it('does not charge the wait for a turn to the gate: a gate that waited longer than its total limit still passes', async () => {
    const pool = browserTestRenderer();
    try {
      const gate = createSemaphore(1);
      const holder = await gate.acquire();
      const browser: BrowserChecks = {
        turn: () => gate.acquire(),
        // The browser itself takes longer than what was left of the gate's 6 s once the wait is counted, and less than what is left when it is not.
        run: async (request) => {
          await later(1500);
          return { available: true, findings: [], pagesChecked: request.pages.length };
        },
      };
      const waiting = runGate(await baseTheme(), createGateDeps({ renderer: pool, browser, options: { totalMs: 6000 } }));
      // The gate has rendered everything and is waiting for the browser; its clock is not running on that.
      await later(5000);
      holder();
      const result = await waiting;
      expect(result.checks.find((c) => c.id === 'b7')?.outcome).toBe('pass');
    } finally {
      await pool.close();
    }
  }, 120_000);

  it('a browser with no turn to take (a test double) still runs', async () => {
    const pool = browserTestRenderer();
    try {
      const result = await runGate(await baseTheme(), createGateDeps({ renderer: pool, browser: noBrowser }));
      expect(result.checks.find((c) => c.id === 'b7')?.outcome).toBe('fail');
    } finally {
      await pool.close();
    }
  }, 120_000);
});
