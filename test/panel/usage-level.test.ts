// The colour of a plan bar follows how full it is: green while there is room, amber from 80%, red only at the limit.
import { describe, expect, it } from 'vitest';
import { usageLevel } from '../../apps/panel/src/lib/usage.ts';

describe('the level of a usage bar', () => {
  it('is ok under 80%, warn from 80% to just under the limit, and full at or over it', () => {
    expect(usageLevel(0, 100)).toBe('ok');
    expect(usageLevel(79, 100)).toBe('ok');
    expect(usageLevel(80, 100)).toBe('warn');
    expect(usageLevel(99, 100)).toBe('warn');
    expect(usageLevel(100, 100)).toBe('full');
    expect(usageLevel(130, 100)).toBe('full');
    expect(usageLevel(2, 3)).toBe('ok');
    expect(usageLevel(1, 1)).toBe('full');
  });

  it('counts a limit of zero as already full, and no limit as ok', () => {
    expect(usageLevel(0, 0)).toBe('full');
    expect(usageLevel(5, null)).toBe('ok');
  });
});
