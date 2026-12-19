// When a job is due for the sweeper (spec 12.2), written once as SQL conditions
// and used twice: to list what is due across stores, and to guard the move of
// each job so that it happens only if it is still due. `now` is the injected
// clock's reading; the database never reads its own.
import { sql, type RawBuilder } from 'kysely';
import { JOB_LIMITS } from '../../domain/job.ts';
import type { DueAction } from '../../application/jobs/ports.ts';

const ago = (now: Date, ms: number): Date => new Date(now.getTime() - ms);

export const ACTIVE_STATES_SQL = sql.raw(`('queued', 'running', 'waiting_answer', 'gating', 'repairing')`);
export const LEASED_STATES_SQL = sql.raw(`('running', 'gating', 'repairing')`);

const WORKING = sql`state IN ('running', 'gating', 'repairing')`;

const CONDITIONS: Readonly<Record<DueAction, (now: Date) => RawBuilder<boolean>>> = {
  queue_timeout: (now) => sql<boolean>`(state = 'queued' AND state_since <= ${ago(now, JOB_LIMITS.queuedTimeoutMs)}::timestamptz)`,
  // Work used before this stretch, plus this stretch so far.
  work_timeout: (now) => sql<boolean>`(${WORKING}
    AND work_ms + coalesce(extract(epoch FROM (${now}::timestamptz - work_started_at)) * 1000, 0)
        >= ${JOB_LIMITS.workTimeoutMs}::numeric)`,
  answer_timeout: (now) => sql<boolean>`(state = 'waiting_answer' AND state_since <= ${ago(now, JOB_LIMITS.answerTimeoutMs)}::timestamptz)`,
  recover: (now) => sql<boolean>`(${WORKING} AND lease_owner IS NOT NULL
    AND heartbeat_at <= ${ago(now, JOB_LIMITS.leaseLostMs)}::timestamptz AND attempt < ${JOB_LIMITS.maxAttempts})`,
  exhaust: (now) => sql<boolean>`(${WORKING} AND lease_owner IS NOT NULL
    AND heartbeat_at <= ${ago(now, JOB_LIMITS.leaseLostMs)}::timestamptz AND attempt >= ${JOB_LIMITS.maxAttempts})`,
};

export function dueCondition(action: DueAction, now: Date): RawBuilder<boolean> {
  return CONDITIONS[action](now);
}

/** The one action a job is due for, an end before a recovery. */
export function dueAction(now: Date): RawBuilder<string | null> {
  return sql<string | null>`CASE
    WHEN ${dueCondition('work_timeout', now)} THEN 'work_timeout'
    WHEN ${dueCondition('queue_timeout', now)} THEN 'queue_timeout'
    WHEN ${dueCondition('answer_timeout', now)} THEN 'answer_timeout'
    WHEN ${dueCondition('recover', now)} THEN 'recover'
    WHEN ${dueCondition('exhaust', now)} THEN 'exhaust'
  END`;
}
