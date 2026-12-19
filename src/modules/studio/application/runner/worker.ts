// The worker loop (spec 12.2): claim the oldest job anybody is waiting on, run
// it, and meanwhile sweep for time-outs and lost leases on an interval. A
// worker that is told to stop stops claiming, and waits for what it carries.
import type { Jobs } from '../jobs/service.ts';
import type { JobAddress } from './run-job.ts';

export interface WorkerOptions {
  readonly jobs: Jobs;
  readonly owner: string;
  /** Runs a claimed job; whatever it returns is the run's own business. */
  readonly run: (address: JobAddress) => Promise<unknown>;
  /** How many jobs this process carries at once. */
  readonly concurrency: number;
  /** How long to wait when there is nothing to claim. */
  readonly pollMs: number;
  /** How often the sweeper runs. */
  readonly sweepMs: number;
  readonly log: (line: string) => void;
}

export interface Worker {
  start(): void;
  /** Stops claiming and the sweeper, then resolves when every run in progress has ended. */
  stop(): Promise<void>;
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(done, ms);
    function done(): void {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done, { once: true });
  });
}

function say(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createWorker(options: WorkerOptions): Worker {
  const stopping = new AbortController();
  const loops: Promise<void>[] = [];
  let sweeper: NodeJS.Timeout | undefined;
  let sweeping = false;

  async function slot(): Promise<void> {
    while (!stopping.signal.aborted) {
      let claimed: Awaited<ReturnType<Jobs["claimNext"]>>;
      try {
        claimed = await options.jobs.claimNext(options.owner);
      } catch (error) {
        options.log(`worker.claim_failed ${say(error)}`);
        await pause(options.pollMs, stopping.signal);
        continue;
      }
      if (claimed === undefined) {
        await pause(options.pollMs, stopping.signal);
        continue;
      }
      try {
        await options.run({ storeId: claimed.storeId, jobId: claimed.id });
      } catch (error) {
        options.log(`worker.run_failed job=${claimed.id} ${say(error)}`);
      }
    }
  }

  return {
    start() {
      if (loops.length > 0) return;
      for (let i = 0; i < options.concurrency; i += 1) loops.push(slot());
      sweeper = setInterval(() => {
        if (sweeping) return;
        sweeping = true;
        options.jobs
          .sweep()
          .catch((error: unknown) => options.log(`worker.sweep_failed ${say(error)}`))
          .finally(() => {
            sweeping = false;
          });
      }, options.sweepMs);
    },
    async stop() {
      stopping.abort();
      if (sweeper !== undefined) clearInterval(sweeper);
      await Promise.all(loops);
    },
  };
}
