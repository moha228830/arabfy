// The studio runner, composed (spec 12.2): what main.ts calls to get workers
// that take build jobs from the queue and carry them to a truthful end. It
// builds nothing the composition root already owns (the database, the jobs
// service, the workshop provider, the engine, the theme versions and the gate);
// it only joins them.
import { hostname } from 'node:os';
import { LIMITS, REQUIRED_TEMPLATES, THEME_FOLDERS, type ThemeVersions, type WorkingDraft } from '../../../themes/index.ts';
import type { Clock } from '../../../../kernel/clock.ts';
import type { Database } from '../../../../kernel/db/index.ts';
import { abortJob } from '../../application/relay/index.ts';
import type { Jobs } from '../../application/jobs/service.ts';
import type { LookLedger } from '../../application/tools/index.ts';
import {
  cancelJob,
  createActiveRuns,
  createWorker,
  runJob,
  type JobAddress,
  type JobDataCheck,
  type JobDraftCleaner,
  type LivePreviewConfig,
  type RunnerConfig,
  type RunnerDeps,
  type RunResult,
  type StoreFactsSource,
} from '../../application/runner/index.ts';
import { JOB_LIMITS } from '../../domain/job.ts';
import type { BuildEngine } from '../../domain/engine.ts';
import type { Workshop, WorkshopProvider } from '../../domain/workshop.ts';
import { TOOLS_SCRIPT } from '../engine/pin.ts';
import type { CancelResult } from '../../application/jobs/service.ts';
import { cachedBaseTheme } from './base-theme.ts';
import { createPostgresTokenIssuer } from './postgres-token-issuer.ts';

/** The tool client is a file baked into the image: an image built before look_at_pages does not name it, and a job on it cannot look. */
async function offersLookTool(workshop: Workshop): Promise<boolean> {
  try {
    return (await workshop.exec(['grep', '-q', 'look_at_pages', TOOLS_SCRIPT])).exitCode === 0;
  } catch {
    return false;
  }
}

export interface StudioRunnerConfig {
  readonly db: Pick<Database, 'withStore'>;
  readonly jobs: Jobs;
  readonly workshops: WorkshopProvider;
  readonly engine: BuildEngine;
  readonly versions: Pick<ThemeVersions, 'files' | 'binaries'>;
  readonly drafts: Pick<WorkingDraft, 'head' | 'saveOnto' | 'publish'>;
  /** The base theme's folder, e.g. `themes/base`. */
  readonly baseThemeDir: string;
  /** The model id the relay enforces; the engine is told it. */
  readonly modelId: string;
  /** The ports the platform opens to a workshop. */
  readonly ports: { readonly relay: number; readonly tools: number };
  /** The clock the jobs service runs on; the tokens it mints expire by the same time. */
  readonly clock?: Clock;
  readonly facts?: StoreFactsSource;
  /** What judges the drafts a job made; without it a job's product is its theme alone. */
  readonly data?: JobDataCheck;
  /** What takes away a failed job's untouched drafts; without it they stay. */
  readonly cleaner?: JobDraftCleaner;
  /** What the jobs have looked at (look_at_pages); with it, a job that changed the theme is sent back once to look at it. */
  readonly looks?: LookLedger;
  /** Whether the workshop's tool client offers `look_at_pages`; default: its baked file names the tool. */
  readonly canLook?: (workshop: Workshop) => Promise<boolean>;
  /** Where a running job's theme is shown while it builds (spec 11.8); without it nothing is shown until the job ends. */
  readonly livePreview?: LivePreviewConfig;
  readonly owner?: string;
  readonly concurrency?: number;
  readonly themeRoot?: string;
  readonly paths?: { readonly relay: string; readonly tools: string };
  readonly heartbeatMs?: number;
  readonly retryDelayMs?: number;
  readonly pollMs?: number;
  readonly sweepMs?: number;
  readonly abortRelay?: (jobId: string) => number;
  readonly log?: (line: string) => void;
}

export interface StudioRunner {
  /** Starts claiming jobs and sweeping. */
  start(): void;
  /** Stops claiming; resolves when the runs in progress have ended. */
  stop(): Promise<void>;
  /** Runs one claimed job now (what the worker does for each claim). */
  run(address: JobAddress): Promise<RunResult>;
  /** The stop button: cancels the job, revokes its tokens, ends its requests and its engine. */
  cancel(address: JobAddress): Promise<CancelResult>;
}

/** Where the engine finds the relay and the tool door on the private network: the composition root mounts them here. */
export const DEFAULT_DOOR_PATHS = Object.freeze({ relay: '/v1', tools: '/tools' });

export function createStudioRunner(config: StudioRunnerConfig): StudioRunner {
  const log = config.log ?? ((): void => undefined);
  const owner = config.owner ?? `${hostname()}-${String(process.pid)}`;
  const runnerConfig: RunnerConfig = {
    owner,
    themeRoot: config.themeRoot ?? '/work/theme',
    ports: config.ports,
    paths: config.paths ?? DEFAULT_DOOR_PATHS,
    modelId: config.modelId,
    heartbeatMs: config.heartbeatMs ?? JOB_LIMITS.heartbeatMs,
    retryDelayMs: config.retryDelayMs ?? 2000,
    pull: { folders: THEME_FOLDERS, limits: LIMITS, requiredTemplates: REQUIRED_TEMPLATES },
    workshopEnv: {},
  };
  const deps: RunnerDeps = {
    jobs: config.jobs,
    workshops: config.workshops,
    engine: config.engine,
    versions: config.versions,
    drafts: config.drafts,
    baseTheme: cachedBaseTheme(config.baseThemeDir),
    tokens: createPostgresTokenIssuer({ db: config.db, ...(config.clock === undefined ? {} : { clock: config.clock }) }),
    ...(config.facts === undefined ? {} : { facts: config.facts }),
    ...(config.data === undefined ? {} : { data: config.data }),
    ...(config.cleaner === undefined ? {} : { cleaner: config.cleaner }),
    ...(config.looks === undefined ? {} : { looks: config.looks, canLook: config.canLook ?? offersLookTool }),
    ...(config.livePreview === undefined ? {} : { livePreview: config.livePreview }),
    active: createActiveRuns(),
    config: runnerConfig,
    abortRelay: config.abortRelay ?? abortJob,
    log,
  };
  const worker = createWorker({
    jobs: config.jobs,
    owner,
    run: (address) => runJob(address, deps),
    concurrency: config.concurrency ?? 2,
    pollMs: config.pollMs ?? 1000,
    sweepMs: config.sweepMs ?? 30_000,
    log,
  });
  return {
    start: () => worker.start(),
    stop: () => worker.stop(),
    run: (address) => runJob(address, deps),
    cancel: (address) => cancelJob(address, deps),
  };
}
