// The real stack for the two real-model tests (BLD-1, BLD-13): the relay on a real
// HTTP port reached from inside the workshop, OpenRouter behind it, the real DSH
// engine, the real jobs, the real gate (real browser unless told otherwise), and
// the runner that joins them. Nothing here prints the provider key: it is read
// from the environment into the gateway and nowhere else.
//
// These tests spend money and need Docker, a workshop image, a database and, for
// the real browser, Chromium. They skip, with a message, when the key is absent.
import pg from 'pg';
import Fastify, { type FastifyInstance } from 'fastify';
import { connectionConfig } from '../../src/kernel/db/config.ts';
import { createRelay, DEFAULT_DENIED_TOOLS, type RelayConfig } from '../../src/modules/studio/application/relay/index.ts';
import { MICRO_USD_PER_USD } from '../../src/modules/studio/domain/usage.ts';
import { createDshBuildEngine } from '../../src/modules/studio/infra/engine/engine.ts';
import { createOpenRouterGateway } from '../../src/modules/studio/infra/relay/openrouter-gateway.ts';
import { createPostgresReservationLock } from '../../src/modules/studio/infra/usage/postgres-reservation-lock.ts';
import { createPostgresUsage } from '../../src/modules/studio/infra/usage/postgres-usage-ledger.ts';
import { createPostgresUsageLimits } from '../../src/modules/studio/infra/usage/postgres-usage-limits.ts';
import { relayRoutes } from '../../src/modules/studio/http/relay-routes.ts';
import type { StudioRunner } from '../../src/modules/studio/infra/runner/create-runner.ts';
import { createPlaywrightChecks } from '../../src/modules/themes/infra/gate/index.ts';
import { THEME_CONTRACT_VIEW } from '../support/theme-contract.ts';
import { createRunnerKit, QUIET_BROWSER, type RunnerKit } from './runner-kit.ts';

/** Why these tests cannot run here, or undefined when they can. */
export function e2eSkipReason(): string | undefined {
  if ((process.env['OPENROUTER_API_KEY'] ?? '') === '') return 'OPENROUTER_API_KEY is not set: the real-model tests (BLD-1, BLD-13) need a key and spend money, so they are skipped';
  if ((process.env['ARABFY_E2E_MODEL'] ?? '') === '') return 'ARABFY_E2E_MODEL is not set: the real-model tests run a pinned model version id, never a generic name, so they are skipped';
  return undefined;
}

export interface E2eStack {
  readonly kit: RunnerKit;
  readonly runner: StudioRunner;
  readonly modelId: string;
  stop(): Promise<void>;
}

export async function startE2eStack(): Promise<E2eStack> {
  const apiKey = process.env['OPENROUTER_API_KEY'] ?? '';
  const modelId = process.env['ARABFY_E2E_MODEL'] ?? '';
  const baseUrl = process.env['OPENROUTER_BASE_URL'] ?? 'https://openrouter.ai/api/v1';
  const stubBrowser = process.env['ARABFY_E2E_BROWSER'] === 'stub';
  const kit = await createRunnerKit({ browser: stubBrowser ? QUIET_BROWSER : createPlaywrightChecks(), gateOptions: {} });
  const { h } = kit;

  const usage = createPostgresUsage(h.td.db);
  const lockPool = new pg.Pool({ ...connectionConfig('arabfy_app', { database: h.td.name }), max: 20 });
  lockPool.on('error', () => undefined);
  const config: RelayConfig = {
    model: modelId,
    maxOutputTokens: 16_000,
    maxContextTokens: 200_000,
    estimateMicroUsd: 50_000n,
    deniedTools: DEFAULT_DENIED_TOOLS,
    caps: { jobMicroUsd: 2n * MICRO_USD_PER_USD, accountMonthlyMicroUsd: 1000n * MICRO_USD_PER_USD, platformDailyMicroUsd: 10_000n * MICRO_USD_PER_USD },
  };
  const relay = createRelay({
    verifier: h.verifier,
    provider: createOpenRouterGateway({ baseUrl, apiKey, connectTimeoutMs: 30_000 }),
    ledger: usage,
    counter: usage,
    lock: createPostgresReservationLock(lockPool),
    spend: usage,
    limits: createPostgresUsageLimits(h.td.db),
    defaults: config.caps,
    config,
    clock: h.clock,
    log: (line) => kit.logs.push(line),
    aborts: kit.aborts,
  });
  const app: FastifyInstance = Fastify({ logger: false });
  // The engine calls `<relayUrl>/chat/completions`, and the runner's relayUrl ends in /v1.
  await app.register(relayRoutes({ relay }), { prefix: '/v1' });
  await app.listen({ host: '0.0.0.0', port: 0 });
  const address = app.server.address();
  if (address === null || typeof address === 'string') throw new Error('the relay is not listening on a port');

  const engine = createDshBuildEngine({ contract: THEME_CONTRACT_VIEW });
  const runner = kit.runner(engine, { modelId, ports: { relay: address.port, tools: address.port }, retryDelayMs: 5000, heartbeatMs: 15_000 });
  return {
    kit,
    runner,
    modelId,
    async stop() {
      await app.close();
      await lockPool.end();
      await kit.close();
    },
  };
}
