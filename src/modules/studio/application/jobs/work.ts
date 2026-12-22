// What a worker does with a job between the moves: take it, keep its lease,
// record what the checkers said, note what it produced and write progress.
import { AppError } from '../../../../kernel/errors.ts';
import { ACTIVE_STATES, JOB_LIMITS, LEASED_STATES, TERMINAL_STATES, type Checker } from '../../domain/job.ts';
import type { JobsContext } from './context.ts';
import type { EventKind, EventPayload, JobEventRecord, JobRecord } from './ports.ts';
import { stateEvent } from './transitions.ts';

const CLAIM_BATCH = 20;

interface JobAddress {
  readonly storeId: string;
  readonly jobId: string;
}

export function getJob(ctx: JobsContext, input: JobAddress): Promise<JobRecord | undefined> {
  return ctx.store.inTransaction(input.storeId, (tx) => tx.job(input.jobId));
}

/**
 * Takes one job for `owner`: a queued job becomes running (claimed); a leased
 * job that a recovery or an answer left without a worker gets this one. A job
 * somebody else holds is not taken.
 */
export function claimJob(ctx: JobsContext, input: JobAddress & { readonly owner: string }): Promise<JobRecord | undefined> {
  return ctx.store.inTransaction(input.storeId, async (tx) => {
    const job = await tx.job(input.jobId);
    if (job === undefined) return undefined;
    const at = ctx.clock.now();
    if (job.state === 'queued') {
      const moved = await tx.transition({ jobId: job.id, from: 'queued', to: 'running', reason: 'claimed', at, newOwner: input.owner });
      if (moved === undefined) return undefined;
      await tx.appendEvent(job.id, 'state', stateEvent('queued', 'running', 'claimed', moved.attempt), at);
      return moved;
    }
    if (LEASED_STATES.includes(job.state) && job.leaseOwner === undefined) return tx.claimOrphan(job.id, input.owner, at);
    return undefined;
  });
}

/** The oldest job any store has waiting for a worker, across all stores. */
export async function claimNext(ctx: JobsContext, owner: string): Promise<JobRecord | undefined> {
  const candidates = await ctx.store.claimable(CLAIM_BATCH);
  for (const candidate of candidates) {
    const claimed = await claimJob(ctx, { storeId: candidate.storeId, jobId: candidate.jobId, owner });
    if (claimed !== undefined) return claimed;
  }
  return undefined;
}

/** False means the lease is no longer this worker's: it must stop. */
export function heartbeat(ctx: JobsContext, input: JobAddress & { readonly owner: string }): Promise<boolean> {
  return ctx.store.inTransaction(input.storeId, (tx) => tx.heartbeat(input.jobId, input.owner, ctx.clock.now()));
}

export interface RecordCheckInput extends JobAddress {
  readonly checker: Checker;
  readonly passed: boolean;
  /** What the checker returned; the database holds it to the verdict. */
  readonly result: unknown;
  /** Of the theme gate: the version it ran on. A data check has none. */
  readonly themeVersionId?: string;
}

export type RecordCheckResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: 'not_found' | 'not_gating' | 'already_recorded' };

export async function recordCheck(ctx: JobsContext, input: RecordCheckInput): Promise<RecordCheckResult> {
  const needsVersion = input.checker === 'theme_gate';
  if (needsVersion !== (input.themeVersionId !== undefined)) throw new AppError('invalid', 'jobs.check_version', { details: { checker: input.checker } });
  if (typeof input.result !== 'object' || input.result === null || Array.isArray(input.result)) {
    throw new AppError('invalid', 'jobs.check_result_shape');
  }
  return ctx.store.inTransaction(input.storeId, async (tx): Promise<RecordCheckResult> => {
    const job = await tx.job(input.jobId);
    if (job === undefined) return { ok: false, reason: 'not_found' };
    if (job.state !== 'gating') return { ok: false, reason: 'not_gating' };
    const at = ctx.clock.now();
    const stored = await tx.insertCheck({
      id: ctx.newId(),
      jobId: input.jobId,
      checker: input.checker,
      passed: input.passed,
      result: input.result,
      themeVersionId: input.themeVersionId,
      createdAt: at,
    });
    if (!stored) return { ok: false, reason: 'already_recorded' };
    await tx.appendEvent(input.jobId, 'gate_result', { checker: input.checker, passed: input.passed, round: job.repairCount }, at);
    return { ok: true };
  });
}

/** The version the job itself last saved and the gate passed: where a recovered run goes on from. */
export function lastPassedVersion(ctx: JobsContext, input: JobAddress): Promise<string | undefined> {
  return ctx.store.inTransaction(input.storeId, (tx) => tx.lastPassedVersion(input.jobId));
}

/** Notes what the job produced, which decides the checkers it must pass. Flags only ever go up. */
export function markProduced(
  ctx: JobsContext,
  input: JobAddress & { readonly themeChanged?: boolean; readonly dataChanged?: boolean },
): Promise<JobRecord | undefined> {
  return ctx.store.inTransaction(input.storeId, (tx) =>
    tx.markProduced(input.jobId, input.themeChanged === true, input.dataChanged === true),
  );
}

const MAX_SUMMARY = 4000;

/** Keeps what the engine said it did, on the job, for the next job's context pack. A job that ended keeps what it had. */
export function setSummary(ctx: JobsContext, input: JobAddress & { readonly summary: string; readonly owner: string }): Promise<boolean> {
  const summary = input.summary.trim().slice(0, MAX_SUMMARY);
  if (summary === '') return Promise.resolve(false);
  return ctx.store.inTransaction(input.storeId, (tx) => tx.setSummary(input.jobId, summary, input.owner));
}

/** The jobs of a store that succeeded, with what they said they did, newest first. */
export function recentSucceeded(ctx: JobsContext, input: { readonly storeId: string; readonly limit: number }): Promise<readonly JobRecord[]> {
  return ctx.store.inTransaction(input.storeId, (tx) => tx.recentSucceeded(input.limit));
}

export type CountModelRequestResult =
  | { readonly ok: true; readonly count: number }
  | { readonly ok: false; readonly reason: 'cap_reached' | 'not_active' };

/** Adds one model request to the job's count, up to 150 across all attempts. */
export function countModelRequest(ctx: JobsContext, input: JobAddress): Promise<CountModelRequestResult> {
  return ctx.store.inTransaction(input.storeId, async (tx): Promise<CountModelRequestResult> => {
    const count = await tx.countModelRequest(input.jobId, JOB_LIMITS.maxModelRequests);
    if (count !== undefined) return { ok: true, count };
    const job = await tx.job(input.jobId);
    return { ok: false, reason: job !== undefined && ACTIVE_STATES.includes(job.state) ? 'cap_reached' : 'not_active' };
  });
}

export type AppendEventResult =
  | { readonly ok: true; readonly seq: number }
  | { readonly ok: false; readonly reason: 'not_found' | 'ended' };

/** Writes one progress event. A job that ended takes only its own `state` events. */
export function appendEvent(
  ctx: JobsContext,
  input: JobAddress & { readonly kind: EventKind; readonly payload: EventPayload },
): Promise<AppendEventResult> {
  return ctx.store.inTransaction(input.storeId, async (tx): Promise<AppendEventResult> => {
    const job = await tx.job(input.jobId);
    if (job === undefined) return { ok: false, reason: 'not_found' };
    if (TERMINAL_STATES.includes(job.state) && input.kind !== 'state') return { ok: false, reason: 'ended' };
    return { ok: true, seq: await tx.appendEvent(input.jobId, input.kind, input.payload, ctx.clock.now()) };
  });
}

export function events(ctx: JobsContext, input: JobAddress): Promise<readonly JobEventRecord[]> {
  return ctx.store.inTransaction(input.storeId, (tx) => tx.events(input.jobId));
}
