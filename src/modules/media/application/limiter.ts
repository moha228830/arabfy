// Two small tools that keep a burst of resizes from starving the server.
//
// The limiter lets `concurrent` jobs run at once and `queue` more wait in
// line; a job that finds the line full is refused with `media.busy` (the host
// answers 503 and asks the client to come back), so the memory held by waiting
// requests is bounded too. The single flight lets callers of the same key
// share one run.
import { AppError } from '../../../kernel/errors.ts';

export interface LimiterOptions {
  readonly concurrent: number;
  readonly queue: number;
}

export interface Limiter {
  run<T>(job: () => Promise<T>): Promise<T>;
  snapshot(): { readonly running: number; readonly waiting: number };
}

export function createLimiter({ concurrent, queue }: LimiterOptions): Limiter {
  let running = 0;
  const waiting: (() => void)[] = [];

  const acquire = async (): Promise<void> => {
    if (running < concurrent) {
      running += 1;
      return;
    }
    if (waiting.length >= queue) throw new AppError('unavailable', 'media.busy');
    // The place is handed over by release(), so `running` never dips between jobs.
    await new Promise<void>((resolve) => waiting.push(resolve));
  };
  const release = (): void => {
    const next = waiting.shift();
    if (next === undefined) running -= 1;
    else next();
  };

  return {
    async run(job) {
      await acquire();
      try {
        return await job();
      } finally {
        release();
      }
    },
    snapshot: () => ({ running, waiting: waiting.length }),
  };
}

export interface SingleFlight<T> {
  run(key: string, job: () => Promise<T>): Promise<T>;
}

export function createSingleFlight<T>(): SingleFlight<T> {
  const flying = new Map<string, Promise<T>>();
  return {
    run(key, job) {
      const existing = flying.get(key);
      if (existing !== undefined) return existing;
      const started = job().finally(() => {
        flying.delete(key);
      });
      flying.set(key, started);
      return started;
    },
  };
}
