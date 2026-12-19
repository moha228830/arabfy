// The lease of a run (spec 12.2): a heartbeat while the worker holds the job,
// and the one way a run learns it must stop now. A lost lease and a stop are
// the same thing to the code underneath: nothing more is touched.
import type { Jobs } from '../jobs/service.ts';

/** Thrown to unwind a run that must end without writing anything more. */
export class Stopped extends Error {
  readonly why: 'lease_lost' | 'cancelled';
  constructor(why: 'lease_lost' | 'cancelled') {
    super(`the run was stopped: ${why}`);
    this.name = 'Stopped';
    this.why = why;
  }
}

export interface LeaseKeeper {
  stop(): void;
}

export interface LeaseOptions {
  readonly jobs: Jobs;
  readonly storeId: string;
  readonly jobId: string;
  readonly owner: string;
  readonly intervalMs: number;
  /** Called once, when the database says the lease is no longer this worker's. */
  readonly onLost: () => void;
  readonly log: (line: string) => void;
}

export function keepLease(options: LeaseOptions): LeaseKeeper {
  let busy = false;
  let done = false;
  const timer = setInterval(() => {
    if (busy || done) return;
    busy = true;
    options.jobs
      .heartbeat({ storeId: options.storeId, jobId: options.jobId, owner: options.owner })
      .then((held) => {
        if (!held && !done) {
          done = true;
          clearInterval(timer);
          options.onLost();
        }
      })
      .catch((error: unknown) => {
        // A database hiccup is not a lost lease; the next beat tries again, and the sweeper judges by the clock.
        options.log(`runner.heartbeat_failed job=${options.jobId} ${error instanceof Error ? error.message : String(error)}`);
      })
      .finally(() => {
        busy = false;
      });
  }, options.intervalMs);
  return {
    stop() {
      done = true;
      clearInterval(timer);
    },
  };
}
