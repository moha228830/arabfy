// The studio in the running server (spec 12, 13.3): the build worker and what the editor's routes
// need from the studio and the theme publisher, composed once from the settings and the stores.
// It exists only when the studio's settings are given (the relay's key and model and the image
// key, config.ts); without them there is no worker, and the editor says so in its own words.
//
// The engine is the real one (dsh in a workshop, over the model relay). A scripted engine, a
// scripted workshop or a quiet browser can be passed in for a test; the program refuses them in
// production, so a build can never be answered by a stand-in for a merchant.
import { fileURLToPath } from 'node:url';
import type { StudioConfig } from './config.ts';
import { systemClock, type Clock } from './kernel/clock.ts';
import type { Database } from './kernel/db/index.ts';
import type { UrlConfig } from './kernel/http/urls.ts';
import type { CompatPreviewLinks, CompatStudio, CompatVersions, ModelTier, TierChoices } from './modules/compat/index.ts';
import { Refusal } from './modules/compat/application/refusal.ts';
import { createGateRecheck, createThemeEditorSave, createThemePublisher, createThemeVersions, LIMITS, runGate, type ThemeEditorSave, type ThemePublisher, type ThemeVersions } from './modules/themes/index.ts';
import { createPostgresBuildJobActivity } from './modules/themes/infra/postgres-build-job-activity.ts';
import { createPreviewTokens } from './modules/themes/application/preview-token.ts';
import { createPostgresThemeVersions } from './modules/themes/infra/data/postgres-theme-versions.ts';
import { createGateDeps, createPlaywrightChecks } from './modules/themes/infra/gate/index.ts';
import { createPostgresPreviewTokenStore } from './modules/themes/infra/postgres-preview-tokens.ts';
import { createPostgresPublishStore } from './modules/themes/infra/postgres-publish-store.ts';
import type { RenderPool } from './modules/themes/infra/render/index.ts';
import type { BrowserChecks } from './modules/themes/application/gate/types.ts';
import { createAttachmentShelf } from './modules/studio/index.ts';
import { createJobs, type Jobs } from './modules/studio/application/jobs/service.ts';
import { usdToMicroUsd } from './modules/studio/application/usage/index.ts';
import type { CostCaps } from './modules/studio/domain/usage.ts';
import type { BuildEngine } from './modules/studio/domain/engine.ts';
import type { WorkshopProvider } from './modules/studio/domain/workshop.ts';
import { createDshBuildEngine } from './modules/studio/infra/engine/engine.ts';
import { createPostgresJobStore } from './modules/studio/infra/jobs/postgres-job-store.ts';
import { createStudioRunner, type StudioRunner } from './modules/studio/infra/runner/create-runner.ts';
import { createPostgresUsage } from './modules/studio/infra/usage/postgres-usage-ledger.ts';
import { createPostgresBalance } from './modules/studio/infra/usage/postgres-balance.ts';
import { createPostgresUsageStatement } from './modules/studio/infra/usage/postgres-usage-statement.ts';
import { createDockerApi } from './modules/studio/infra/workshop/docker-api.ts';
import { createDockerWorkshopProvider } from './modules/studio/infra/workshop/provider.ts';
import type { JobDataCheck } from './modules/studio/application/runner/index.ts';
import type { StudioUploads } from './studio-uploads.ts';
import { listVersions, renewPreviewToken } from './studio-sql.ts';
import { theme as contract } from './studio-contract.ts';

const BASE_THEME_DIR = fileURLToPath(new URL('../themes/base/', import.meta.url));
/** What the page is told a build is expected to cost, in its units (1000 to the dollar): half a dollar. */
const BUILD_FLOOR_UNITS = 500;
const TIER_ID = 'standard';

/** Stand-ins a test may give instead of the real thing. Refused when NODE_ENV is production. */
export interface StudioSeams {
  readonly engine?: BuildEngine;
  readonly workshops?: WorkshopProvider;
  readonly browser?: BrowserChecks;
  /** The runner's own timings, shortened for a test. */
  readonly runner?: { readonly pollMs?: number; readonly heartbeatMs?: number; readonly retryDelayMs?: number };
  readonly previewIdleMs?: number;
}

export interface StudioRuntimeInput {
  readonly studio: StudioConfig;
  readonly db: Database;
  readonly renderer: RenderPool;
  readonly urls: UrlConfig;
  /** The ports the relay and the tool door listen on, on the workshop address. */
  readonly ports: { readonly relay: number; readonly tools: number };
  readonly clock?: Clock;
  readonly workshopImage?: string;
  /** The deployed workshop provider (E2B). Absent: the local Docker one. Unlike a seam, this is allowed in production. */
  readonly workshopProvider?: WorkshopProvider | undefined;
  readonly seams?: StudioSeams;
  /** The durable attachments and tier choices (createStudioUploads). Without them both live in memory, lost at a restart. */
  readonly uploads?: Pick<StudioUploads, 'attachments' | 'tierChoices'>;
  /** What judges the drafts a job made (createJobDataCheck); without it a job's product is its theme alone. */
  readonly data?: JobDataCheck;
  readonly log?: (line: string) => void;
}

export interface StudioRuntime {
  /** What the compatibility routes are given as `studio`. */
  readonly studio: CompatStudio;
  readonly jobs: Jobs;
  readonly runner: StudioRunner;
  /** The themes' versions and publisher the runtime built: the ready themes' start uses the same ones. */
  readonly themes: ThemeVersions;
  readonly publisher: ThemePublisher;
  /** Starts taking jobs from the queue. */
  start(): void;
  /** Stops taking jobs and waits for the ones running. */
  stop(): Promise<void>;
}

function micro(usd: number): bigint {
  const value = usdToMicroUsd(usd);
  if (value === undefined) throw new Error('a cost cap is not a valid dollar amount');
  return value;
}

function capsOf(studio: StudioConfig): CostCaps {
  return { jobMicroUsd: micro(studio.capsUsd.job), accountMonthlyMicroUsd: micro(studio.capsUsd.accountMonthly), platformDailyMicroUsd: micro(studio.capsUsd.platformDaily) };
}

const TIER: ModelTier = {
  id: TIER_ID,
  alias: { ar: 'الأساسي', en: 'Standard' },
  description: { ar: 'النموذج الذي تعتمده المنصة لبناء متجرك.', en: 'The model the platform builds your store with.' },
  costBand: 2,
  vision: false,
};

function memoryTierChoices(): TierChoices {
  const chosen = new Map<string, string>();
  return {
    get: (storeId) => Promise.resolve(chosen.get(storeId)),
    set: (storeId, tierId) => Promise.resolve(void chosen.set(storeId, tierId)),
    many: (storeIds) => Promise.resolve(new Map(storeIds.flatMap((id) => (chosen.has(id) ? [[id, chosen.get(id) ?? ''] as const] : [])))),
  };
}

/** What the merchant is told when he saves while a build runs on his store (THM-19). */
const BUILD_RUNNING = 'يعمل الذكاء على متجرك الآن. انتظر حتى ينتهي ثم أعد المحاولة.';

function versionsOf(themes: ThemeVersions, editor: ThemeEditorSave, list: CompatVersions['list'], publisher: ThemePublisher): CompatVersions {
  return {
    list,
    async publish(storeId, versionId) {
      const result = await publisher.publish(storeId, versionId);
      return result.ok ? { ok: true } : { ok: false, reason: result.reason };
    },
    async revertTo(storeId, versionId) {
      const files = await themes.files(storeId, versionId);
      if (files === undefined) return { ok: false, reason: 'not_found' };
      // The earlier files become a new version, judged by the same gate: nothing is erased, and the draft moves back.
      // The merchant's own save: refused with a 409 while a build job runs on the store, because the job builds on the version it started from.
      const result = await editor.save({ storeId, parentId: versionId, theme: { files, binaries: {}, symlinks: [], extraTemplates: [] } });
      if (!result.ok) throw new Refusal(409, BUILD_RUNNING);
      const saved = result.saved;
      return saved.status === 'passed' ? { ok: true, versionId: saved.versionId } : { ok: false, reason: 'gate_failed' };
    },
  };
}

export function createStudioRuntime(input: StudioRuntimeInput): StudioRuntime {
  const { db, studio: config } = input;
  const seams = input.seams ?? {};
  if (process.env['NODE_ENV'] === 'production' && (seams.engine !== undefined || seams.workshops !== undefined || seams.browser !== undefined)) {
    throw new Error('a stand-in engine, workshop or browser is not allowed in production');
  }
  const clock = input.clock ?? systemClock;
  const jobs = createJobs({ store: createPostgresJobStore(db), clock });
  const usage = createPostgresUsage(db);
  const caps = capsOf(config);

  const themeStore = createPostgresThemeVersions(db);
  const gateDeps = createGateDeps({ renderer: input.renderer, browser: seams.browser ?? createPlaywrightChecks() });
  const themes = createThemeVersions({ store: themeStore, gate: (gateInput) => runGate(gateInput, gateDeps) });
  const publisher = createThemePublisher({
    store: createPostgresPublishStore(db),
    recheck: createGateRecheck({
      gate: gateDeps,
      loadTheme: async (storeId, versionId) => {
        const files = await themeStore.files(storeId, versionId);
        return files === undefined ? undefined : { files, binaries: {}, symlinks: [], extraTemplates: [] };
      },
    }),
  });

  const workshops =
    seams.workshops ?? input.workshopProvider ?? createDockerWorkshopProvider({ image: input.workshopImage ?? process.env['ARABFY_WORKSHOP_IMAGE'] ?? 'arabfy-workshop:dev' }, createDockerApi({ socketPath: '/var/run/docker.sock' }));
  const engine = seams.engine ?? createDshBuildEngine({ contract, log: input.log ?? ((): void => undefined) });
  const runner = createStudioRunner({
    db,
    jobs,
    clock,
    workshops,
    engine,
    versions: themes,
    publisher,
    baseThemeDir: BASE_THEME_DIR,
    modelId: config.openrouterModel,
    ports: input.ports,
    ...(input.data === undefined ? {} : { data: input.data }),
    ...seams.runner,
    ...(input.log === undefined ? {} : { log: input.log }),
  });

  const tokens = createPreviewTokens({ store: createPostgresPreviewTokenStore(db), clock });
  const renew = renewPreviewToken(db, clock);
  const previews: CompatPreviewLinks = {
    issue: async (storeId, versionId) => ({ token: (await tokens.create({ storeId, versionId })).token }),
    renew,
  };

  const compat: CompatStudio = {
    jobs,
    stop: (address) => runner.cancel(address),
    attachments: input.uploads?.attachments ?? createAttachmentShelf(),
    balance: createPostgresBalance(db, caps, { planCredit: true }),
    statement: createPostgresUsageStatement(db),
    spentOnJob: (storeId, jobId) => usage.forJob(storeId, jobId),
    versions: versionsOf(themes, createThemeEditorSave({ versions: themes, jobs: createPostgresBuildJobActivity(db) }), (storeId) => listVersions(db, storeId), publisher),
    previews,
    tiers: [TIER],
    defaultTierId: TIER_ID,
    tierChoices: input.uploads?.tierChoices ?? memoryTierChoices(),
    buildFloorUnits: BUILD_FLOOR_UNITS,
    previewIdleMs: seams.previewIdleMs ?? LIMITS.previewTokenTtlMs,
  };
  return { studio: compat, jobs, runner, themes, publisher, start: () => runner.start(), stop: () => runner.stop() };
}
