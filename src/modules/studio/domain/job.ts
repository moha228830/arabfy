// The build job (spec §12.2): kinds, states, the one transition table, and the
// timeouts and counters. Pure data; the database enforces the same table with a
// trigger, and a generated test (BLD-2) checks both agree for every pair.

export const JOB_KINDS = ['build', 'edit', 'import'] as const;
export type JobKind = (typeof JOB_KINDS)[number];

export const JOB_STATES = [
  'queued', 'running', 'waiting_answer', 'gating', 'repairing',
  'succeeded', 'failed', 'cancelled', 'timed_out',
] as const;
export type JobState = (typeof JOB_STATES)[number];

export const TERMINAL_STATES: readonly JobState[] = ['succeeded', 'failed', 'cancelled', 'timed_out'];
export const ACTIVE_STATES: readonly JobState[] = JOB_STATES.filter((s) => !TERMINAL_STATES.includes(s));

/** States a worker holds a lease in and must heartbeat (§12.2). */
export const LEASED_STATES: readonly JobState[] = ['running', 'gating', 'repairing'];

/** Why a transition happens. Each allowed edge names its reasons. */
export type TransitionReason =
  | 'claimed' // queued → running
  | 'asked' // running → waiting_answer
  | 'answered' // waiting_answer → running
  | 'engine_done' // running/repairing → gating
  | 'gate_passed' // gating → succeeded
  | 'gate_failed_repairable' // gating → repairing
  | 'gate_failed_final' // gating → failed
  | 'cancelled_by_user' // any active → cancelled
  | 'answer_timeout' // waiting_answer → cancelled (24 h)
  | 'timed_out' // any active → timed_out
  | 'fatal' // running/repairing → failed: non-retryable error, recoveries or cost cap exhausted
  | 'recovered'; // a lost lease: back to the state it was in (same state, attempt + 1)

/** The transition table of §12.2, plus recovery (a leased state to itself). */
export const TRANSITIONS: Readonly<Record<JobState, Readonly<Partial<Record<JobState, readonly TransitionReason[]>>>>> = {
  queued: { running: ['claimed'], cancelled: ['cancelled_by_user'], timed_out: ['timed_out'] },
  running: {
    running: ['recovered'],
    waiting_answer: ['asked'],
    gating: ['engine_done'],
    failed: ['fatal'],
    cancelled: ['cancelled_by_user'],
    timed_out: ['timed_out'],
  },
  waiting_answer: {
    running: ['answered'],
    cancelled: ['cancelled_by_user', 'answer_timeout'],
    timed_out: ['timed_out'],
  },
  gating: {
    gating: ['recovered'],
    succeeded: ['gate_passed'],
    repairing: ['gate_failed_repairable'],
    failed: ['gate_failed_final', 'fatal'],
    cancelled: ['cancelled_by_user'],
    timed_out: ['timed_out'],
  },
  repairing: {
    repairing: ['recovered'],
    gating: ['engine_done'],
    failed: ['fatal'],
    cancelled: ['cancelled_by_user'],
    timed_out: ['timed_out'],
  },
  succeeded: {},
  failed: {},
  cancelled: {},
  timed_out: {},
};

export function canTransition(from: JobState, to: JobState, reason: TransitionReason): boolean {
  return TRANSITIONS[from][to]?.includes(reason) ?? false;
}

/** Timeouts and counters (§12.2). One place, so tests and code agree. */
export const JOB_LIMITS = {
  queuedTimeoutMs: 10 * 60 * 1000,
  /** Working time across the job, without time spent in waiting_answer. */
  workTimeoutMs: 20 * 60 * 1000,
  answerTimeoutMs: 24 * 60 * 60 * 1000,
  heartbeatMs: 15 * 1000,
  /** A leased job with no heartbeat for this long is recovered. */
  leaseLostMs: 90 * 1000,
  maxAttempts: 2,
  maxRepairs: 2,
  maxModelRequests: 150,
  /** After a stop, no model request may start later than this (§12.2 rule 5). */
  stopWithinMs: 20 * 1000,
  /** Warm workshop kept for a following edit (§12.3). */
  workshopWarmMs: 15 * 60 * 1000,
} as const;

/** What the merchant sees on failure (§12.2 rule 6): a typed reason, never raw text. */
export const FAILURE_REASONS = [
  'provider_unavailable', // temporary problem at the model provider
  'budget_exhausted', // account balance or job cost cap
  'design_rejected', // the gate refused after the repairs
  'nothing_changed',
  'recoveries_exhausted',
  'engine_error',
  'busy', // queued too long
  'draft_moved', // the store's working draft moved while the build ran, so nothing was written over it
] as const;
export type FailureReason = (typeof FAILURE_REASONS)[number];

/** Which checkers a gating state runs (§12.2): decided by what the job produced. */
export type Checker = 'theme_gate' | 'data_check';

export interface JobProduct {
  readonly themeChanged: boolean;
  readonly dataChanged: boolean;
}

export function checkersFor(product: JobProduct): readonly Checker[] {
  const out: Checker[] = [];
  if (product.themeChanged) out.push('theme_gate');
  if (product.dataChanged) out.push('data_check');
  return out;
}
