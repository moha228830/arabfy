// What the parts of one run share: the job's address, the lease holder, the
// workshop, the stop signal, and the few moves every part makes the same way.
// A move that comes back `lost` (the lease is gone, or a stop won) unwinds the
// whole run by throwing `Stopped`: nothing after it writes anything.
import type { EngineDoors } from '../../domain/engine.ts';
import type { FailureReason, JobState } from '../../domain/job.ts';
import type { Workshop } from '../../domain/workshop.ts';
import type { EventKind, EventPayload, JobRecord } from '../jobs/ports.ts';
import type { TransitionInput, TransitionResult } from '../jobs/service.ts';
import { merchantMessage } from './failure.ts';
import { Stopped } from './lease.ts';
import type { RunnerDeps } from './ports.ts';
import type { Seed } from './seed.ts';

/** How a run ended, as far as this worker is concerned. */
export type RunResult =
  | { readonly outcome: 'succeeded'; readonly versionId: string; readonly published: boolean }
  /** A job that made drafts and no theme: the data check passed, there is no version to publish. */
  | { readonly outcome: 'succeeded_data'; readonly drafts: number }
  | { readonly outcome: 'failed'; readonly failureReason: FailureReason }
  /** The engine asked the merchant; the job waits for an answer and a later run goes on. */
  | { readonly outcome: 'asked' }
  /** The lease was lost or a stop won: this worker wrote nothing more. */
  | { readonly outcome: 'stopped'; readonly why: 'lease_lost' | 'cancelled' };

/** Progress events in the order they happened, written one after another. */
export interface EventSink {
  push(kind: EventKind, payload: EventPayload): void;
  /** Resolves when everything pushed so far is written. */
  flush(): Promise<void>;
}

export interface RunContext {
  readonly deps: RunnerDeps;
  readonly storeId: string;
  readonly jobId: string;
  readonly owner: string;
  readonly signal: AbortSignal;
  readonly workshop: Workshop;
  readonly seed: Seed;
  /**
   * The head this run's next save goes on top of (spec 11.4.1): the version it started from, then its own last
   * passed version. A repair round after a passed theme is the same job's work, not somebody else's edit.
   */
  readonly saveBase: { current: string | undefined };
  readonly job: JobRecord;
  readonly doors: EngineDoors;
  readonly sink: EventSink;
}

export type LeasedState = Extract<JobState, 'running' | 'repairing'>;

export function createEventSink(deps: RunnerDeps, storeId: string, jobId: string, signal: AbortSignal): EventSink {
  let tail: Promise<void> = Promise.resolve();
  return {
    push(kind, payload) {
      tail = tail.then(async () => {
        // A run that was stopped or lost its lease writes nothing more.
        if (signal.aborted) return;
        try {
          await deps.jobs.appendEvent({ storeId, jobId, kind, payload });
        } catch (error) {
          // Progress is a courtesy; a failed write must never fail the build.
          deps.log(`runner.event_failed job=${jobId} ${error instanceof Error ? error.message : String(error)}`);
        }
      });
    },
    flush: () => tail,
  };
}

/**
 * A job that ended without keeping its work takes its untouched data drafts with it (spec 12.2), so the next build
 * does not meet them and make its own beside them. It runs after the job has reached its end state, never before:
 * a run that lost the move (a lease lost, a stop that won) has not ended the job, and its drafts are still the
 * job's. A clean-up that throws is logged and goes no further: the job's end is already written and must stay.
 */
export async function dropDraftsOfEnded(deps: Pick<RunnerDeps, 'cleaner' | 'log'>, address: { readonly storeId: string; readonly jobId: string }): Promise<void> {
  if (deps.cleaner === undefined) return;
  try {
    const done = await deps.cleaner.dropUntouched(address);
    if (done !== undefined) deps.log(`runner.drafts_dropped job=${address.jobId} removed=${String(done.removed)} kept=${String(done.kept)}`);
  } catch (error) {
    deps.log(`runner.drafts_drop_failed job=${address.jobId} ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Throws when this run was stopped; the reason is the one the stop gave. */
export function alive(ctx: RunContext): void {
  if (!ctx.signal.aborted) return;
  throw ctx.signal.reason instanceof Stopped ? ctx.signal.reason : new Stopped('lease_lost');
}

/** One compare-then-swap move by the lease holder. `lost` unwinds the run. */
export async function move(ctx: RunContext, input: Omit<TransitionInput, 'storeId' | 'jobId' | 'owner'>): Promise<TransitionResult> {
  alive(ctx);
  await ctx.sink.flush();
  const result = await ctx.deps.jobs.transition({ storeId: ctx.storeId, jobId: ctx.jobId, owner: ctx.owner, ...input });
  if (!result.ok && result.reason === 'lost') throw new Stopped('lease_lost');
  if (result.ok && input.to === 'failed') await dropDraftsOfEnded(ctx.deps, ctx);
  return result;
}

/** The job ends `failed`, with a reason the merchant can read; the detail goes to the log only. */
export async function failRun(
  ctx: RunContext,
  from: Extract<JobState, 'running' | 'gating' | 'repairing'>,
  failureReason: FailureReason,
  detail: string,
): Promise<RunResult> {
  alive(ctx);
  ctx.deps.log(`runner.failed job=${ctx.jobId} reason=${failureReason} ${detail.slice(0, 500)}`);
  ctx.sink.push('step', { text: merchantMessage(failureReason), failure: failureReason });
  await move(ctx, { from, to: 'failed', reason: 'fatal', failureReason });
  return { outcome: 'failed', failureReason };
}
