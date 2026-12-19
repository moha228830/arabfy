// Shared set-up for the build job tests: a database, a fixed clock, the job
// service and the token verifier wired to Postgres, plus small helpers to walk
// a job to a state and to look at the raw rows. Every time the code under test
// sees comes from the fixed clock, so a test moves time by calling advance().
import type pg from 'pg';
import { createFixedClock, type FixedClock } from '../../src/kernel/clock.ts';
import type { JobState } from '../../src/modules/studio/domain/job.ts';
import type { JobTokenVerifier } from '../../src/modules/studio/domain/usage.ts';
import type { JobRecord } from '../../src/modules/studio/application/jobs/ports.ts';
import { createJobs, type CreateJobInput, type Jobs } from '../../src/modules/studio/application/jobs/service.ts';
import { createJobTokenVerifier } from '../../src/modules/studio/application/jobs/token-verifier.ts';
import { createPostgresJobStore } from '../../src/modules/studio/infra/jobs/postgres-job-store.ts';
import { insertStore } from '../support/tenant-tables.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';
import { asStore } from '../themes/db-seed.ts';

export const START = new Date('2030-01-01T00:00:00.000Z');
export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const ACCOUNT_ID = '0192f0a0-0000-7000-8000-0000000000a1';

export interface Harness {
  readonly td: TestDatabase;
  readonly clock: FixedClock;
  readonly jobs: Jobs;
  readonly verifier: JobTokenVerifier;
}

export async function createHarness(): Promise<Harness> {
  const td = await createTestDatabase({ poolMax: 10 });
  const clock = createFixedClock(START);
  const store = createPostgresJobStore(td.db);
  return {
    td,
    clock,
    jobs: createJobs({ store, clock }),
    verifier: createJobTokenVerifier({ store, clock }),
  };
}

let counter = 0;

export async function addStore(h: Harness, prefix = 'shop'): Promise<string> {
  counter += 1;
  return insertStore(h.td, `${prefix}-${counter}-${Math.random().toString(36).slice(2, 8)}`);
}

export interface Started {
  readonly job: JobRecord;
  readonly token: string;
}

export async function startJob(
  h: Harness,
  storeId: string,
  overrides: Partial<Omit<CreateJobInput, 'storeId'>> = {},
): Promise<Started> {
  const created = await h.jobs.createJob({
    storeId,
    accountId: ACCOUNT_ID,
    kind: 'build',
    request: 'متجر لبيع القهوة',
    scopes: ['theme', 'catalog'],
    ...overrides,
  });
  if (!created.ok) throw new Error(`could not create a job: ${created.reason}`);
  return { job: created.job, token: created.token };
}

export type DrivenState = Extract<JobState, 'queued' | 'running' | 'waiting_answer' | 'gating' | 'repairing'>;

/** Walks a queued job along allowed transitions to `target`, held by `owner`. */
export async function toState(
  h: Harness,
  storeId: string,
  jobId: string,
  target: DrivenState,
  owner = 'worker-1',
): Promise<void> {
  if (target === 'queued') return;
  const claimed = await h.jobs.claimJob({ storeId, jobId, owner });
  if (claimed === undefined) throw new Error('claim failed');
  const step = async (from: JobState, to: JobState, reason: 'asked' | 'engine_done' | 'gate_failed_repairable'): Promise<void> => {
    const r = await h.jobs.transition({ storeId, jobId, from, to, reason, owner });
    if (!r.ok) throw new Error(`step ${from} -> ${to} failed: ${r.reason}`);
  };
  if (target === 'waiting_answer') await step('running', 'waiting_answer', 'asked');
  if (target === 'gating' || target === 'repairing') await step('running', 'gating', 'engine_done');
  if (target === 'repairing') await step('gating', 'repairing', 'gate_failed_repairable');
}

export interface RawJob {
  readonly state: string;
  readonly attempt: number;
  readonly repair_count: number;
  readonly model_requests: number;
  readonly failure_reason: string | null;
  readonly last_reason: string | null;
  readonly lease_owner: string | null;
  readonly heartbeat_at: Date | null;
  readonly result_theme_version_id: string | null;
  readonly theme_changed: boolean;
  readonly data_changed: boolean;
  readonly work_ms: string;
  readonly work_started_at: Date | null;
  readonly state_since: Date;
}

export async function rawJob(h: Harness, storeId: string, jobId: string): Promise<RawJob> {
  const r = await h.td.admin.query<RawJob>('SELECT * FROM build_jobs WHERE store_id = $1 AND id = $2', [storeId, jobId]);
  const row = r.rows[0];
  if (row === undefined) throw new Error('no such job');
  return row;
}

export async function revokedAt(h: Harness, storeId: string, jobId: string): Promise<(Date | null)[]> {
  const r = await h.td.admin.query<{ revoked_at: Date | null }>(
    'SELECT revoked_at FROM job_tokens WHERE store_id = $1 AND job_id = $2 ORDER BY created_at',
    [storeId, jobId],
  );
  return r.rows.map((row) => row.revoked_at);
}

const appPools = new WeakMap<Harness, pg.Pool>();

function appPool(h: Harness): pg.Pool {
  const existing = appPools.get(h);
  if (existing !== undefined) return existing;
  const created = h.td.rawPool('arabfy_app', 4);
  appPools.set(h, created);
  return created;
}

/** One statement as arabfy_app for `storeId`, in its own transaction; resolves to 'ok' or `<sqlstate>: <message>`. */
export async function outcome(h: Harness, storeId: string, text: string, params: unknown[] = []): Promise<string> {
  try {
    await asStore(appPool(h), storeId, (c: pg.PoolClient) => c.query(text, params));
    return 'ok';
  } catch (error) {
    if (error instanceof Error && 'code' in error && typeof error.code === 'string') return `${error.code}: ${error.message}`;
    throw error;
  }
}

export function after(ms: number): Date {
  return new Date(START.getTime() + ms);
}
