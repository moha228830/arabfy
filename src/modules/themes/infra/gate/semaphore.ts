// How many gate browsers may run at once in this process. Each browser run starts its own Chromium and opens
// several pages; a merchant's saves, the AI's repairs and a batch of starts arriving together used to open all of
// them at the same moment, and on a busy server the pages then missed their time limits (R7, THM-1 flaking): a valid
// theme failed b7 only because the machine was shared. A run waits for its turn instead; the queue is in order.
import { availableParallelism } from 'node:os';

export interface Semaphore {
  /** Waits for a permit; the function returned gives it back (once; calling it again does nothing). */
  acquire(): Promise<() => void>;
  /** Runs `work` holding a permit, giving it back however `work` ends. */
  within<T>(work: () => Promise<T>): Promise<T>;
  readonly stats: () => { readonly permits: number; readonly running: number; readonly waiting: number };
}

export function createSemaphore(permits: number): Semaphore {
  const size = Math.max(1, Math.floor(permits));
  let running = 0;
  const waiting: (() => void)[] = [];
  const release = (): void => {
    const next = waiting.shift();
    if (next === undefined) running -= 1;
    else next();
  };
  const acquire = (): Promise<() => void> =>
    new Promise((resolve) => {
      const grant = (): void => {
        let given = false;
        resolve(() => {
          if (given) return;
          given = true;
          release();
        });
      };
      if (running < size) {
        running += 1;
        grant();
      } else waiting.push(grant);
    });
  return {
    acquire,
    async within(work) {
      const give = await acquire();
      try {
        return await work();
      } finally {
        give();
      }
    },
    stats: () => ({ permits: size, running, waiting: waiting.length }),
  };
}

/**
 * Runs for a 6-core server: a browser run is several Chromium processes, so one run per three cores leaves the
 * storefront and the database room (two on the six-core server, one on a small one). `ARABFY_GATE_BROWSERS`
 * overrides it with a whole number, for a bigger or smaller machine.
 */
export function defaultGateBrowserRuns(env: Readonly<Record<string, string | undefined>> = process.env, cores: number = availableParallelism()): number {
  const given = Number(env['ARABFY_GATE_BROWSERS']);
  if (Number.isInteger(given) && given >= 1) return given;
  return Math.max(1, Math.floor(cores / 3));
}

// disposable-cache: limits the browser runs of this process only, as the cores it protects belong to this process
let shared: Semaphore | undefined;

/** The one every `createPlaywrightChecks()` of this process waits on unless it is given its own. */
export function sharedGateSemaphore(): Semaphore {
  shared ??= createSemaphore(defaultGateBrowserRuns());
  return shared;
}
