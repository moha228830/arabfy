// A fixed-window hit counter in memory, per process: the page's abuse limits
// (error reports, service requests) need no persistence, and a restart gives a
// caller a fresh window, which is as much as a restart gives anyone.
import type { Clock } from '../../../kernel/clock.ts';
import type { HitCounter } from './start-ports.ts';

const MAX_KEYS = 10_000;

export function createHitCounter(clock: Clock): HitCounter {
  const windows = new Map<string, { startedAt: number; hits: number }>();
  return {
    hit(key, limit, windowMs) {
      const now = clock.now().getTime();
      if (windows.size >= MAX_KEYS) {
        for (const [name, window] of windows) if (now - window.startedAt >= windowMs) windows.delete(name);
        if (windows.size >= MAX_KEYS) windows.clear();
      }
      const current = windows.get(key);
      if (current === undefined || now - current.startedAt >= windowMs) {
        windows.set(key, { startedAt: now, hits: 1 });
        return undefined;
      }
      current.hits += 1;
      return current.hits > limit ? Math.max(1, Math.ceil((current.startedAt + windowMs - now) / 1000)) : undefined;
    },
  };
}
