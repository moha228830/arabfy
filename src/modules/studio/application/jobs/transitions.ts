// Moving a job along the table of spec 12.2. Every move is compare-then-swap:
// it names the state it expects, and when somebody else got there first the
// answer is `lost`, never an overwrite. Each move writes its `state` event in
// the same transaction, so the progress screen and the row never disagree.
import { AppError } from '../../../../kernel/errors.ts';
import {
  ACTIVE_STATES,
  canTransition,
  checkersFor,
  JOB_LIMITS,
  type Checker,
  type FailureReason,
  type JobState,
  type TransitionReason,
} from '../../domain/job.ts';
import type { JobsContext } from './context.ts';
import type { EventPayload, JobRecord, JobTransaction } from './ports.ts';
import { resumedTokenExpiry } from './token.ts';

export interface TransitionInput {
  readonly storeId: string;
  readonly jobId: string;
  readonly from: JobState;
  readonly to: JobState;
  readonly reason: TransitionReason;
  /** The worker that holds the lease; required for the moves only the worker makes. */
  readonly owner?: string;
  readonly failureReason?: FailureReason;
  /** On `gate_passed`: the theme version the job offers for publishing. */
  readonly resultThemeVersionId?: string;
}

export type TransitionResult =
  | { readonly ok: true; readonly job: JobRecord }
  | { readonly ok: false; readonly reason: 'lost' | 'nothing_changed' | 'repairs_exhausted' }
  | { readonly ok: false; readonly reason: 'checks_missing'; readonly missing: readonly Checker[] };

export type CancelResult =
  | { readonly ok: true; readonly job: JobRecord }
  | { readonly ok: false; readonly reason: 'not_found' | 'already_ended' };

/** The moves only the worker holding the lease may make. */
const WORKER_MOVES: readonly TransitionReason[] = [
  'asked',
  'engine_done',
  'gate_passed',
  'gate_failed_repairable',
  'gate_failed_final',
  'fatal',
];

export function stateEvent(from: JobState, to: JobState, reason: TransitionReason | undefined, attempt: number): EventPayload {
  return { from, to, reason: reason ?? null, attempt };
}

function failureFor(input: TransitionInput): FailureReason | undefined {
  const { to, reason, failureReason } = input;
  if (to === 'failed') {
    const given = failureReason ?? (reason === 'gate_failed_final' ? 'design_rejected' : undefined);
    if (given === undefined) throw new AppError('invalid', 'jobs.failure_reason_required');
    return given;
  }
  if (failureReason === undefined) return undefined;
  if (to === 'timed_out' && failureReason === 'busy') return failureReason;
  throw new AppError('invalid', 'jobs.failure_reason_not_allowed', { details: { to, failureReason } });
}

function validate(input: TransitionInput): FailureReason | undefined {
  const { from, to, reason } = input;
  if (reason === 'claimed' || reason === 'recovered') {
    throw new AppError('invalid', 'jobs.reserved_reason', { details: { reason } });
  }
  if (!canTransition(from, to, reason)) {
    throw new AppError('invalid', 'jobs.transition_not_allowed', { details: { from, to, reason } });
  }
  if (WORKER_MOVES.includes(reason) && input.owner === undefined) {
    throw new AppError('invalid', 'jobs.owner_required', { details: { reason } });
  }
  return failureFor(input);
}

/** What the gate needs before it may say "done": checked here to give a reason, enforced again by the database. */
async function gateVerdict(tx: JobTransaction, job: JobRecord, input: TransitionInput): Promise<TransitionResult | undefined> {
  if (!job.themeChanged && !job.dataChanged) return { ok: false, reason: 'nothing_changed' };
  if (!job.themeChanged && input.resultThemeVersionId !== undefined) {
    throw new AppError('invalid', 'jobs.result_without_theme');
  }
  const passing = await tx.passingCheckers(job.id, job.repairCount, input.resultThemeVersionId);
  const missing = checkersFor(job).filter((checker) => !passing.includes(checker));
  return missing.length === 0 ? undefined : { ok: false, reason: 'checks_missing', missing };
}

/** One move inside an open transaction; callers add what else must commit with it. */
export async function moveInTransaction(ctx: JobsContext, tx: JobTransaction, input: TransitionInput): Promise<TransitionResult> {
  const failureReason = validate(input);
  const job = await tx.job(input.jobId);
  if (job === undefined || job.state !== input.from) return { ok: false, reason: 'lost' };

  if (input.reason === 'gate_passed') {
    const refused = await gateVerdict(tx, job, input);
    if (refused !== undefined) return refused;
  }
  if (input.reason === 'gate_failed_repairable' && job.repairCount >= JOB_LIMITS.maxRepairs) {
    return { ok: false, reason: 'repairs_exhausted' };
  }

  const at = ctx.clock.now();
  const moved = await tx.transition({
    jobId: input.jobId,
    from: input.from,
    to: input.to,
    reason: input.reason,
    at,
    ...(input.owner === undefined ? {} : { owner: input.owner }),
    ...(failureReason === undefined ? {} : { failureReason }),
    ...(input.resultThemeVersionId === undefined ? {} : { resultThemeVersionId: input.resultThemeVersionId }),
  });
  if (moved === undefined) return { ok: false, reason: 'lost' };
  await tx.appendEvent(input.jobId, 'state', stateEvent(input.from, input.to, input.reason, moved.attempt), at);
  return { ok: true, job: moved };
}

export async function transition(ctx: JobsContext, input: TransitionInput): Promise<TransitionResult> {
  validate(input);
  return ctx.store.inTransaction(input.storeId, (tx) => moveInTransaction(ctx, tx, input));
}

const CANCEL_TRIES = 5;

/** Stops a job from whatever active state it is in. A job that already ended is `already_ended`. */
export async function cancel(ctx: JobsContext, input: { readonly storeId: string; readonly jobId: string }): Promise<CancelResult> {
  for (let attempt = 0; attempt < CANCEL_TRIES; attempt += 1) {
    const result = await ctx.store.inTransaction(input.storeId, async (tx): Promise<CancelResult | undefined> => {
      const job = await tx.job(input.jobId);
      if (job === undefined) return { ok: false, reason: 'not_found' };
      if (!ACTIVE_STATES.includes(job.state)) return { ok: false, reason: 'already_ended' };
      const at = ctx.clock.now();
      const moved = await tx.transition({ jobId: job.id, from: job.state, to: 'cancelled', reason: 'cancelled_by_user', at });
      // Somebody moved it between the read and the swap (a gate, a recovery): look again.
      if (moved === undefined) return undefined;
      await tx.appendEvent(job.id, 'state', stateEvent(job.state, 'cancelled', 'cancelled_by_user', moved.attempt), at);
      return { ok: true, job: moved };
    });
    if (result !== undefined) return result;
  }
  throw new AppError('conflict', 'jobs.cancel_contended');
}

/** The job asks the merchant a question: running -> waiting_answer, the token suspended with it. */
export async function ask(
  ctx: JobsContext,
  input: { readonly storeId: string; readonly jobId: string; readonly owner: string; readonly text: string },
): Promise<TransitionResult> {
  const move: TransitionInput = {
    storeId: input.storeId,
    jobId: input.jobId,
    from: 'running',
    to: 'waiting_answer',
    reason: 'asked',
    owner: input.owner,
  };
  validate(move);
  return ctx.store.inTransaction(input.storeId, async (tx) => {
    const result = await moveInTransaction(ctx, tx, move);
    if (result.ok) await tx.appendEvent(input.jobId, 'question', { text: input.text }, ctx.clock.now());
    return result;
  });
}

/** The merchant answers: waiting_answer -> running (a worker takes it next), the token alive again. */
export async function answer(
  ctx: JobsContext,
  input: { readonly storeId: string; readonly jobId: string; readonly text: string },
): Promise<TransitionResult> {
  const move: TransitionInput = { storeId: input.storeId, jobId: input.jobId, from: 'waiting_answer', to: 'running', reason: 'answered' };
  validate(move);
  return ctx.store.inTransaction(input.storeId, async (tx) => {
    const result = await moveInTransaction(ctx, tx, move);
    if (!result.ok) return result;
    const at = ctx.clock.now();
    await tx.appendEvent(input.jobId, 'answer', { text: input.text }, at);
    await tx.extendTokens(input.jobId, resumedTokenExpiry(at, result.job.workMs));
    return result;
  });
}
