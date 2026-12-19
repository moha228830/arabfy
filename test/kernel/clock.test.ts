import { describe, expect, it } from 'vitest';
import { createFixedClock, systemClock } from '../../src/kernel/clock.ts';

describe('clock', () => {
  it('system clock tracks real time', () => {
    const before = Date.now();
    const t = systemClock.now().getTime();
    expect(t).toBeGreaterThanOrEqual(before);
    expect(t).toBeLessThanOrEqual(Date.now());
  });

  it('fixed clock stands still until moved', () => {
    const clock = createFixedClock('2026-07-01T00:00:00.000Z');
    expect(clock.now().toISOString()).toBe('2026-07-01T00:00:00.000Z');
    expect(clock.now().toISOString()).toBe('2026-07-01T00:00:00.000Z');
    clock.advance(1500);
    expect(clock.now().toISOString()).toBe('2026-07-01T00:00:01.500Z');
    clock.set(new Date('2027-01-01T00:00:00.000Z'));
    expect(clock.now().toISOString()).toBe('2027-01-01T00:00:00.000Z');
  });

  it('callers cannot move the clock by mutating the date they got', () => {
    const clock = createFixedClock('2026-07-01T00:00:00.000Z');
    clock.now().setFullYear(1999);
    expect(clock.now().toISOString()).toBe('2026-07-01T00:00:00.000Z');
  });

  it('rejects an invalid date', () => {
    expect(() => createFixedClock('nope')).toThrow();
  });
});
