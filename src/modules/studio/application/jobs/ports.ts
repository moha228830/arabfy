// What the build job use cases need from the outside (spec 12.2): the job's
// rows inside one database transaction, and the two cross-store lists the
// workers start from. Declared here, implemented in infra/jobs, so the use
// cases know nothing of Postgres.
//
// Time: every instant a use case writes or compares comes from its injected
// clock and is passed in. The store never calls now().
import type { Checker, FailureReason, JobKind, JobState, TransitionReason } from '../../domain/job.ts';
import type { JobScope } from '../../domain/usage.ts';

/** Every reason of the contract, for reading a stored one back as a typed value. */
export const TRANSITION_REASONS = [
  'claimed',
  'asked',
  'answered',
  'engine_done',
  'gate_passed',
  'gate_failed_repairable',
  'gate_failed_final',
  'cancelled_by_user',
  'answer_timeout',
  'timed_out',
  'fatal',
  'recovered',
] as const satisfies readonly TransitionReason[];

export const EVENT_KINDS = ['step', 'question', 'answer', 'gate_result', 'state'] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

/** A free-form event body: the progress screen reads it, nothing else does. */
export type EventPayload = Readonly<Record<string, unknown>>;

export interface JobRecord {
  readonly storeId: string;
  readonly id: string;
  readonly accountId: string;
  readonly kind: JobKind;
  readonly state: JobState;
  readonly request: string;
  readonly failureReason: FailureReason | undefined;
  /** The reason of the latest transition; undefined for a job still waiting in the queue. */
  readonly lastReason: TransitionReason | undefined;
  /** Recoveries so far. */
  readonly attempt: number;
  readonly repairCount: number;
  readonly modelRequests: number;
  readonly themeChanged: boolean;
  readonly dataChanged: boolean;
  readonly baseThemeVersionId: string | undefined;
  /** The page language the merchant asked in; absent on jobs made before it was kept. */
  readonly uiLocale?: 'ar' | 'en' | undefined;
  /** Set only on a succeeded job: the version it offers for publishing. */
  readonly resultThemeVersionId: string | undefined;
  readonly leaseOwner: string | undefined;
  readonly heartbeatAt: Date | undefined;
  readonly createdAt: Date;
  readonly stateSince: Date;
  /** Work time used before the current stretch, in milliseconds. */
  readonly workMs: number;
  readonly workStartedAt: Date | undefined;
  /** What the engine said it did, kept so a later job can start from it (spec 12.2 rule 9). Not a verdict: only the checkers say a job is done. */
  readonly summary: string | undefined;
}

export interface JobEventRecord {
  readonly seq: number;
  readonly kind: EventKind;
  readonly payload: EventPayload;
  readonly createdAt: Date;
}

export interface NewJob {
  readonly id: string;
  readonly storeId: string;
  readonly accountId: string;
  readonly kind: JobKind;
  readonly request: string;
  readonly baseThemeVersionId: string | undefined;
  readonly uiLocale?: 'ar' | 'en' | undefined;
  readonly createdAt: Date;
}

export interface NewToken {
  readonly id: string;
  readonly jobId: string;
  readonly tokenHash: string;
  readonly scopes: readonly JobScope[];
  readonly createdAt: Date;
  readonly expiresAt: Date;
}

/** One compare-then-swap move of a job (spec 6): it applies only if the job is still in `from`. */
export interface TransitionChange {
  readonly jobId: string;
  readonly from: JobState;
  readonly to: JobState;
  readonly reason: TransitionReason;
  /** The instant of the move: the new state_since, and the end of the work stretch it closes. */
  readonly at: Date;
  /** The move applies only while this worker holds the lease. */
  readonly owner?: string;
  /** A claim: the worker that takes the lease. */
  readonly newOwner?: string;
  readonly failureReason?: FailureReason;
  readonly resultThemeVersionId?: string;
}

export interface NewCheck {
  readonly id: string;
  readonly jobId: string;
  readonly checker: Checker;
  readonly passed: boolean;
  readonly result: unknown;
  readonly themeVersionId: string | undefined;
  readonly createdAt: Date;
}

/** What a live token stands for, as the verifier reads it. */
export interface LiveToken {
  readonly jobId: string;
  readonly accountId: string;
  readonly scopes: readonly JobScope[];
}

/** One open transaction on one store. Nothing here is visible to other connections until it ends. */
export interface JobTransaction {
  /** False when the store already has an active job (nothing is stored then). */
  insertJob(job: NewJob): Promise<boolean>;
  insertToken(token: NewToken): Promise<void>;
  job(jobId: string): Promise<JobRecord | undefined>;
  /** The store's jobs, newest first. */
  recentJobs(limit: number): Promise<readonly JobRecord[]>;
  /** Compare then swap: the job after the move, or undefined when it was not in `from` (or the lease was not the caller's). */
  transition(change: TransitionChange): Promise<JobRecord | undefined>;
  /** Takes the lease of a job a recovery or an answer left without a worker. */
  claimOrphan(jobId: string, owner: string, at: Date): Promise<JobRecord | undefined>;
  heartbeat(jobId: string, owner: string, at: Date): Promise<boolean>;
  /** The number the event got (1, 2, 3 ... per job). */
  appendEvent(jobId: string, kind: EventKind, payload: EventPayload, at: Date): Promise<number>;
  events(jobId: string): Promise<readonly JobEventRecord[]>;
  /** The checkers that have a passing check for this round, and for the version when a theme gate is asked about. */
  passingCheckers(jobId: string, round: number, themeVersionId: string | undefined): Promise<readonly Checker[]>;
  /** False when this checker already has a result for the round. */
  insertCheck(check: NewCheck): Promise<boolean>;
  /** The newest theme version this job saved that the gate passed, or undefined when it has none (or retention removed it). */
  lastPassedVersion(jobId: string): Promise<string | undefined>;
  markProduced(jobId: string, themeChanged: boolean, dataChanged: boolean): Promise<JobRecord | undefined>;
  /** Writes what the engine said it did; false when the job is not active any more. */
  setSummary(jobId: string, summary: string, owner: string): Promise<boolean>;
  /** The store's succeeded jobs that have a summary, newest first. */
  recentSucceeded(limit: number): Promise<readonly JobRecord[]>;
  /** Adds one to the job's model requests unless that passes `cap`; the new count, or undefined. */
  countModelRequest(jobId: string, cap: number): Promise<number | undefined>;
  extendTokens(jobId: string, expiresAt: Date): Promise<void>;
  liveToken(tokenHash: string, now: Date): Promise<LiveToken | undefined>;
  /** Applies a time-out or a recovery the sweeper found due, if it still is. */
  sweep(due: DueJob, now: Date): Promise<JobRecord | undefined>;
}

export interface JobRef {
  readonly storeId: string;
  readonly jobId: string;
}

export const DUE_ACTIONS = ['queue_timeout', 'work_timeout', 'answer_timeout', 'recover', 'exhaust'] as const;
export type DueAction = (typeof DUE_ACTIONS)[number];

/** A job the sweeper found due, with what it saw: the move is made only if that is still true. */
export interface DueJob extends JobRef {
  readonly action: DueAction;
  readonly state: JobState;
  readonly attempt: number;
}

export interface JobStore {
  /** Runs `fn` in one transaction for the store: it commits when `fn` returns and rolls back when it throws. */
  inTransaction<T>(storeId: string, fn: (tx: JobTransaction) => Promise<T>): Promise<T>;
  /** Jobs a worker may take, oldest first: queued ones, and leased ones without a worker. */
  claimable(limit: number): Promise<readonly JobRef[]>;
  /** Jobs with a time-out or a lost lease due at `now`, oldest first. */
  due(now: Date, limit: number): Promise<readonly DueJob[]>;
}
