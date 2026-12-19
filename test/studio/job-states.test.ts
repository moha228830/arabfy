// BLD-2: every (from, to, reason) of the job state machine. What is in the
// table of spec 12.2 succeeds and the rest is refused, in the pure checker
// (canTransition) and in the database trigger alike. The cases are generated
// from JOB_STATES and the reasons, so a new state or reason is covered the day
// it is added. The database half runs as the superuser inside a transaction
// that is rolled back, with the row planted in the state under test.
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  canTransition,
  JOB_STATES,
  TERMINAL_STATES,
  TRANSITIONS,
  type JobState,
  type TransitionReason,
} from '../../src/modules/studio/domain/job.ts';
import { TRANSITION_REASONS } from '../../src/modules/studio/application/jobs/ports.ts';
import { insertStore } from '../support/tenant-tables.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';

// A compile error here means the contract gained a reason this test does not know.
const KNOWN: Readonly<Record<TransitionReason, true>> = {
  claimed: true,
  asked: true,
  answered: true,
  engine_done: true,
  gate_passed: true,
  gate_failed_repairable: true,
  gate_failed_final: true,
  cancelled_by_user: true,
  answer_timeout: true,
  timed_out: true,
  fatal: true,
  recovered: true,
};

const REASONS = TRANSITION_REASONS;
const T0 = '2030-01-01T00:00:00.000Z';
const T1 = '2030-01-01T00:01:00.000Z';
const T2 = '2030-01-01T00:02:00.000Z';
const LEASED: readonly JobState[] = ['running', 'gating', 'repairing'];

let td: TestDatabase;
let storeId: string;
let client: pg.PoolClient;

beforeAll(async () => {
  td = await createTestDatabase();
  storeId = await insertStore(td, 'states-shop');
  client = await td.admin.connect();
});

afterAll(async () => {
  client.release();
  await td.drop();
});

const EARLIER_REASON: Readonly<Record<JobState, string | null>> = {
  queued: null,
  running: 'claimed',
  waiting_answer: 'asked',
  gating: 'engine_done',
  repairing: 'gate_failed_repairable',
  succeeded: 'gate_passed',
  failed: 'fatal',
  cancelled: 'cancelled_by_user',
  timed_out: 'timed_out',
};

/** Plants a well-formed job in `from`. A gating job has finished its data check, so a pass is legal. */
async function plant(from: JobState, jobId: string): Promise<void> {
  const leased = LEASED.includes(from);
  await client.query("SET LOCAL session_replication_role = 'replica'");
  await client.query(
    `INSERT INTO build_jobs
       (store_id, id, account_id, kind, state, request, failure_reason, last_reason, attempt, repair_count,
        theme_changed, data_changed, created_at, state_since, lease_owner, heartbeat_at, work_ms, work_started_at)
     VALUES ($1, $2, $3, 'edit', $4, 'x', $5, $6, 0, $7, false, $8, $9, $10, $11, $12, $13, $14)`,
    [
      storeId,
      jobId,
      jobId,
      from,
      from === 'failed' ? 'engine_error' : null,
      EARLIER_REASON[from],
      from === 'repairing' ? 1 : 0,
      from === 'gating' || from === 'succeeded',
      T0,
      from === 'queued' ? T0 : T1,
      leased ? 'w1' : null,
      leased ? T1 : null,
      from === 'waiting_answer' ? 60_000 : 0,
      leased ? T1 : null,
    ],
  );
  await client.query("SET LOCAL session_replication_role = 'origin'");
  if (from === 'gating') {
    await client.query(
      `INSERT INTO job_checks (store_id, job_id, id, checker, passed, result, created_at)
       VALUES ($1, $2, $2, 'data_check', true, '{"passed": true}', $3)`,
      [storeId, jobId, T1],
    );
  }
}

/** Tries the transition; returns 'ok' with the resulting state, or the error message. */
async function attempt(from: JobState, to: JobState, reason: TransitionReason, jobId: string): Promise<string> {
  await client.query('BEGIN');
  try {
    await plant(from, jobId);
    const recovery = from === to;
    const claim = from === 'queued' && to === 'running';
    const failureReason = to === 'failed' ? 'engine_error' : to === 'timed_out' && from === 'queued' ? 'busy' : null;
    await client.query('SAVEPOINT s');
    try {
      await client.query(
        `UPDATE build_jobs SET state = $3, last_reason = $4, state_since = $5, attempt = attempt + $6,
           repair_count = repair_count + $7, failure_reason = $8,
           lease_owner = COALESCE($9, lease_owner), heartbeat_at = COALESCE($10::timestamptz, heartbeat_at)
         WHERE store_id = $1 AND id = $2`,
        [
          storeId,
          jobId,
          to,
          reason,
          T2,
          recovery ? 1 : 0,
          to === 'repairing' && from !== 'repairing' ? 1 : 0,
          failureReason,
          claim ? 'w2' : null,
          claim ? T2 : null,
        ],
      );
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
    const after = await client.query<{ state: string; attempt: number }>(
      'SELECT state, attempt FROM build_jobs WHERE store_id = $1 AND id = $2',
      [storeId, jobId],
    );
    const row = after.rows[0];
    return row?.state === to && row.attempt === (recovery ? 1 : 0) ? 'ok' : `unexpected row ${JSON.stringify(row)}`;
  } finally {
    await client.query('ROLLBACK');
  }
}

function uuid(n: number): string {
  return `0192f0a0-0000-7000-8000-${n.toString().padStart(12, '0')}`;
}

describe('BLD-2: the transition table, in code and in the database', () => {
  it('knows every reason of the contract', () => {
    expect([...REASONS].toSorted()).toEqual(Object.keys(KNOWN).toSorted());
  });

  it('the table has the 25 edges of spec 12.2 and no edge leaves a final state', () => {
    let edges = 0;
    for (const from of JOB_STATES) {
      for (const to of JOB_STATES) for (const reason of REASONS) if (canTransition(from, to, reason)) edges += 1;
    }
    expect(edges).toBe(25);
    for (const from of TERMINAL_STATES) expect(TRANSITIONS[from]).toEqual({});
  });

  let n = 0;
  for (const from of JOB_STATES) {
    it(`from ${from}: the database accepts exactly what canTransition accepts`, async () => {
      const wrong: string[] = [];
      for (const to of JOB_STATES) {
        for (const reason of REASONS) {
          n += 1;
          const allowed = canTransition(from, to, reason);
          const result = await attempt(from, to, reason, uuid(n));
          const label = `${from} -> ${to} (${reason})`;
          if (allowed && result !== 'ok') wrong.push(`${label} should pass: ${result}`);
          if (!allowed && !result.includes('build_jobs.transition')) wrong.push(`${label} should be refused by the table: ${result}`);
        }
      }
      expect(wrong).toEqual([]);
    });
  }

  it('a recovery that skips the attempt counter, or adds two, is refused', async () => {
    for (const bump of [0, 2]) {
      await client.query('BEGIN');
      try {
        await plant('gating', uuid(9000 + bump));
        const r = await client
          .query(
            `UPDATE build_jobs SET last_reason = 'recovered', attempt = attempt + $3 WHERE store_id = $1 AND id = $2`,
            [storeId, uuid(9000 + bump), bump],
          )
          .then(
            () => 'ok',
            (error: unknown) => (error instanceof Error ? error.message : String(error)),
          );
        expect(r, `bump ${bump}`).toContain('build_jobs.');
      } finally {
        await client.query('ROLLBACK');
      }
    }
  });
});
