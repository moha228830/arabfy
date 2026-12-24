// What the runner needs from the outside (spec 12.2, 12.3, 12.4), declared here
// so the orchestration knows nothing of Docker, Postgres or the themes module's
// insides. The composition root builds each one.
import type { ThemeSource, ThemeVersions, WorkingDraft } from '../../../themes/index.ts';
import type { BuildEngine } from '../../domain/engine.ts';
import type { Workshop, WorkshopProvider } from '../../domain/workshop.ts';
import type { Jobs } from '../jobs/service.ts';
import type { JobRecord } from '../jobs/ports.ts';
import type { PullPolicy } from '../pull/pull-theme.ts';
import type { LookLedger } from '../tools/ports.ts';
import type { ActiveRuns } from './active-runs.ts';

/** Mints the key this run's workshop shows the relay and the tool door. Never wider than what the job was asked with. */
export interface JobTokenIssuer {
  issue(job: JobRecord): Promise<string>;
}

/** What the engine is told about the store beyond the merchant's words (BLD-19 grows this in m3). */
export interface StoreFactsSource {
  factsFor(job: JobRecord): Promise<string>;
}

/** One draft that is not as good as the module that owns it requires: a stable code, and which draft. */
export interface DataProblem {
  readonly code: string;
  readonly entity: string;
  readonly id: string;
  readonly label: string;
  readonly detail?: string;
}

export interface DataReport {
  /** The drafts this job made, of every kind: the job produced data when this is more than none. */
  readonly drafts: number;
  readonly problems: readonly DataProblem[];
}

/** The data check (spec 12.2): what a job made as drafts, judged. The checker for a job that made data and no theme. */
export interface JobDataCheck {
  inspect(job: { readonly storeId: string; readonly jobId: string }): Promise<DataReport>;
}

/** What a clean-up of a job's drafts did, in counts (never a title or an id). */
export interface DraftsDropped {
  readonly removed: number;
  readonly kept: number;
  /** The same two counts, by kind of draft. */
  readonly byKind: Readonly<Record<'products' | 'collections' | 'types' | 'entries' | 'pages', { readonly removed: number; readonly kept: number }>>;
}

/**
 * Takes away the drafts a job made that no person has touched (spec 12.2), once the job has ended without keeping
 * its work. It acts only on a job that has ended `failed` or `cancelled`: asked about any other, it does nothing.
 */
export interface JobDraftCleaner {
  dropUntouched(job: { readonly storeId: string; readonly jobId: string }): Promise<DraftsDropped | undefined>;
}

export interface RunnerConfig {
  /** Names this worker as a lease holder. */
  readonly owner: string;
  /** Where the theme lives inside a workshop. */
  readonly themeRoot: string;
  /** The ports the platform opens to a workshop: the model relay and the tool door. */
  readonly ports: { readonly relay: number; readonly tools: number };
  /** URL paths after the port, e.g. "/v1" for the relay. */
  readonly paths: { readonly relay: string; readonly tools: string };
  /** The model id the relay enforces; told to the engine. */
  readonly modelId: string;
  /** Lease heartbeat; the contract says 15 s. */
  readonly heartbeatMs: number;
  /** Wait before an engine run that failed retryably is run again. */
  readonly retryDelayMs: number;
  readonly pull: PullPolicy;
  /** Environment for the workshop's processes: never a provider key. */
  readonly workshopEnv: Readonly<Record<string, string>>;
}

/** What the run hands a snapshot to: the themes module's live store, seen through the types of this one. */
export interface LivePreviewSink {
  put(input: { readonly storeId: string; readonly jobId: string; readonly forVersions: readonly string[]; readonly files: Readonly<Record<string, string>>; readonly binaries: Readonly<Record<string, Uint8Array>> }): Promise<void>;
  touch(storeId: string, jobId: string): Promise<void>;
  clear(storeId: string, jobId: string): Promise<void>;
}

export interface LivePreviewConfig {
  readonly sink: LivePreviewSink;
  /** At most one pull in this many milliseconds (the contract says 8 s). */
  readonly intervalMs: number;
}

export interface RunnerDeps {
  readonly jobs: Jobs;
  readonly workshops: WorkshopProvider;
  readonly engine: BuildEngine;
  readonly versions: Pick<ThemeVersions, 'files' | 'binaries'>;
  /** The store's one working draft (spec 11.4.1): where a build starts from, saves onto and, for a first build, publishes. */
  readonly drafts: Pick<WorkingDraft, 'head' | 'saveOnto' | 'publish'>;
  /** The theme a store without one starts from. */
  readonly baseTheme: () => Promise<ThemeSource>;
  readonly tokens: JobTokenIssuer;
  readonly facts?: StoreFactsSource;
  /** Absent: a job's product is its theme alone, as before data tools existed. */
  readonly data?: JobDataCheck;
  /** Absent: a job that fails leaves its data drafts where they are. */
  readonly cleaner?: JobDraftCleaner;
  /** Absent: no design review (a test of something else). Present: a job that changed the theme is sent back once to look at it (spec 11.8). */
  readonly looks?: LookLedger;
  /** Whether the tools this workshop's client offers include `look_at_pages` (an older image does not). Absent: assumed. */
  readonly canLook?: (workshop: Workshop) => Promise<boolean>;
  readonly active: ActiveRuns;
  readonly config: RunnerConfig;
  /** Absent: a running job shows nothing of its work until it ends (spec 11.8). */
  readonly livePreview?: LivePreviewConfig;
  /** Aborts the job's requests in flight at the relay (a stop). */
  readonly abortRelay: (jobId: string) => number;
  readonly log: (line: string) => void;
}
