// The build engine: the DeepSeek harness driven inside a workshop (spec 12.4).
//
// Moved from nobel src/engines/dsh/engine.ts at 540d4b99 and cut to the port.
// What stayed is the mechanics: bring dsh up with an overlay that routes its one
// model to the relay, drive a session, follow a turn, notice a question, stop on
// the signal. What went is nobel's product: projects and tiers, the journal, the
// phone tools, accounts, the question card and the queue of the merchant's
// words. One `run` is one stretch of work in a workshop whose dsh lives only as
// long as it; a question closes the run, and the answer starts the next one with
// the question in its context pack, so no dsh state has to survive (12.2 rule 9).
import type { BuildEngine, EngineOutcome, EngineRunInput } from '../../domain/engine.ts';
import type { Workshop } from '../../domain/workshop.ts';
import { renderThemeFacts, type ThemeContractView } from './facts.ts';
import { DshNotInstalled, launchDsh, stopDsh, type DshLaunchOptions, type DshServer } from './launch.ts';
import type { DshRoute } from './overlay.ts';
import { enginePaths } from './pin.ts';
import { composePrompt } from './prompt.ts';
import { DshSession, type DshQuestionItem, type DshTurnResult } from './session.ts';
import { describeCall, pathOfCall } from './session-reading.ts';
import { installSkills } from './skills.ts';
import { DshWire } from './wire.ts';

/** The pieces a test replaces to drive the engine without a container. */
export interface DshEngineDeps {
  readonly launch: (workshop: Workshop, options: DshLaunchOptions) => Promise<DshServer>;
  readonly openSession: (server: DshServer, cwd: string, options: { readonly cancelGraceMs?: number; readonly log?: (line: string) => void }) => Promise<DshSession>;
  /** `hard` on a stop order: kill at once. Otherwise a polite, bounded stop. */
  readonly stop: (workshop: Workshop, hard: boolean) => Promise<void>;
}

export interface DshBuildEngineOptions {
  /** The theme contract the facts are written from; the composition root builds it from the themes module. */
  readonly contract: ThemeContractView;
  /** What dsh is told of the one model. The relay enforces the real limits. */
  readonly route?: Partial<DshRoute>;
  /** One run's working ceiling; the job's own timeout is the platform's. */
  readonly maxTurnMs?: number;
  /** How long a stop waits for dsh before the run ends anyway. */
  readonly cancelGraceMs?: number;
  readonly log?: (line: string) => void;
  readonly launchTimeoutMs?: number;
  readonly deps?: DshEngineDeps;
}

const DEFAULT_ROUTE: DshRoute = { contextWindow: 200_000, maxTokens: 16_000, vision: false, cacheMarkers: false };
const DEFAULT_MAX_TURN_MS = 25 * 60_000;

const realDeps: DshEngineDeps = {
  launch: launchDsh,
  openSession: async (server, cwd, options) => DshSession.open(await DshWire.login(server.baseUrl, server.token, fetch, server.headers), cwd, options),
  stop: (workshop, hard) => stopDsh(workshop, { hard }),
};

/** Tools of dsh that put a file on disk; their path argument is a theme file. */
const WRITING_TOOLS = /^(write|edit|multi_?edit|create|str_?replace|apply_?patch|replace)/i;

const failed = (cause: 'provider' | 'engine' | 'cancelled' | 'timeout', retryable: boolean, message: string): EngineOutcome => ({
  kind: 'failed',
  cause,
  retryable,
  message,
});

/** A relative path inside the theme root, or undefined for anything outside it. */
export function themeRelative(themeRoot: string, file: string): string | undefined {
  const relative = file.startsWith(`${themeRoot}/`) ? file.slice(themeRoot.length + 1) : file;
  if (relative === '' || relative.startsWith('/') || relative.split('/').includes('..')) return undefined;
  return relative;
}

/**
 * Whether the relay's own retries are worth repeating. A model failure that is a
 * client error (a refused token, a refused field, no credit) will fail the same
 * way again; anything else (429, 5xx, a dropped connection) is the provider's
 * weather. The relay has already retried 429 and 503 (spec 12.6).
 */
export function providerRetryable(detail: string): boolean {
  const status = /\b([45]\d\d)\b/.exec(detail)?.[1];
  if (status === undefined) return true;
  const code = Number(status);
  return code >= 500 || code === 408 || code === 409 || code === 425 || code === 429;
}

function questionOf(questions: readonly DshQuestionItem[]): { text: string; options: string[] } {
  const [only, ...rest] = questions;
  if (only !== undefined && rest.length === 0) {
    return { text: only.detail === undefined ? only.question : `${only.question}\n${only.detail}`, options: only.options.map((option) => option.label) };
  }
  return { text: questions.map((one, index) => `${String(index + 1)}. ${one.question}`).join('\n'), options: [] };
}

function outcomeOf(result: DshTurnResult, lastSaid: string, signal: AbortSignal): EngineOutcome {
  const detail = result.detail ?? '';
  switch (result.end) {
    case 'completed':
      return { kind: 'finished', summary: lastSaid === '' ? 'تم' : lastSaid.slice(0, 2_000) };
    case 'question':
      return { kind: 'question', question: questionOf(result.questions ?? []) };
    case 'aborted':
      return signal.aborted
        ? failed('cancelled', false, 'stopped')
        : failed('engine', true, `dsh ended the turn without finishing${detail === '' ? '' : `: ${detail}`}`);
    case 'capped':
      return failed('timeout', false, 'the build ran past the ceiling of one run');
    case 'error':
      return failed('provider', providerRetryable(detail), detail === '' ? 'the model provider failed' : detail);
    case 'max-tokens':
      return failed('engine', false, 'the model ran out of output tokens in one reply');
    case 'blocked':
      return failed('engine', false, `dsh blocked the turn${detail === '' ? '' : `: ${detail}`}`);
    case 'interrupted':
    case 'forked':
    case 'lost':
    default:
      return failed('engine', true, `the connection to dsh was lost: ${detail === '' ? result.end : detail}`);
  }
}

export function createDshBuildEngine(options: DshBuildEngineOptions): BuildEngine {
  const deps = options.deps ?? realDeps;
  const route: DshRoute = { ...DEFAULT_ROUTE, ...options.route };

  async function run(input: EngineRunInput): Promise<EngineOutcome> {
    if (input.signal.aborted) return failed('cancelled', false, 'stopped before it started');
    if (input.mode === 'import') return failed('engine', false, 'import jobs need the data tools of a later milestone; this engine builds themes only');
    const { workshop, signal } = input;
    let session: DshSession | undefined;
    try {
      const paths = enginePaths(await resolveHome(workshop));
      await workshop.exec(['mkdir', '-p', paths.dshHome]);
      await workshop.writeFile(paths.factsFile, renderThemeFacts({ themeRoot: input.themeRoot, contract: options.contract }));
      await installSkills(workshop, input.themeRoot);
      const server = await deps.launch(workshop, {
        themeRoot: input.themeRoot,
        paths,
        doors: input.doors,
        route,
        signal,
        ...(options.launchTimeoutMs === undefined ? {} : { deadlineMs: options.launchTimeoutMs }),
      });
      if (signal.aborted) return failed('cancelled', false, 'stopped while dsh was starting');
      session = await deps.openSession(server, input.themeRoot, {
        ...(options.cancelGraceMs === undefined ? {} : { cancelGraceMs: options.cancelGraceMs }),
        ...(options.log === undefined ? {} : { log: (line: string) => options.log?.(`${input.jobId} ${line}`) }),
      });

      let lastSaid = '';
      const result = await session.run(
        composePrompt(input),
        {
          say: (text) => {
            lastSaid = text;
            input.onEvent({ kind: 'step', text: text.slice(0, 300) });
          },
          call: (name, args) => {
            input.onEvent({ kind: 'tool', name });
            input.onEvent({ kind: 'step', text: describeCall(name, args) });
            const file = WRITING_TOOLS.test(name) ? pathOfCall(args) : undefined;
            const relative = file === undefined ? undefined : themeRelative(input.themeRoot, file);
            if (relative !== undefined) input.onEvent({ kind: 'file_changed', path: relative });
          },
        },
        signal,
        options.maxTurnMs ?? DEFAULT_MAX_TURN_MS,
      );
      return outcomeOf(result, lastSaid, signal);
    } catch (error) {
      if (signal.aborted) return failed('cancelled', false, 'stopped');
      const message = error instanceof Error ? error.message : String(error);
      return failed('engine', !(error instanceof DshNotInstalled), message);
    } finally {
      session?.close();
      // Whatever happened, dsh does not outlive the run: it may be holding a model request open.
      await deps.stop(workshop, signal.aborted).catch(() => undefined);
    }
  }

  return { name: 'dsh', run };
}

/**
 * A workshop's root is read-only; `$HOME` is the one place the engine may keep
 * its overlay, its logs and dsh's own state (the provider's work directory,
 * E2B's user home). Read from the workshop itself, so neither is hard-coded.
 */
async function resolveHome(workshop: Workshop): Promise<string> {
  const probe = await workshop.exec(['sh', '-c', 'printf %s "$HOME"']);
  const home = probe.stdout.trim().replace(/\/+$/, '');
  if (probe.exitCode !== 0 || !home.startsWith('/')) throw new Error(`the workshop has no writable home to keep the engine's state in (HOME="${probe.stdout.trim()}")`);
  return home;
}
