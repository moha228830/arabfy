// The sweeper (spec 12.2 rule 3): one pass that gives every non-final job an end.
//
//   queued longer than 10 minutes          -> timed_out (busy)
//   20 minutes of work                     -> timed_out
//   waiting_answer longer than 24 hours    -> cancelled (answer_timeout)
//   no heartbeat for 90 seconds in a
//   leased state                           -> the same state, attempt + 1,
//                                             or failed (recoveries_exhausted)
//
// A worker runs it every few seconds. It lists what is due across stores with
// the platform role, then moves each job inside its own store's transaction,
// and only if the job is still as it was seen (compare-then-swap): a heartbeat
// or an answer that arrived in between wins.
//
// Time: every comparison uses the injected clock's `now`, the same source the
// workers write heartbeats and entry times with, so the database never has a
// second opinion about what time it is. In production the workers and the
// sweeper must therefore run on clocks that agree to within a few seconds.
import type { JobsContext } from './context.ts';
import type { DueAction } from './ports.ts';
import { stateEvent } from './transitions.ts';

const SWEEP_LIMIT = 200;

export interface SweepFailure {
  readonly storeId: string;
  readonly jobId: string;
  readonly message: string;
}

export interface SweepSummary {
  readonly queueTimeouts: number;
  readonly workTimeouts: number;
  readonly answerTimeouts: number;
  readonly recovered: number;
  readonly exhausted: number;
  /** Due when listed, but moved by somebody else before the sweeper got to it. */
  readonly skipped: number;
  /** A job the sweeper could not move; the rest of the pass went on without it. */
  readonly failures: readonly SweepFailure[];
}

type Counts = Record<DueAction, number>;

export async function sweep(ctx: JobsContext): Promise<SweepSummary> {
  const now = ctx.clock.now();
  const due = await ctx.store.due(now, SWEEP_LIMIT);
  const counts: Counts = { queue_timeout: 0, work_timeout: 0, answer_timeout: 0, recover: 0, exhaust: 0 };
  const failures: SweepFailure[] = [];
  let skipped = 0;

  for (const item of due) {
    try {
      const moved = await ctx.store.inTransaction(item.storeId, async (tx) => {
        const job = await tx.sweep(item, now);
        if (job !== undefined) await tx.appendEvent(job.id, 'state', stateEvent(item.state, job.state, job.lastReason, job.attempt), now);
        return job;
      });
      if (moved === undefined) skipped += 1;
      else counts[item.action] += 1;
    } catch (error) {
      failures.push({ storeId: item.storeId, jobId: item.jobId, message: error instanceof Error ? error.message : String(error) });
    }
  }

  return {
    queueTimeouts: counts.queue_timeout,
    workTimeouts: counts.work_timeout,
    answerTimeouts: counts.answer_timeout,
    recovered: counts.recover,
    exhausted: counts.exhaust,
    skipped,
    failures,
  };
}
