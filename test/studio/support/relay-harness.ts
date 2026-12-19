// Builds the relay the way the server will, except the provider is the local mock
// and the job-token verifier is a fake (another part of m2 implements the real
// one). The ledger is the real Postgres one, so caps add up the way production does.
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import Fastify, { type FastifyInstance } from 'fastify';
import { createFixedClock, type FixedClock } from '../../../src/kernel/clock.ts';
import {
  createRelay,
  createAbortRegistry,
  DEFAULT_DENIED_TOOLS,
  type AbortRegistry,
  type Relay,
  type RelayConfig,
} from '../../../src/modules/studio/application/relay/index.ts';
import { JOB_SCOPES, MICRO_USD_PER_USD, type JobTokenClaims, type JobTokenVerifier } from '../../../src/modules/studio/domain/usage.ts';
import { connectionConfig } from '../../../src/kernel/db/config.ts';
import { abortableSleep } from '../../../src/modules/studio/application/relay/retry.ts';
import { createOpenRouterGateway } from '../../../src/modules/studio/infra/relay/openrouter-gateway.ts';
import { createPostgresUsage, type PostgresUsage } from '../../../src/modules/studio/infra/usage/postgres-usage-ledger.ts';
import { createPostgresReservationLock } from '../../../src/modules/studio/infra/usage/postgres-reservation-lock.ts';
import { createPostgresUsageLimits } from '../../../src/modules/studio/infra/usage/postgres-usage-limits.ts';
import { relayRoutes } from '../../../src/modules/studio/http/relay-routes.ts';
import type { ReservationLock, UsageLimits } from '../../../src/modules/studio/application/usage/index.ts';
import { insertStore } from '../../support/tenant-tables.ts';
import { createTestDatabase, type TestDatabase } from '../../support/test-database.ts';
import { MockProvider } from './mock-provider.ts';

export const PROVIDER_KEY = 'sk-or-v1-SECRET-KEY-must-never-leave-the-relay'; // gitleaks:allow (fake key for the secrecy test)

export class FakeVerifier implements JobTokenVerifier {
  private readonly claims = new Map<string, JobTokenClaims>();
  mint(claims: JobTokenClaims): string {
    const token = `jt_${randomUUID()}`;
    this.claims.set(token, claims);
    return token;
  }
  revoke(token: string): void {
    this.claims.delete(token);
  }
  verify(token: string): Promise<JobTokenClaims | undefined> {
    return Promise.resolve(this.claims.get(token));
  }
}

export interface Job {
  readonly token: string;
  readonly claims: JobTokenClaims;
}

export interface Harness {
  readonly td: TestDatabase;
  readonly provider: MockProvider;
  readonly verifier: FakeVerifier;
  readonly app: FastifyInstance;
  readonly relay: Relay;
  readonly usage: PostgresUsage;
  readonly limits: UsageLimits;
  readonly clock: FixedClock;
  readonly aborts: AbortRegistry;
  readonly lock: ReservationLock;
  readonly config: RelayConfig;
  readonly logs: string[];
  readonly waits: number[];
  newStore(): Promise<string>;
  newJob(options?: { storeId?: string; accountId?: string }): Promise<Job>;
  post(token: string | undefined, body: object): Promise<{ status: number; body: string; json: () => unknown; headers: Record<string, unknown> }>;
  get(token: string | undefined, url: string): Promise<{ status: number; body: string; json: () => unknown }>;
  ledger(storeId: string): Promise<{ id: string; job_id: string; kind: string; status: string; estimate: string; cost: string | null; error_kind: string | null }[]>;
  close(): Promise<void>;
}

export const MODEL = 'anthropic/claude-sonnet-pinned-2026-01';

export function usd(dollars: number): bigint {
  return BigInt(Math.round(dollars * 1_000_000));
}

export async function createHarness(overrides: Partial<RelayConfig> = {}, extra: { providerBaseUrl?: string; blockWaits?: boolean } = {}): Promise<Harness> {
  const td = await createTestDatabase();
  const provider = new MockProvider();
  await provider.start();
  const verifier = new FakeVerifier();
  const clock = createFixedClock('2026-06-15T12:00:00Z');
  const logs: string[] = [];
  const waits: number[] = [];
  const usage = createPostgresUsage(td.db);
  const lockPool = new pg.Pool({ ...connectionConfig('arabfy_app', { database: td.name }), max: 60 });
  lockPool.on('error', () => undefined);
  const lock = createPostgresReservationLock(lockPool);
  const limits = createPostgresUsageLimits(td.db);
  const aborts = createAbortRegistry();
  const config: RelayConfig = {
    model: MODEL,
    maxOutputTokens: 8192,
    maxContextTokens: 100_000,
    estimateMicroUsd: 10_000n,
    deniedTools: DEFAULT_DENIED_TOOLS,
    caps: { jobMicroUsd: 2n * MICRO_USD_PER_USD, accountMonthlyMicroUsd: 100n * MICRO_USD_PER_USD, platformDailyMicroUsd: 1000n * MICRO_USD_PER_USD },
    ...overrides,
  };
  const relay = createRelay({
    verifier,
    provider: createOpenRouterGateway({ baseUrl: extra.providerBaseUrl ?? provider.baseUrl, apiKey: PROVIDER_KEY, connectTimeoutMs: 5000 }),
    ledger: usage,
    counter: usage,
    lock,
    spend: usage,
    limits,
    defaults: config.caps,
    config,
    clock,
    log: (line) => logs.push(line),
    aborts,
    tuning: {
      sleep: (ms, signal) => {
        waits.push(ms);
        return extra.blockWaits === true ? abortableSleep(60_000, signal) : Promise.resolve();
      },
      random: () => 0,
    },
  });
  const app = Fastify({ logger: false });
  await app.register(relayRoutes({ relay }));
  await app.ready();

  const send = async (method: 'GET' | 'POST', url: string, token: string | undefined, body?: object) => {
    const response = await app.inject({
      method,
      url,
      headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
      ...(body === undefined ? {} : { payload: body }),
    });
    return { status: response.statusCode, body: response.body, json: (): unknown => JSON.parse(response.body), headers: response.headers };
  };

  return {
    td,
    provider,
    verifier,
    app,
    relay,
    usage,
    limits,
    clock,
    aborts,
    lock,
    config,
    logs,
    waits,
    newStore: () => insertStore(td, `s${randomUUID().slice(0, 8)}`),
    async newJob(options = {}) {
      const storeId = options.storeId ?? (await insertStore(td, `s${randomUUID().slice(0, 8)}`));
      const claims: JobTokenClaims = {
        jobId: randomUUID(),
        storeId,
        accountId: options.accountId ?? randomUUID(),
        scopes: [JOB_SCOPES[0]],
      };
      return { token: verifier.mint(claims), claims };
    },
    post: (token, body) => send('POST', '/chat/completions', token, body),
    get: (token, url) => send('GET', url, token),
    async ledger(storeId) {
      const r = await td.admin.query<{ id: string; job_id: string; kind: string; status: string; estimate: string; cost: string | null; error_kind: string | null }>(
        `SELECT id, job_id, kind, status, estimate_micro_usd::text AS estimate, cost_micro_usd::text AS cost, error_kind
         FROM usage_entries WHERE store_id = $1 ORDER BY created_at, id`,
        [storeId],
      );
      return r.rows;
    },
    async close() {
      await app.close();
      await provider.stop();
      await lockPool.end();
      await td.drop();
    },
  };
}

export const ASK = { messages: [{ role: 'user', content: 'ابنِ لي متجرًا' }] };

export interface SeedEntry {
  readonly storeId: string;
  readonly jobId: string;
  readonly accountId: string;
  readonly kind?: 'model' | 'image';
  readonly status?: 'pending' | 'settled' | 'estimated';
  readonly costMicroUsd?: bigint;
  readonly estimateMicroUsd?: bigint;
  readonly createdAt?: string;
}

/** Writes a ledger row as a superuser, the way an earlier request would have left it. */
export async function seedUsage(td: TestDatabase, entry: SeedEntry): Promise<string> {
  const id = randomUUID();
  const status = entry.status ?? 'settled';
  const settled = status !== 'pending';
  await td.admin.query(
    `INSERT INTO usage_entries (store_id, id, job_id, account_id, kind, status, estimate_micro_usd, cost_micro_usd, created_at, settled_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7::bigint, $8::bigint, $9::timestamptz, $10::timestamptz)`,
    [
      entry.storeId,
      id,
      entry.jobId,
      entry.accountId,
      entry.kind ?? 'model',
      status,
      (entry.estimateMicroUsd ?? 0n).toString(),
      settled ? (entry.costMicroUsd ?? 0n).toString() : null,
      entry.createdAt ?? '2026-06-15T11:00:00Z',
      settled ? (entry.createdAt ?? '2026-06-15T11:00:00Z') : null,
    ],
  );
  return id;
}

export async function setLimit(td: TestDatabase, kind: 'account_monthly' | 'platform_daily', micro: bigint, accountId?: string): Promise<void> {
  await td.admin.query('DELETE FROM usage_limits WHERE kind = $1 AND ($2::uuid IS NULL OR account_id = $2::uuid)', [kind, accountId ?? null]);
  await td.admin.query('INSERT INTO usage_limits (id, kind, account_id, limit_micro_usd) VALUES ($1, $2, $3, $4::bigint)', [
    randomUUID(),
    kind,
    accountId ?? null,
    micro.toString(),
  ]);
}

export async function clearLimits(td: TestDatabase): Promise<void> {
  await td.admin.query('DELETE FROM usage_limits');
}

export interface ErrorShape {
  readonly type: string;
  readonly code: string;
  readonly message: string;
  readonly retryable: boolean;
  readonly cap?: string;
  readonly field?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Reads the typed error body every relay failure has; throws, naming the body, when it is not one. */
export function errorOf(json: unknown): ErrorShape {
  const error = isRecord(json) ? json['error'] : undefined;
  if (
    isRecord(error) &&
    typeof error['type'] === 'string' &&
    typeof error['code'] === 'string' &&
    typeof error['message'] === 'string' &&
    typeof error['retryable'] === 'boolean'
  ) {
    return {
      type: error['type'],
      code: error['code'],
      message: error['message'],
      retryable: error['retryable'],
      ...(typeof error['cap'] === 'string' ? { cap: error['cap'] } : {}),
      ...(typeof error['field'] === 'string' ? { field: error['field'] } : {}),
    };
  }
  throw new Error(`not a relay error body: ${JSON.stringify(json)}`);
}

/** The text deltas of an SSE body, joined. */
export function sseText(body: string): string {
  let text = '';
  for (const line of body.split('\n')) {
    if (!line.startsWith('data: {')) continue;
    const chunk: unknown = JSON.parse(line.slice(6));
    const choices = isRecord(chunk) ? chunk['choices'] : undefined;
    const first: unknown = Array.isArray(choices) ? choices[0] : undefined;
    const delta = isRecord(first) ? first['delta'] : undefined;
    const content = isRecord(delta) ? delta['content'] : undefined;
    if (typeof content === 'string') text += content;
  }
  return text;
}

/** Runs statements as arabfy_app inside one transaction for the store, rolled back after: a careless caller. */
export async function asApp<T>(
  td: TestDatabase,
  storeId: string,
  fn: (run: (sql: string, params?: unknown[]) => Promise<void>) => Promise<T>,
): Promise<T> {
  const client = await td.rawPool('arabfy_app').connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.store_id', $1, true)", [storeId]);
    return await fn(async (sql, params) => {
      await client.query(sql, params);
    });
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release();
  }
}
