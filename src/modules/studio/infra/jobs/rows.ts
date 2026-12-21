// Reading job rows back as typed records. A value the database holds that the
// code does not know is a bug to be loud about, never to be passed along.
import { sql } from 'kysely';
import { FAILURE_REASONS, JOB_KINDS, JOB_STATES, type FailureReason, type JobKind, type JobState, type TransitionReason } from '../../domain/job.ts';
import { JOB_SCOPES, type JobScope } from '../../domain/usage.ts';
import { EVENT_KINDS, TRANSITION_REASONS, type EventKind, type EventPayload, type JobRecord } from '../../application/jobs/ports.ts';

/** The columns of a job, in the order JobRow lists them. */
export const JOB_COLUMNS = sql.raw(
  `store_id, id, account_id, kind, state, request, failure_reason, last_reason, attempt, repair_count,
   model_requests, theme_changed, data_changed, base_theme_version_id, ui_locale, result_theme_version_id,
   lease_owner, heartbeat_at, created_at, state_since, work_ms, work_started_at, summary`,
);

export interface JobRow {
  readonly store_id: string;
  readonly id: string;
  readonly account_id: string;
  readonly kind: string;
  readonly state: string;
  readonly request: string;
  readonly failure_reason: string | null;
  readonly last_reason: string | null;
  readonly attempt: number;
  readonly repair_count: number;
  readonly model_requests: number;
  readonly theme_changed: boolean;
  readonly data_changed: boolean;
  readonly base_theme_version_id: string | null;
  readonly ui_locale: string | null;
  readonly result_theme_version_id: string | null;
  readonly lease_owner: string | null;
  readonly heartbeat_at: Date | null;
  readonly created_at: Date;
  readonly state_since: Date;
  /** bigint comes back from pg as a string. */
  readonly work_ms: string;
  readonly work_started_at: Date | null;
  readonly summary: string | null;
}

function known<T extends string>(all: readonly T[], value: string, what: string): T {
  const found = all.find((candidate) => candidate === value);
  if (found === undefined) throw new Error(`unknown ${what} ${value}`);
  return found;
}

export const toJobKind = (value: string): JobKind => known(JOB_KINDS, value, 'job kind');
export const toJobState = (value: string): JobState => known(JOB_STATES, value, 'job state');
export const toEventKind = (value: string): EventKind => known(EVENT_KINDS, value, 'event kind');

function toFailureReason(value: string | null): FailureReason | undefined {
  return value === null ? undefined : known(FAILURE_REASONS, value, 'failure reason');
}

function toTransitionReason(value: string | null): TransitionReason | undefined {
  return value === null ? undefined : known(TRANSITION_REASONS, value, 'transition reason');
}

export function toScopes(values: readonly string[]): readonly JobScope[] {
  return values.map((value) => known(JOB_SCOPES, value, 'job scope'));
}

export function toPayload(value: unknown): EventPayload {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('an event payload is not an object');
  return Object.fromEntries(Object.entries(value));
}

export function toJobRecord(row: JobRow): JobRecord {
  return {
    storeId: row.store_id,
    id: row.id,
    accountId: row.account_id,
    kind: toJobKind(row.kind),
    state: toJobState(row.state),
    request: row.request,
    failureReason: toFailureReason(row.failure_reason),
    lastReason: toTransitionReason(row.last_reason),
    attempt: row.attempt,
    repairCount: row.repair_count,
    modelRequests: row.model_requests,
    themeChanged: row.theme_changed,
    dataChanged: row.data_changed,
    baseThemeVersionId: row.base_theme_version_id ?? undefined,
    uiLocale: row.ui_locale === 'ar' || row.ui_locale === 'en' ? row.ui_locale : undefined,
    resultThemeVersionId: row.result_theme_version_id ?? undefined,
    leaseOwner: row.lease_owner ?? undefined,
    heartbeatAt: row.heartbeat_at ?? undefined,
    createdAt: row.created_at,
    stateSince: row.state_since,
    workMs: Number(row.work_ms),
    workStartedAt: row.work_started_at ?? undefined,
    summary: row.summary ?? undefined,
  };
}
