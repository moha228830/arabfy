// The studio in the running program (spec 12, 13.3), composed once from the settings and the
// platform's own services, only when the settings give the studio's keys: the build worker, the
// attached files, the ready themes' start, the compatibility routes' studio and start dependencies,
// and the relay and the tool door. Without the keys none of it exists; the merchant's page still
// works and the routes it calls answer in the shapes of «not yet».
import { randomUUID } from 'node:crypto';
import { buffer } from 'node:stream/consumers';
import type { FastifyInstance } from 'fastify';
import type { AppConfig, StudioConfig } from '../config.ts';
import { systemClock } from '../kernel/clock.ts';
import type { Principal } from '../kernel/actor.ts';
import type { Database } from '../kernel/db/index.ts';
import type { RequestTelemetry } from '../kernel/http/request-telemetry.ts';
import type { ProviderCalls } from '../kernel/providers/provider-calls.ts';
import { createPostgresAudit } from '../kernel/http/postgres-audit.ts';
import type { CatalogService } from '../modules/catalog/index.ts';
import type { StartDeps } from '../modules/compat/application/start-ports.ts';
import type { CompatStudio } from '../modules/compat/index.ts';
import { createPostgresOperations, createPostgresRequests } from '../modules/compat/infra/postgres-requests.ts';
import type { ContentService } from '../modules/content/index.ts';
import type { MediaService } from '../modules/media/index.ts';
import { createJobDataCheck } from '../modules/studio/application/data/job-data-check.ts';
import { createJobDraftCleaner } from '../modules/studio/application/data/job-draft-cleaner.ts';
import type { ExtractRunner } from '../modules/studio/application/extract/index.ts';
import type { FunnelRecorder } from '../modules/metrics/index.ts';
import { createToolAuditLog } from '../modules/studio/infra/tools/audit-log.ts';
import { STARTER_FONTS, createEditorDraft, createStarters, type LiveSnapshots, type PresetLibrary, type ThemeEditorDraftPort, type ThemeEditorHeads } from '../modules/themes/index.ts';
import { createFolderCatalog, THEMES_DIR } from '../modules/themes/infra/starters/folder-catalog.ts';
import type { RenderPool } from '../modules/themes/infra/render/index.ts';
import { createStudioRuntime, type StudioSeams } from '../studio-runtime.ts';
import { mediaOrigin } from '../kernel/http/urls.ts';
import { createStudioUploads } from '../studio-uploads.ts';
import { withRollbackRecorded } from './funnel-hooks.ts';
import { fairUseOf } from './fair-use.ts';
import { logLine } from './log.ts';
import { createMediaPictures } from '../modules/studio/infra/tools/media-pictures.ts';
import { studioServers } from './studio.ts';
import { composeWorkshops } from './workshops.ts';

/** Stand-ins a test may give instead of the real thing; the program refuses them in production. */
export interface StudioOptions {
  readonly seams?: StudioSeams;
  /** A stand-in for the PDF and Office extraction workshop. */
  readonly extractRunner?: ExtractRunner;
}

export interface StudioInput {
  readonly config: AppConfig;
  readonly studio: StudioConfig;
  readonly db: Database;
  readonly renderer: RenderPool;
  readonly catalog: CatalogService;
  readonly content: ContentService;
  readonly media: MediaService;
  readonly authenticator: { authenticate(token: string): Promise<Principal | undefined> };
  readonly options?: StudioOptions | undefined;
  /** Where a revert that took is written as a funnel step (spec 18). */
  readonly funnel: FunnelRecorder;
  /** What a running build shows on the preview address (spec 11.8): the same object the storefront reads. */
  readonly live?: LiveSnapshots;
  /** The presets of the base theme: the ready themes a new store is offered. */
  readonly presets: PresetLibrary;
  /** Told of every request the relay, the tool door and the gateway take. */
  readonly telemetry?: RequestTelemetry;
  /** Every call to a provider (the model, the pictures, the sandboxes) goes through it: deadline, breaker, metric. */
  readonly providers: ProviderCalls;
}

export interface ComposedStudio {
  /** What the compatibility routes are given as `studio`. */
  readonly studio: CompatStudio;
  /** The shape editor's head, save, publish and discard over the one working draft (spec 11.4.1). */
  readonly editorDraft: ThemeEditorHeads & ThemeEditorDraftPort;
  /** What the three other ways in, and the error reports, are given. */
  readonly start: StartDeps;
  readonly relay: FastifyInstance;
  readonly tools: FastifyInstance;
  /** With E2B workshops: the public door they reach the relay and the tool door at; absent with Docker. */
  readonly gateway: FastifyInstance | undefined;
  /** After the listeners are open: sweeps the extraction workshops a crash left, then takes jobs from the queue. */
  begin(): Promise<void>;
  /** Stops taking jobs and waits for the ones running (their doors are still open while they end). */
  halt(): Promise<void>;
  /** Closes what the doors hold, once the listeners are closed. */
  close(): Promise<void>;
}

export function composeStudio(input: StudioInput): ComposedStudio {
  const { config, studio, db } = input;
  const workshops = composeWorkshops(config.workshop, input.providers);
  const uploads = createStudioUploads({ db, clock: systemClock, extractFactory: workshops.extract, ...(input.options?.extractRunner === undefined ? {} : { runner: input.options.extractRunner }) });
  const runtime = createStudioRuntime({
    studio,
    db,
    renderer: input.renderer,
    urls: config.urls,
    ports: { relay: config.ports.relay, tools: config.ports.tools },
    clock: systemClock,
    ...(input.live === undefined ? {} : { live: input.live }),
    workshopProvider: workshops.provider,
    uploads,
    data: createJobDataCheck({ catalog: input.catalog, content: input.content }),
    cleanerFor: (jobs) => createJobDraftCleaner({ jobs, catalog: input.catalog, content: input.content }),
    ...(input.options?.seams === undefined ? {} : { seams: input.options.seams }),
    log: (line) => logLine('studio', { line }),
  });
  const starters = createStarters({
    catalog: createFolderCatalog({ dir: THEMES_DIR }),
    presets: input.presets,
    drafts: runtime.drafts,
    log: (event, details) => logLine(`starter.${event}`, details),
  });
  const toolAudit = createToolAuditLog(createPostgresAudit({ db, clock: systemClock }), { onError: (error) => logLine('tool.audit_failed', { name: error instanceof Error ? error.name : 'unknown' }) });
  const servers = studioServers(studio, db, input.renderer, {
    data: { catalog: input.catalog, content: input.content, uploads: uploads.reader, pictures: createMediaPictures(input.media) },
    audit: toolAudit.audit,
    ...(input.telemetry === undefined ? {} : { telemetry: input.telemetry }),
    providers: input.providers,
    // Pictures at 1080 wide at most: a look is small, and the media service answers a copy of that width (never larger than the original).
    media: {
      origin: mediaOrigin(config.urls),
      read: async (storeId, mediaId) => {
        const opened = await input.media.open(storeId, mediaId, { width: 1080 });
        return opened === undefined ? undefined : { bytes: new Uint8Array(await buffer(opened.stream)), contentType: opened.object.contentType };
      },
    },
    gatewayHost: config.workshop.provider === 'e2b' ? new URL(config.workshop.publicBaseUrl).hostname : undefined,
  });
  const start: StartDeps = {
    starters,
    fonts: STARTER_FONTS,
    media: input.media,
    operations: createPostgresOperations(db),
    requests: createPostgresRequests(db),
    hits: fairUseOf(db).counter,
    authenticator: input.authenticator,
    sourceSalt: config.sourceSalt,
    newId: randomUUID,
  };
  return {
    studio: withRollbackRecorded(runtime.studio, input.funnel, systemClock),
    editorDraft: createEditorDraft({ drafts: runtime.drafts, versions: runtime.themes }),
    start,
    relay: servers.relay,
    tools: servers.tools,
    gateway: servers.gateway,
    async begin() {
      await workshops.sweep().then((n) => { if (n > 0) logLine('workshops.swept', { count: n }); }, (error: unknown) => logLine('workshops.sweep_failed', { name: error instanceof Error ? error.name : 'unknown' }));
      await uploads.sweepWorkshops().catch((error: unknown) => logLine('extract.sweep_failed', { name: error instanceof Error ? error.name : 'unknown' }));
      runtime.start();
    },
    halt: () => runtime.stop(),
    async close() {
      await servers.close();
      await toolAudit.settled();
    },
  };
}
