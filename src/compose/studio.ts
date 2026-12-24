// The relay and the tool door (spec 12.5, 12.6), built the way the studio tests build them, on the real stores.
// They are the workshop's two listeners: each is reached only with a job token.
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import type { StudioConfig } from '../config.ts';
import { systemClock } from '../kernel/clock.ts';
import { connectionConfig } from '../kernel/db/config.ts';
import type { Database } from '../kernel/db/index.ts';
import { buildServer } from '../kernel/http/build-server.ts';
import type { RequestTelemetry } from '../kernel/http/request-telemetry.ts';
import type { ProviderCalls } from '../kernel/providers/provider-calls.ts';
import { openStorefrontData } from '../modules/themes/infra/data/open.ts';
import { openPostgresStorefrontWith } from '../modules/themes/infra/data/postgres-storefront.ts';
import { CONTENT_SEEDS } from '../modules/themes/infra/data/sample-data.ts';
import { createGateDeps } from '../modules/themes/infra/gate/index.ts';
import { createPageLooker } from '../modules/themes/infra/gate/page-looker.ts';
import type { RenderPool } from '../modules/themes/infra/render/index.ts';
import { runGate } from '../modules/themes/index.ts';
import { createJobTokenVerifier } from '../modules/studio/application/jobs/token-verifier.ts';
import { DEFAULT_DENIED_TOOLS, createRelay, sharedAbortRegistry, type RelayConfig } from '../modules/studio/application/relay/index.ts';
import { advisoryBrowser, createToolDoor, type GateRunner, type ToolAudit, type ToolAuditEntry, type ToolData } from '../modules/studio/application/tools/index.ts';
import { createImageUsage } from '../modules/studio/application/usage/index.ts';
import { workshopGateway } from '../modules/studio/http/workshop-gateway.ts';
import { createPostgresJobStore } from '../modules/studio/infra/jobs/postgres-job-store.ts';
import { createOpenRouterGateway } from '../modules/studio/infra/relay/openrouter-gateway.ts';
import { createFalImageProvider } from '../modules/studio/infra/tools/fal-image-provider.ts';
import { createPostgresLookLedger } from '../modules/studio/infra/tools/postgres-look-ledger.ts';
import { createPostgresImageCounter } from '../modules/studio/infra/tools/postgres-image-counter.ts';
import { createPostgresStoreFacts } from '../modules/studio/infra/tools/postgres-store-facts.ts';
import { createStorefrontStoreReader } from '../modules/studio/infra/tools/storefront-store-reader.ts';
import { createPostgresReservationLock } from '../modules/studio/infra/usage/postgres-reservation-lock.ts';
import { createPostgresUsage } from '../modules/studio/infra/usage/postgres-usage-ledger.ts';
import { createPostgresUsageLimits } from '../modules/studio/infra/usage/postgres-usage-limits.ts';
import { RELAY_LIMITS, TOOLS_LIMITS, capsOf } from './limits.ts';
import { logLine } from './log.ts';
import { doorApps } from './studio-doors.ts';

export interface StudioListeners {
  readonly relay: FastifyInstance;
  readonly tools: FastifyInstance;
  /** The public door of E2B workshops (http/workshop-gateway.ts): the same relay and tool door behind /_workshop/. Built only when a host is given. */
  readonly gateway: FastifyInstance | undefined;
  close(): Promise<void>;
}

/** What the tool door is given beyond the gate and the images: the data tools' use cases and the audit trail. */
export interface DoorExtras {
  readonly data: ToolData;
  /** The store's media library as the looker reads it: the media host's origin, and a picture of a store by its id. */
  readonly media: { readonly origin: string; readonly read: (storeId: string, mediaId: string) => Promise<{ readonly bytes: Uint8Array; readonly contentType: string } | undefined> };
  readonly audit: ToolAudit;
  /** Told of every request the doors take (the request line, the metrics). */
  readonly telemetry?: RequestTelemetry;
  /** Every call to the model and to the picture provider goes through it. */
  readonly providers: ProviderCalls;
  /** The platform's host the gateway answers (WORKSHOP_PUBLIC_BASE_URL); absent with Docker workshops: no gateway exists. */
  readonly gatewayHost?: string | undefined;
}

export function studioServers(studio: StudioConfig, db: Database, renderer: RenderPool, extras: DoorExtras): StudioListeners {
  const jobs = createPostgresJobStore(db);
  const verifier = createJobTokenVerifier({ store: jobs, clock: systemClock });
  const usage = createPostgresUsage(db);
  const lockPool = new pg.Pool({ ...connectionConfig('arabfy_app'), max: 20 });
  lockPool.on('error', (error) => logLine('pool.error', { name: error.name }));
  const lock = createPostgresReservationLock(lockPool);
  // The account's own limit, else the credit of its plan, else the configured default (spec 13.2): the cap the page shows is the cap that stops.
  const limits = createPostgresUsageLimits(db, { planCredit: true });
  const caps = capsOf(studio);

  const relayConfig: RelayConfig = { model: studio.openrouterModel, ...RELAY_LIMITS, deniedTools: DEFAULT_DENIED_TOOLS, caps };
  const relay = createRelay({
    verifier,
    provider: createOpenRouterGateway({ baseUrl: studio.openrouterBaseUrl, apiKey: studio.openrouterApiKey, connectTimeoutMs: 30_000, providers: extras.providers }),
    ledger: usage,
    counter: usage,
    lock,
    spend: usage,
    limits,
    defaults: caps,
    config: relayConfig,
    clock: systemClock,
    log: (line) => logLine('relay', { line }),
    aborts: sharedAbortRegistry,
  });

  // The tool door runs the gate's static and render checks only: the browser checks are the runner's (spec 12.5).
  const gate: GateRunner = (input) => runGate(input, createGateDeps({ renderer, browser: advisoryBrowser }));
  const facts = createPostgresStoreFacts(db);
  const store = createStorefrontStoreReader({
    openStore: (storeId) => openPostgresStorefrontWith({}, storeId, 'ar'),
    openSample: () => openStorefrontData({ kind: 'sample' }, 'ar'),
    hasProfile: (storeId) => facts.hasProfile(storeId),
    contentTypes: (storeId) => facts.contentTypes(storeId),
    sampleContentTypes: Object.keys(CONTENT_SEEDS),
  });
  const door = createToolDoor({
    gate,
    store,
    images: createImageUsage({ lock, ledger: usage, spend: usage, limits, defaults: caps, clock: systemClock }),
    provider: createFalImageProvider({ apiKey: studio.falApiKey, providers: extras.providers }),
    counter: createPostgresImageCounter(db),
    config: TOOLS_LIMITS,
    data: extras.data,
    // The model's eyes: the gate's renderer and browser path, on the store's data with the job's drafts (spec 11.8).
    looker: createPageLooker({ renderer, media: extras.media }),
    looks: createPostgresLookLedger(db),
  });
  const audit = (entry: ToolAuditEntry): void => {
    logLine('tool', { ...entry });
    extras.audit(entry);
  };
  const { relay: relayApp, tools: toolsApp } = doorApps({ relay, verifier, door, audit, ...(extras.telemetry === undefined ? {} : { telemetry: extras.telemetry }) });
  // The same relay and door, for workshops that are not on the private network (E2B).
  let gateway: FastifyInstance | undefined;
  if (extras.gatewayHost !== undefined) {
    gateway = buildServer({ listener: 'workshop-gateway', ...(extras.telemetry === undefined ? {} : { telemetry: extras.telemetry }) });
    void gateway.register(workshopGateway({ host: extras.gatewayHost, relay, verifier, door, audit }));
  }

  return { relay: relayApp, tools: toolsApp, gateway, close: () => lockPool.end() };
}
