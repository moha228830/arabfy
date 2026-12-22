// The tool door built the way the server will build it: the real job-token
// verifier on Postgres, the real usage ledger, the real door routes, over an
// HTTP server a client can reach. Only the image provider is fake (no real key
// exists in tests) and, unless a test asks for the real gate, the gate is a
// counting stand-in so "nothing ran" can be proved.
import pg from 'pg';
import Fastify, { type FastifyInstance } from 'fastify';
import { connectionConfig } from '../../../src/kernel/db/config.ts';
import { createFixedClock, type FixedClock } from '../../../src/kernel/clock.ts';
import { createImageUsage } from '../../../src/modules/studio/application/usage/index.ts';
import { createJobs, type Jobs } from '../../../src/modules/studio/application/jobs/service.ts';
import { createJobTokenVerifier } from '../../../src/modules/studio/application/jobs/token-verifier.ts';
import { createToolDoor, type GateRunner, type PageLooker, type StoreReader, type ToolAuditEntry, type ToolData, type ToolsConfig } from '../../../src/modules/studio/application/tools/index.ts';
import { createFakeImageProvider, type FakeImageProvider } from '../../../src/modules/studio/infra/tools/fake-image-provider.ts';
import { createPostgresImageCounter } from '../../../src/modules/studio/infra/tools/postgres-image-counter.ts';
import { createPostgresLookLedger } from '../../../src/modules/studio/infra/tools/postgres-look-ledger.ts';
import { toolsRoutes } from '../../../src/modules/studio/http/tools-routes.ts';
import { createPostgresJobStore } from '../../../src/modules/studio/infra/jobs/postgres-job-store.ts';
import { createPostgresReservationLock } from '../../../src/modules/studio/infra/usage/postgres-reservation-lock.ts';
import { createPostgresUsage } from '../../../src/modules/studio/infra/usage/postgres-usage-ledger.ts';
import { createPostgresUsageLimits } from '../../../src/modules/studio/infra/usage/postgres-usage-limits.ts';
import { MICRO_USD_PER_USD, type JobScope } from '../../../src/modules/studio/domain/usage.ts';
import { GATE_CHECKS, type GateResult } from '../../../src/modules/themes/domain/gate-types.ts';
import { portOf } from '../../support/net.ts';
import { insertStore } from '../../support/tenant-tables.ts';
import { createTestDatabase, type TestDatabase } from '../../support/test-database.ts';
import { ACCOUNT_ID, START } from '../jobs-kit.ts';

export const FAL_KEY = 'fal-SECRET-KEY-must-never-leave-the-provider-adapter';

export const PASSING_GATE: GateResult = {
  passed: true,
  contractVersion: 1,
  checks: GATE_CHECKS.map((id) => ({ id, outcome: 'pass', problems: [], ms: 1 })),
  ms: 1,
};

export const DEFAULT_CONFIG: ToolsConfig = {
  maxImagesPerJob: 6,
  imageEstimateMicroUsd: 3000n,
  maxImageBytes: 2 * 1024 * 1024,
  imageTimeoutMs: 5000,
};

export interface ToolsHarness {
  readonly td: TestDatabase;
  readonly clock: FixedClock;
  readonly jobs: Jobs;
  readonly app: FastifyInstance;
  readonly provider: FakeImageProvider;
  readonly audit: ToolAuditEntry[];
  readonly gateCalls: { count: number };
  readonly lines: string[];
  /** `http://127.0.0.1:<port>/tools`, what the workshop client is given. */
  readonly toolsUrl: string;
  newJob(options?: { scopes?: readonly JobScope[] }): Promise<{ token: string; storeId: string; jobId: string }>;
  call(tool: string, token: string | undefined, body: unknown): Promise<{ status: number; json: unknown; headers: Record<string, unknown> }>;
  ledger(storeId: string): Promise<{ kind: string; status: string; estimate: string; cost: string | null; job_id: string }[]>;
  close(): Promise<void>;
}

export interface ToolsHarnessOptions {
  readonly config?: Partial<ToolsConfig>;
  readonly gate?: GateRunner;
  readonly store?: StoreReader;
  /** The eyes of look_at_pages; absent, the tool answers `unavailable`. */
  readonly looker?: PageLooker;
  /** The data tools' use cases, made over the test's database; absent, they answer `unavailable`. */
  readonly data?: (database: { readonly td: TestDatabase; readonly clock: FixedClock }) => ToolData;
  readonly bodyLimits?: { readonly checkTheme?: number; readonly generateImages?: number; readonly readStore?: number };
}

const EMPTY_STORE: StoreReader = {
  read: () => Promise.reject(new Error('this test reads no store')),
  sample: () => Promise.reject(new Error('this test reads no store')),
};

export async function createToolsHarness(options: ToolsHarnessOptions = {}): Promise<ToolsHarness> {
  const td = await createTestDatabase({ poolMax: 10 });
  const clock = createFixedClock(START);
  const jobStore = createPostgresJobStore(td.db);
  const jobs = createJobs({ store: jobStore, clock });
  const verifier = createJobTokenVerifier({ store: jobStore, clock });
  const usage = createPostgresUsage(td.db);
  const lockPool = new pg.Pool({ ...connectionConfig('arabfy_app', { database: td.name }), max: 20 });
  lockPool.on('error', () => undefined);
  const caps = { jobMicroUsd: 2n * MICRO_USD_PER_USD, accountMonthlyMicroUsd: 100n * MICRO_USD_PER_USD, platformDailyMicroUsd: 1000n * MICRO_USD_PER_USD };
  const images = createImageUsage({
    lock: createPostgresReservationLock(lockPool),
    ledger: usage,
    spend: usage,
    limits: createPostgresUsageLimits(td.db),
    defaults: caps,
    clock,
  });
  const provider = createFakeImageProvider();
  const gateCalls = { count: 0 };
  const gate: GateRunner =
    options.gate ??
    (() => {
      gateCalls.count += 1;
      return Promise.resolve(PASSING_GATE);
    });
  const door = createToolDoor({
    gate,
    store: options.store ?? EMPTY_STORE,
    images,
    provider,
    counter: createPostgresImageCounter(td.db),
    config: { ...DEFAULT_CONFIG, ...options.config },
    ...(options.data === undefined ? {} : { data: options.data({ td, clock }) }),
    ...(options.looker === undefined ? {} : { looker: options.looker, looks: createPostgresLookLedger(td.db) }),
  });
  const audit: ToolAuditEntry[] = [];
  const lines: string[] = [];
  const app = Fastify({ logger: false });
  await app.register(
    toolsRoutes({
      verifier,
      door,
      audit: (entry) => {
        audit.push(entry);
        lines.push(JSON.stringify(entry));
      },
      ...(options.bodyLimits === undefined ? {} : { bodyLimits: options.bodyLimits }),
    }),
    { prefix: '/tools' },
  );
  await app.listen({ port: 0, host: '127.0.0.1' });
  const toolsUrl = `http://127.0.0.1:${String(portOf(app.server))}/tools`;

  let counter = 0;
  return {
    td,
    clock,
    jobs,
    app,
    provider,
    audit,
    gateCalls,
    lines,
    toolsUrl,
    async newJob(opts = {}) {
      counter += 1;
      const storeId = await insertStore(td, `tools-${String(counter)}-${Math.random().toString(36).slice(2, 8)}`);
      const created = await jobs.createJob({
        storeId,
        accountId: ACCOUNT_ID,
        kind: 'build',
        request: 'متجر لبيع القهوة',
        scopes: opts.scopes ?? ['theme'],
      });
      if (!created.ok) throw new Error(`could not create a job: ${created.reason}`);
      return { token: created.token, storeId, jobId: created.job.id };
    },
    async call(tool, token, body) {
      const response = await app.inject({
        method: 'POST',
        url: `/tools/${tool}`,
        headers: { 'content-type': 'application/json', ...(token === undefined ? {} : { authorization: `Bearer ${token}` }) },
        payload: typeof body === 'string' ? body : JSON.stringify(body),
      });
      return { status: response.statusCode, json: response.body === '' ? undefined : (JSON.parse(response.body) as unknown), headers: response.headers };
    },
    async ledger(storeId) {
      const r = await td.admin.query<{ kind: string; status: string; estimate: string; cost: string | null; job_id: string }>(
        `SELECT kind, status, estimate_micro_usd::text AS estimate, cost_micro_usd::text AS cost, job_id
         FROM usage_entries WHERE store_id = $1 ORDER BY created_at, id`,
        [storeId],
      );
      return r.rows;
    },
    async close() {
      await app.close();
      await lockPool.end();
      await td.drop();
    },
  };
}

