// The build job use cases, wired to a store and a clock (spec 12.2). The
// workers, the HTTP layer and the engine call these and nothing deeper; the
// database enforces the same rules again underneath.
import { contextOf, type JobsDeps } from './context.ts';
import { createJob, type CreateJobInput, type CreateJobResult } from './create.ts';
import { recentJobs } from './listing.ts';
import type { EventKind, EventPayload, JobEventRecord, JobRecord } from './ports.ts';
import { sweep, type SweepSummary } from './sweeper.ts';
import { answer, ask, cancel, transition, type CancelResult, type TransitionInput, type TransitionResult } from './transitions.ts';
import {
  appendEvent,
  claimJob,
  claimNext,
  countModelRequest,
  events,
  getJob,
  heartbeat,
  lastPassedVersion,
  markProduced,
  recentSucceeded,
  recordCheck,
  setSummary,
  type AppendEventResult,
  type CountModelRequestResult,
  type RecordCheckInput,
  type RecordCheckResult,
} from './work.ts';

export type { CreateJobInput, CreateJobResult, JobsDeps, SweepSummary, TransitionInput, TransitionResult };
export type { AppendEventResult, CancelResult, CountModelRequestResult, RecordCheckInput, RecordCheckResult };

interface JobAddress {
  readonly storeId: string;
  readonly jobId: string;
}

export interface Jobs {
  /** One active job per store; the token comes back once. */
  createJob(input: CreateJobInput): Promise<CreateJobResult>;
  getJob(input: JobAddress): Promise<JobRecord | undefined>;
  /** The store's jobs, newest first (at most 200). */
  recentJobs(input: { readonly storeId: string; readonly limit?: number }): Promise<readonly JobRecord[]>;
  /** Takes a queued job, or a leased one left without a worker. */
  claimJob(input: JobAddress & { readonly owner: string }): Promise<JobRecord | undefined>;
  /** The oldest job any store has waiting for a worker. */
  claimNext(owner: string): Promise<JobRecord | undefined>;
  /** False: the lease is no longer yours. */
  heartbeat(input: JobAddress & { readonly owner: string }): Promise<boolean>;
  /** Compare-then-swap; `lost` when somebody got there first. */
  transition(input: TransitionInput): Promise<TransitionResult>;
  cancel(input: JobAddress): Promise<CancelResult>;
  ask(input: JobAddress & { readonly owner: string; readonly text: string }): Promise<TransitionResult>;
  answer(input: JobAddress & { readonly text: string }): Promise<TransitionResult>;
  recordCheck(input: RecordCheckInput): Promise<RecordCheckResult>;
  /** The newest version this job saved that passed the gate; where a recovered run continues from. */
  lastPassedVersion(input: JobAddress): Promise<string | undefined>;
  markProduced(input: JobAddress & { readonly themeChanged?: boolean; readonly dataChanged?: boolean }): Promise<JobRecord | undefined>;
  countModelRequest(input: JobAddress): Promise<CountModelRequestResult>;
  /** Keeps what the engine said it did; false when it said nothing or the job ended. */
  setSummary(input: JobAddress & { readonly summary: string; readonly owner: string }): Promise<boolean>;
  /** The store's succeeded jobs, newest first: what the next job's context pack is made from. */
  recentSucceeded(input: { readonly storeId: string; readonly limit: number }): Promise<readonly JobRecord[]>;
  appendEvent(input: JobAddress & { readonly kind: EventKind; readonly payload: EventPayload }): Promise<AppendEventResult>;
  events(input: JobAddress): Promise<readonly JobEventRecord[]>;
  /** One sweeper pass: time-outs, answer time-outs and lost leases. */
  sweep(): Promise<SweepSummary>;
}

export function createJobs(deps: JobsDeps): Jobs {
  const ctx = contextOf(deps);
  return {
    createJob: (input) => createJob(ctx, input),
    getJob: (input) => getJob(ctx, input),
    recentJobs: (input) => recentJobs(ctx, input),
    claimJob: (input) => claimJob(ctx, input),
    claimNext: (owner) => claimNext(ctx, owner),
    heartbeat: (input) => heartbeat(ctx, input),
    transition: (input) => transition(ctx, input),
    cancel: (input) => cancel(ctx, input),
    ask: (input) => ask(ctx, input),
    answer: (input) => answer(ctx, input),
    recordCheck: (input) => recordCheck(ctx, input),
    lastPassedVersion: (input) => lastPassedVersion(ctx, input),
    markProduced: (input) => markProduced(ctx, input),
    countModelRequest: (input) => countModelRequest(ctx, input),
    setSummary: (input) => setSummary(ctx, input),
    recentSucceeded: (input) => recentSucceeded(ctx, input),
    appendEvent: (input) => appendEvent(ctx, input),
    events: (input) => events(ctx, input),
    sweep: () => sweep(ctx),
  };
}
