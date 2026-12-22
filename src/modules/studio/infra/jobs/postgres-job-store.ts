// JobStore on Postgres through the kernel's withStore (the app role, row level
// security on, one transaction per call) and withPlatform (the two lists the
// workers start from). The rules themselves (the transition table, "done" only
// with a passing check, one active job per store, the counters, the token
// revocation) are the database's; this file only says which row to move.
import { sql, type RawBuilder } from 'kysely';
import type { Database, Tx } from '../../../../kernel/db/index.ts';
import { appendEvent } from '../../../../kernel/events/append.ts';
import { TERMINAL_STATES, type Checker, type JobState } from '../../domain/job.ts';
import type { DueAction, DueJob, JobRecord, JobStore, JobTransaction } from '../../application/jobs/ports.ts';
import { ACTIVE_STATES_SQL, LEASED_STATES_SQL, dueAction, dueCondition } from './due.ts';
import { JOB_COLUMNS, toEventKind, toJobRecord, toJobState, toPayload, toScopes, type JobRow } from './rows.ts';
import { DUE_ACTIONS } from '../../application/jobs/ports.ts';

/** What the event says of an end: done, failed (a time-out is a failure to the merchant) or cancelled. */
function outcomeOf(state: JobState): 'done' | 'failed' | 'cancelled' {
  if (state === 'succeeded') return 'done';
  return state === 'cancelled' ? 'cancelled' : 'failed';
}

function jobTransaction(tx: Tx, storeId: string): JobTransaction {
  const returning = async (query: RawBuilder<JobRow>) => {
    const r = await query.execute(tx);
    const row = r.rows[0];
    return row === undefined ? undefined : toJobRecord(row);
  };

  // The end of a job is announced in the transaction that makes it, once: only a move out of an active state gets here, and none leaves an end state.
  const announceEnd = async (job: JobRecord, at: Date): Promise<void> => {
    if (!TERMINAL_STATES.includes(job.state)) return;
    const event = { type: 'studio.job_finished', entityType: 'build_job', entityId: job.id, entityVersion: 1, payload: { outcome: outcomeOf(job.state), kind: job.kind } };
    await appendEvent(tx, event, { now: () => at });
  };

  return {
    async insertJob(job) {
      // The partial unique index is the one-active-job rule; a conflict on it is "not inserted".
      const r = await sql`
        INSERT INTO build_jobs (store_id, id, account_id, kind, request, base_theme_version_id, ui_locale, created_at, state_since)
        VALUES (${storeId}, ${job.id}, ${job.accountId}, ${job.kind}, ${job.request},
                ${job.baseThemeVersionId ?? null}::uuid, ${job.uiLocale ?? null}, ${job.createdAt}, ${job.createdAt})
        ON CONFLICT (store_id) WHERE state IN ('queued', 'running', 'waiting_answer', 'gating', 'repairing') DO NOTHING`.execute(tx);
      return (r.numAffectedRows ?? 0n) === 1n;
    },

    async insertToken(token) {
      await sql`
        INSERT INTO job_tokens (store_id, id, job_id, token_hash, scopes, created_at, expires_at)
        VALUES (${storeId}, ${token.id}, ${token.jobId}, ${token.tokenHash}, ${token.scopes}::text[],
                ${token.createdAt}, ${token.expiresAt})`.execute(tx);
    },

    job: (jobId) => returning(sql<JobRow>`SELECT ${JOB_COLUMNS} FROM build_jobs WHERE store_id = ${storeId} AND id = ${jobId}`),

    async recentJobs(limit) {
      const r = await sql<JobRow>`SELECT ${JOB_COLUMNS} FROM build_jobs WHERE store_id = ${storeId} ORDER BY created_at DESC, id DESC LIMIT ${limit}`.execute(tx);
      return r.rows.map((row) => toJobRecord(row));
    },

    async transition(c) {
      const owner = c.owner === undefined ? sql`` : sql`AND lease_owner = ${c.owner}`;
      const moved = await returning(sql<JobRow>`
        UPDATE build_jobs SET
          state = ${c.to},
          last_reason = ${c.reason},
          state_since = GREATEST(state_since, ${c.at}::timestamptz),
          failure_reason = ${c.failureReason ?? null},
          repair_count = repair_count + ${c.to === 'repairing' && c.from !== 'repairing' ? 1 : 0},
          lease_owner = coalesce(${c.newOwner ?? null}::text, lease_owner),
          heartbeat_at = CASE WHEN ${c.newOwner ?? null}::text IS NOT NULL THEN ${c.at}::timestamptz ELSE heartbeat_at END,
          result_theme_version_id = coalesce(${c.resultThemeVersionId ?? null}::uuid, result_theme_version_id)
        WHERE store_id = ${storeId} AND id = ${c.jobId} AND state = ${c.from} ${owner}
        RETURNING ${JOB_COLUMNS}`);
      if (moved !== undefined) await announceEnd(moved, c.at);
      return moved;
    },

    claimOrphan: (jobId, owner, at) =>
      returning(sql<JobRow>`
        UPDATE build_jobs SET lease_owner = ${owner}, heartbeat_at = ${at}::timestamptz
        WHERE store_id = ${storeId} AND id = ${jobId} AND state IN ('running', 'gating', 'repairing') AND lease_owner IS NULL
        RETURNING ${JOB_COLUMNS}`),

    async heartbeat(jobId, owner, at) {
      const r = await sql`
        UPDATE build_jobs SET heartbeat_at = ${at}::timestamptz
        WHERE store_id = ${storeId} AND id = ${jobId} AND lease_owner = ${owner}
          AND state IN ('running', 'gating', 'repairing')`.execute(tx);
      return (r.numAffectedRows ?? 0n) === 1n;
    },

    async appendEvent(jobId, kind, payload, at) {
      // The seq is given by the database, under a lock on the job row.
      const r = await sql<{ seq: number }>`
        INSERT INTO job_events (store_id, job_id, kind, payload, created_at)
        VALUES (${storeId}, ${jobId}, ${kind}, ${JSON.stringify(payload)}::jsonb, ${at})
        RETURNING seq`.execute(tx);
      const row = r.rows[0];
      if (row === undefined) throw new Error('an event was inserted without a number');
      return row.seq;
    },

    async events(jobId) {
      const r = await sql<{ seq: number; kind: string; payload: unknown; created_at: Date }>`
        SELECT seq, kind, payload, created_at FROM job_events
        WHERE store_id = ${storeId} AND job_id = ${jobId} ORDER BY seq`.execute(tx);
      return r.rows.map((row) => ({ seq: row.seq, kind: toEventKind(row.kind), payload: toPayload(row.payload), createdAt: row.created_at }));
    },

    async passingCheckers(jobId, round, themeVersionId) {
      const r = await sql<{ checker: string }>`
        SELECT checker FROM job_checks
        WHERE store_id = ${storeId} AND job_id = ${jobId} AND round = ${round} AND passed
          AND (checker = 'data_check' OR theme_version_id = ${themeVersionId ?? null}::uuid)`.execute(tx);
      return r.rows.map((row): Checker => (row.checker === 'theme_gate' ? 'theme_gate' : 'data_check'));
    },

    async insertCheck(check) {
      const r = await sql`
        INSERT INTO job_checks (store_id, job_id, id, checker, passed, result, theme_version_id, created_at)
        VALUES (${storeId}, ${check.jobId}, ${check.id}, ${check.checker}, ${check.passed},
                ${JSON.stringify(check.result)}::jsonb, ${check.themeVersionId ?? null}::uuid, ${check.createdAt})
        ON CONFLICT ON CONSTRAINT job_checks_one_per_round_key DO NOTHING`.execute(tx);
      return (r.numAffectedRows ?? 0n) === 1n;
    },

    async lastPassedVersion(jobId) {
      const r = await sql<{ theme_version_id: string }>`
        SELECT theme_version_id FROM job_checks
        WHERE store_id = ${storeId} AND job_id = ${jobId} AND checker = 'theme_gate' AND passed AND theme_version_id IS NOT NULL
        ORDER BY round DESC, created_at DESC LIMIT 1`.execute(tx);
      return r.rows[0]?.theme_version_id;
    },

    markProduced: (jobId, themeChanged, dataChanged) =>
      returning(sql<JobRow>`
        UPDATE build_jobs SET theme_changed = theme_changed OR ${themeChanged}, data_changed = data_changed OR ${dataChanged}
        WHERE store_id = ${storeId} AND id = ${jobId} AND state IN ${ACTIVE_STATES_SQL}
        RETURNING ${JOB_COLUMNS}`),

    async setSummary(jobId, summary, owner) {
      const r = await sql`
        UPDATE build_jobs SET summary = ${summary}
        WHERE store_id = ${storeId} AND id = ${jobId} AND state IN ${LEASED_STATES_SQL} AND lease_owner = ${owner}`.execute(tx);
      return (r.numAffectedRows ?? 0n) === 1n;
    },

    async recentSucceeded(limit) {
      const r = await sql<JobRow>`
        SELECT ${JOB_COLUMNS} FROM build_jobs
        WHERE store_id = ${storeId} AND state = 'succeeded' AND summary IS NOT NULL
        ORDER BY created_at DESC, id DESC LIMIT ${limit}`.execute(tx);
      return r.rows.map(toJobRecord);
    },

    async countModelRequest(jobId, cap) {
      const r = await sql<{ model_requests: number }>`
        UPDATE build_jobs SET model_requests = model_requests + 1
        WHERE store_id = ${storeId} AND id = ${jobId} AND state IN ${ACTIVE_STATES_SQL} AND model_requests < ${cap}
        RETURNING model_requests`.execute(tx);
      return r.rows[0]?.model_requests;
    },

    async extendTokens(jobId, expiresAt) {
      await sql`
        UPDATE job_tokens SET expires_at = GREATEST(expires_at, ${expiresAt}::timestamptz)
        WHERE store_id = ${storeId} AND job_id = ${jobId} AND revoked_at IS NULL`.execute(tx);
    },

    async liveToken(tokenHash, now) {
      const r = await sql<{ job_id: string; account_id: string; scopes: string[] }>`
        SELECT t.job_id, j.account_id, t.scopes
        FROM job_tokens t
        JOIN build_jobs j ON j.store_id = t.store_id AND j.id = t.job_id
        WHERE t.store_id = ${storeId} AND t.token_hash = ${tokenHash}
          AND t.revoked_at IS NULL AND t.expires_at > ${now}::timestamptz
          AND j.state IN ('queued', 'running', 'gating', 'repairing')`.execute(tx);
      const row = r.rows[0];
      return row === undefined ? undefined : { jobId: row.job_id, accountId: row.account_id, scopes: toScopes(row.scopes) };
    },

    async sweep(due, now) {
      const moved = await returning(sweepQuery(storeId, due, now));
      if (moved !== undefined) await announceEnd(moved, now);
      return moved;
    },
  };
}

/** What each due action does to the row; the guard that makes it safe is added by sweepQuery. */
const SWEEP_SETS: Readonly<Record<DueAction, (at: RawBuilder<unknown>) => RawBuilder<unknown>>> = {
  queue_timeout: (at) => sql`state = 'timed_out', last_reason = 'timed_out', failure_reason = 'busy', state_since = ${at}`,
  work_timeout: (at) => sql`state = 'timed_out', last_reason = 'timed_out', state_since = ${at}`,
  answer_timeout: (at) => sql`state = 'cancelled', last_reason = 'answer_timeout', state_since = ${at}`,
  recover: () => sql`attempt = attempt + 1, last_reason = 'recovered', lease_owner = NULL, heartbeat_at = NULL`,
  exhaust: (at) => sql`state = 'failed', last_reason = 'fatal', failure_reason = 'recoveries_exhausted', state_since = ${at}`,
};

/** The move for one due job, guarded by the very condition that made it due and by what the sweeper saw. */
function sweepQuery(storeId: string, due: DueJob, now: Date): RawBuilder<JobRow> {
  const at = sql`GREATEST(state_since, ${now}::timestamptz)`;
  return sql<JobRow>`UPDATE build_jobs SET ${SWEEP_SETS[due.action](at)}
    WHERE store_id = ${storeId} AND id = ${due.jobId} AND state = ${due.state} AND attempt = ${due.attempt}
      AND ${dueCondition(due.action, now)}
    RETURNING ${JOB_COLUMNS}`;
}

function toDueAction(value: string): DueJob['action'] {
  const found = DUE_ACTIONS.find((action) => action === value);
  if (found === undefined) throw new Error(`unknown due action ${value}`);
  return found;
}

export function createPostgresJobStore(db: Pick<Database, 'withStore' | 'withPlatform'>): JobStore {
  return {
    inTransaction: (storeId, fn) => db.withStore(storeId, (tx) => fn(jobTransaction(tx, storeId))),

    claimable: (limit) =>
      db.withPlatform(async (tx) => {
        const r = await sql<{ store_id: string; id: string }>`
          SELECT store_id, id FROM build_jobs
          WHERE state = 'queued' OR (state IN ('running', 'gating', 'repairing') AND lease_owner IS NULL)
          ORDER BY created_at, id LIMIT ${limit}`.execute(tx);
        return r.rows.map((row) => ({ storeId: row.store_id, jobId: row.id }));
      }),

    due: (now, limit) =>
      db.withPlatform(async (tx) => {
        const r = await sql<{ store_id: string; id: string; state: string; attempt: number; action: string }>`
          SELECT store_id, id, state, attempt, action FROM (
            SELECT store_id, id, state, attempt, created_at, ${dueAction(now)} AS action
            FROM build_jobs WHERE state IN ${ACTIVE_STATES_SQL}
          ) due
          WHERE action IS NOT NULL ORDER BY created_at, id LIMIT ${limit}`.execute(tx);
        return r.rows.map((row) => ({
          storeId: row.store_id,
          jobId: row.id,
          state: toJobState(row.state),
          attempt: row.attempt,
          action: toDueAction(row.action),
        }));
      }),
  };
}
