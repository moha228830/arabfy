// What the runner needs from the outside (spec 12.2, 12.3, 12.4), declared here
// so the orchestration knows nothing of Docker, Postgres or the themes module's
// insides. The composition root builds each one.
import type { ThemePublisher, ThemeSource, ThemeVersions } from '../../../themes/index.ts';
import type { BuildEngine } from '../../domain/engine.ts';
import type { WorkshopProvider } from '../../domain/workshop.ts';
import type { Jobs } from '../jobs/service.ts';
import type { JobRecord } from '../jobs/ports.ts';
import type { PullPolicy } from '../pull/pull-theme.ts';
import type { ActiveRuns } from './active-runs.ts';

/** Mints the key this run's workshop shows the relay and the tool door. Never wider than what the job was asked with. */
export interface JobTokenIssuer {
  issue(job: JobRecord): Promise<string>;
}

/** What the engine is told about the store beyond the merchant's words (BLD-19 grows this in m3). */
export interface StoreFactsSource {
  factsFor(job: JobRecord): Promise<string>;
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

export interface RunnerDeps {
  readonly jobs: Jobs;
  readonly workshops: WorkshopProvider;
  readonly engine: BuildEngine;
  readonly versions: Pick<ThemeVersions, 'save' | 'files' | 'publishedId'>;
  readonly publisher: Pick<ThemePublisher, 'publish'>;
  /** The theme a store without one starts from. */
  readonly baseTheme: () => Promise<ThemeSource>;
  readonly tokens: JobTokenIssuer;
  readonly facts?: StoreFactsSource;
  readonly active: ActiveRuns;
  readonly config: RunnerConfig;
  /** Aborts the job's requests in flight at the relay (a stop). */
  readonly abortRelay: (jobId: string) => number;
  readonly log: (line: string) => void;
}
