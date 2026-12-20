// The shared hit counter (spec 16, fair use): a decision costs no round trip, the totals are
// shared through Postgres, and the counts of a window that has gone are swept.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFixedClock } from '../../src/kernel/clock.ts';
import { createSharedCounter } from '../../src/kernel/fair-use.ts';
import { createPostgresCounterStore } from '../../src/kernel/fair-use-store.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';

const START = new Date('2030-01-01T00:00:10.000Z');
const MINUTE = 60_000;

describe('a counter in one process', () => {
  it('lets the limit through and refuses the next with the seconds left in the window', () => {
    const clock = createFixedClock(START);
    const counter = createSharedCounter({ clock });
    for (let i = 0; i < 3; i += 1) expect(counter.hit('k', 3, MINUTE)).toBeUndefined();
    expect(counter.hit('k', 3, MINUTE)).toBe(50);
    expect(counter.hit('k', 3, MINUTE)).toBe(50);
  });

  it('keeps keys apart and starts a fresh window when the old one is over', () => {
    const clock = createFixedClock(START);
    const counter = createSharedCounter({ clock });
    expect(counter.hit('a', 1, MINUTE)).toBeUndefined();
    expect(counter.hit('a', 1, MINUTE)).toBeDefined();
    expect(counter.hit('b', 1, MINUTE)).toBeUndefined();
    clock.advance(50_000);
    expect(counter.hit('a', 1, MINUTE)).toBeUndefined();
  });

  it('never asks the store while it decides: only a flush does', async () => {
    const calls: string[] = [];
    const counter = createSharedCounter({
      clock: createFixedClock(START),
      store: {
        add: (rows) => {
          calls.push('add');
          return Promise.resolve(rows.map((r) => ({ key: r.key, windowStart: r.windowStart, total: r.delta })));
        },
        sweep: () => Promise.resolve(),
      },
    });
    for (let i = 0; i < 1000; i += 1) counter.hit(`k${i % 5}`, 10_000, MINUTE);
    expect(calls).toEqual([]);
    await counter.flush();
    expect(calls).toEqual(['add']);
  });

  it('keeps what a failed flush could not write and writes it with the next one', async () => {
    let fail = true;
    const written: number[] = [];
    const errors: unknown[] = [];
    const counter = createSharedCounter({
      clock: createFixedClock(START),
      onError: (error) => errors.push(error),
      store: {
        add: (rows) => {
          if (fail) return Promise.reject(new Error('down'));
          written.push(...rows.map((r) => r.delta));
          return Promise.resolve(rows.map((r) => ({ key: r.key, windowStart: r.windowStart, total: r.delta })));
        },
        sweep: () => Promise.resolve(),
      },
    });
    counter.hit('k', 100, MINUTE);
    counter.hit('k', 100, MINUTE);
    await counter.flush();
    expect(errors).toHaveLength(1);
    fail = false;
    counter.hit('k', 100, MINUTE);
    await counter.flush();
    expect(written).toEqual([3]);
  });

  it('takes a hit back: the work it was counted for cost nothing', () => {
    const counter = createSharedCounter({ clock: createFixedClock(START) });
    for (let i = 0; i < 3; i += 1) expect(counter.hit('k', 3, MINUTE)).toBeUndefined();
    counter.release('k', MINUTE);
    expect(counter.hit('k', 3, MINUTE)).toBeUndefined();
    expect(counter.hit('k', 3, MINUTE)).toBeDefined();
    // Nothing to give back from a window that is gone, or a key never seen.
    counter.release('never', MINUTE);
  });

  it('is bounded: a flood of distinct keys does not grow it without end', () => {
    const counter = createSharedCounter({ clock: createFixedClock(START), maxKeys: 50 });
    for (let i = 0; i < 500; i += 1) counter.hit(`k${i}`, 5, MINUTE);
    expect(counter.size()).toBeLessThanOrEqual(50);
  });
});

describe('counters of several processes on one database', () => {
  let td: TestDatabase;
  beforeAll(async () => {
    td = await createTestDatabase();
  });
  afterAll(async () => {
    await td.drop();
  });

  it('count together: a second process learns what the first one has used, after a flush', async () => {
    const clock = createFixedClock(START);
    const store = createPostgresCounterStore(td.db);
    const one = createSharedCounter({ clock, store });
    const two = createSharedCounter({ clock, store });
    for (let i = 0; i < 6; i += 1) expect(one.hit('shared', 10, MINUTE)).toBeUndefined();
    await one.flush();
    // Two has used nothing itself and does not know yet: its first hit is allowed, then it flushes and learns.
    for (let i = 0; i < 3; i += 1) expect(two.hit('shared', 10, MINUTE)).toBeUndefined();
    await two.flush();
    // 6 + 3 = 9 used in all: one more is allowed in either process, the next is not.
    expect(two.hit('shared', 10, MINUTE)).toBeUndefined();
    expect(two.hit('shared', 10, MINUTE)).toBeGreaterThan(0);
    await two.flush();
    // One has been quiet since its flush, so it still believes it is alone: its next hit goes through (the blindness is one flush long)...
    expect(one.hit('shared', 10, MINUTE)).toBeUndefined();
    // ...and that hit is written with the next flush, which tells it the total: 6 + 5 + 1 is over.
    await one.flush();
    expect(one.hit('shared', 10, MINUTE)).toBeGreaterThan(0);
  });

  it('writes one row per key and window, and sweeps the windows that are long over', async () => {
    const clock = createFixedClock(START);
    const store = createPostgresCounterStore(td.db);
    const counter = createSharedCounter({ clock, store });
    counter.hit('old', 5, MINUTE);
    await counter.flush();
    const rows = await td.admin.query<{ hits: string }>("SELECT hits::text FROM fair_use_hits WHERE key = 'old'");
    expect(rows.rows.map((r) => r.hits)).toEqual(['1']);
    clock.advance(10 * MINUTE);
    await store.sweep(clock.now().getTime());
    const after = await td.admin.query("SELECT 1 FROM fair_use_hits WHERE key = 'old'");
    expect(after.rowCount).toBe(0);
  });

  it('is a table the application role may write and nobody else may read', async () => {
    const platform = td.rawPool('arabfy_platform');
    await expect(platform.query('SELECT * FROM fair_use_hits')).rejects.toThrow(/permission denied/u);
  });
});
