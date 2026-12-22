// The build engine (spec §12.4), as a port. The real implementation drives the
// DeepSeek harness (moved from nobel) inside a workshop; a fake implementation
// writes scripted files. Both pass the same contract test (BLD-9).
//
// One `run` is one stretch of engine work: from instructions to "finished",
// "asked a question" or "failed". A question closes the run; the answer starts
// a new run with the question and answer in its context pack (§12.2 rule 9),
// so no engine state has to survive between runs.
import type { Workshop } from './workshop.ts';

/** What every run starts from (§12.2 rule 9): the truth is in the database, not the workshop. */
export interface ContextPack {
  /** Store facts: name, locales, currency, catalogue summary. Plain text for the model. */
  readonly storeFacts: string;
  /** Summaries of the store's recent jobs, newest first. */
  readonly recentJobs: readonly { readonly kind: string; readonly request: string; readonly summary: string }[];
  /** Questions asked and answered within this job, in order. */
  readonly answers: readonly { readonly question: string; readonly answer: string }[];
}

export interface EngineDoors {
  /** The model relay as seen from inside the workshop, and this job's token for it. */
  readonly relayUrl: string;
  /** The tool door as seen from inside the workshop. */
  readonly toolsUrl: string;
  /** One job-scoped token opens both doors; revoked at any terminal state or stop. */
  readonly token: string;
  /** The model id the relay enforces; told to the engine so it names it. */
  readonly modelId: string;
}

export type EngineEvent =
  | { readonly kind: 'step'; readonly text: string }
  | { readonly kind: 'file_changed'; readonly path: string }
  | { readonly kind: 'tool'; readonly name: string };

/** `review`: the one stretch a build or edit job is sent back for when it has not looked at what it made (spec 11.8). */
export type EngineMode = 'build' | 'edit' | 'repair' | 'import' | 'review';

export interface EngineRunInput {
  readonly jobId: string;
  readonly workshop: Workshop;
  /** Where the theme files live inside the workshop. */
  readonly themeRoot: string;
  /** The merchant's words, or the gate's problems on a repair run. */
  readonly instructions: string;
  readonly mode: EngineMode;
  readonly context: ContextPack;
  readonly doors: EngineDoors;
  readonly signal: AbortSignal;
  readonly onEvent: (event: EngineEvent) => void;
}

export interface EngineQuestion {
  readonly text: string;
  readonly options: readonly string[];
}

export type EngineOutcome =
  | { readonly kind: 'finished'; readonly summary: string }
  | { readonly kind: 'question'; readonly question: EngineQuestion }
  | {
      readonly kind: 'failed';
      /** provider: the model provider failed after the relay's retries; engine: the harness itself broke. */
      readonly cause: 'provider' | 'engine' | 'cancelled' | 'timeout';
      readonly retryable: boolean;
      readonly message: string;
    };

export interface BuildEngine {
  readonly name: string;
  /** Never throws for an expected failure: it returns `failed`. Honours `signal` promptly. */
  run(input: EngineRunInput): Promise<EngineOutcome>;
}
