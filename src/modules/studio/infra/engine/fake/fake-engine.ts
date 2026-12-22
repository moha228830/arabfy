// A scripted build engine (spec 12.4): the stand-in every test of the jobs, the
// gate and the pull builds on, so none of them needs a container or a model.
// It passes the same contract suite as the real engine (BLD-9).
//
// A script is a list of steps played in order; or a function of the input and
// the run's number, so one test can script a question and then its answer.
// Between steps it checks the signal, so a stop is honoured as promptly as the
// real engine's.
import path from 'node:path';
import type { BuildEngine, EngineOutcome, EngineRunInput } from '../../../domain/engine.ts';

export type FakeStep =
  /** Writes `content` to `path` under the theme root, and reports `file_changed`. */
  | { readonly do: 'write'; readonly path: string; readonly content: string | Uint8Array }
  /** Runs a command in the workshop, from the theme root (a link, an odd file). */
  | { readonly do: 'exec'; readonly argv: readonly string[] }
  | { readonly do: 'say'; readonly text: string }
  | { readonly do: 'tool'; readonly name: string }
  /** Calls the tool door with the job's token, as the workshop's tool client would, and records the answer in `calls`. */
  | { readonly do: 'call'; readonly tool: string; readonly body: unknown }
  /** Takes a look, as the model's `look_at_pages` would: reports the tool, and hands the run to `options.look` (what the door does) to record what it saw. */
  | { readonly do: 'look' }
  /** Waits, ending early on the signal. */
  | { readonly do: 'wait'; readonly ms: number }
  /** Asks the merchant: the run ends here with the question. */
  | { readonly do: 'ask'; readonly text: string; readonly options: readonly string[] }
  | { readonly do: 'fail'; readonly cause: 'provider' | 'engine' | 'timeout'; readonly retryable: boolean; readonly message: string }
  | { readonly do: 'finish'; readonly summary: string };

export type FakeScript = readonly FakeStep[] | ((input: EngineRunInput, run: number) => readonly FakeStep[]);

/** What the tool door answered to one `call` step. */
export interface FakeCall {
  readonly tool: string;
  readonly status: number;
  readonly json: unknown;
}

export interface FakeEngineOptions {
  /** What the tool door does for a `look` step: record that the theme in this workshop was seen. Without it a look is only an event. */
  readonly look?: (input: EngineRunInput) => Promise<void>;
  /** Where the tool door is, when the run's own address (inside the workshop network) is not reachable from here. */
  readonly toolsUrl?: string;
}

export interface FakeBuildEngine extends BuildEngine {
  /** Every input this engine was run with, in order. */
  readonly runs: readonly EngineRunInput[];
  /** Every answer the tool door gave to a `call` step, in order, across runs. */
  readonly calls: readonly FakeCall[];
}

const CANCELLED: EngineOutcome = { kind: 'failed', cause: 'cancelled', retryable: false, message: 'stopped' };

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done(): void {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done, { once: true });
  });
}

/** Joins a scripted relative path under the root; the fake refuses to write outside it, like the real engine's tools would be asked to. */
function under(root: string, relative: string): string {
  const joined = path.posix.normalize(path.posix.join(root, relative));
  if (joined !== root && !joined.startsWith(`${root}/`)) throw new Error(`the script writes outside the theme root: ${relative}`);
  return joined;
}

async function callDoor(input: EngineRunInput, tool: string, body: unknown, toolsUrl: string | undefined): Promise<FakeCall> {
  const base = (toolsUrl ?? input.doors.toolsUrl).replace(/\/+$/u, '');
  const response = await fetch(`${base}/${tool}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${input.doors.token}` },
    body: JSON.stringify(body),
    signal: input.signal,
  });
  const raw = await response.text();
  let json: unknown = raw;
  try {
    json = JSON.parse(raw);
  } catch {
    // Not JSON: the text is the answer.
  }
  return { tool, status: response.status, json };
}

async function play(input: EngineRunInput, steps: readonly FakeStep[], options: FakeEngineOptions, calls: FakeCall[]): Promise<EngineOutcome> {
  for (const step of steps) {
    if (input.signal.aborted) return CANCELLED;
    switch (step.do) {
      case 'write':
        await input.workshop.writeFile(under(input.themeRoot, step.path), step.content);
        input.onEvent({ kind: 'file_changed', path: step.path });
        break;
      case 'exec':
        await input.workshop.exec(step.argv, { cwd: input.themeRoot });
        break;
      case 'say':
        input.onEvent({ kind: 'step', text: step.text });
        break;
      case 'tool':
        input.onEvent({ kind: 'tool', name: step.name });
        break;
      case 'call':
        calls.push(await callDoor(input, step.tool, step.body, options.toolsUrl));
        break;
      case 'look':
        input.onEvent({ kind: 'tool', name: 'mcp__arabfy__look_at_pages' });
        await options.look?.(input);
        break;
      case 'wait':
        await sleep(step.ms, input.signal);
        if (input.signal.aborted) return CANCELLED;
        break;
      case 'ask':
        return { kind: 'question', question: { text: step.text, options: step.options } };
      case 'fail':
        return { kind: 'failed', cause: step.cause, retryable: step.retryable, message: step.message };
      case 'finish':
        return { kind: 'finished', summary: step.summary };
    }
  }
  return input.signal.aborted ? CANCELLED : { kind: 'finished', summary: 'done' };
}

export function createFakeBuildEngine(script: FakeScript, options: FakeEngineOptions = {}): FakeBuildEngine {
  const runs: EngineRunInput[] = [];
  const calls: FakeCall[] = [];
  return {
    name: 'fake',
    runs,
    calls,
    async run(input) {
      const run = runs.length;
      runs.push(input);
      try {
        return await play(input, typeof script === 'function' ? script(input, run) : script, options, calls);
      } catch (error) {
        // The port never throws for an expected failure.
        return { kind: 'failed', cause: 'engine', retryable: false, message: error instanceof Error ? error.message : String(error) };
      }
    },
  };
}
