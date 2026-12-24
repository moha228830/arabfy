// The live preview of a running job (spec 11.8): beside the engine's pass, the run pulls the workshop's theme files
// and hands them to the sink, which shows them on the merchant's preview address as a snapshot that was never saved.
//
//  * It asks the workshop for ONE listing with a hash of every file first, and pulls the theme only when that
//    listing is not the one it last pulled (so a quiet engine costs one small command, not a copy of the theme).
//  * One pull at a time, never sooner than `intervalMs` after the last one ended, and never awaited by the job:
//    a slow or broken workshop costs the preview, not the build. Every error is logged and goes no further.
//  * `stop` drops the job's snapshot at once and is what every way out of the run calls (run-job.ts, `finally`).
import { pullTheme } from '../pull/pull-theme.ts';
import type { LivePreviewConfig } from './ports.ts';
import type { RunContext } from './run-state.ts';
import type { Workshop } from '../../domain/workshop.ts';

const LISTING_TIMEOUT_MS = 10_000;
const PULL_TIMEOUT_MS = 30_000;

/** One line per file, `<sha256>  <path>`, sorted: what the theme is, without reading it. Undefined when the workshop cannot say. */
async function hashListing(workshop: Workshop, root: string): Promise<string | undefined> {
  try {
    const out = await workshop.exec(['find', '.', '-type', 'f', '-exec', 'sha256sum', '{}', '+'], { cwd: root, timeoutMs: LISTING_TIMEOUT_MS });
    if (out.exitCode !== 0) return undefined;
    return out.stdout.split('\n').filter((line) => line !== '').toSorted().join('\n');
  } catch {
    return undefined;
  }
}

/** The weaker listing, from paths and sizes, for a workshop that has no `sha256sum`. */
async function sizeListing(workshop: Workshop, root: string, maxEntries: number): Promise<string> {
  const entries = await workshop.walk(root, maxEntries);
  return entries.map((entry) => `${entry.kind} ${String(entry.size)} ${entry.path}`).toSorted().join('\n');
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`took longer than ${String(ms)} ms`)), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

export interface LivePreview {
  /** Ends the preview of this job: its snapshot is dropped now, and a pull still running puts nothing after it. A snapshot that cannot be dropped now is dropped by its time to live. */
  stop(): Promise<void>;
}

/** Starts the periodic pull for a run whose workshop is filled. `forVersions`: the versions the preview address may name and still show the snapshot. */
export function startLivePreview(ctx: RunContext, config: LivePreviewConfig, forVersions: readonly string[]): LivePreview {
  const { deps, workshop, storeId, jobId } = ctx;
  const { themeRoot, pull } = deps.config;
  const log = (what: string, error: unknown): void => deps.log(`runner.live_preview_${what} job=${jobId} ${error instanceof Error ? error.message : String(error)}`);
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let last: string | undefined;

  const listing = async (): Promise<string> => (await hashListing(workshop, themeRoot)) ?? (await sizeListing(workshop, themeRoot, pull.maxEntries ?? 20_000));

  async function pullOnce(): Promise<void> {
    const now = await listing();
    if (stopped || ctx.signal.aborted) return;
    if (last === undefined) {
      // The first listing is the theme the run started from: the merchant already sees that one, so it is not news.
      last = now;
      return;
    }
    if (now === last) {
      await config.sink.touch(storeId, jobId);
      return;
    }
    const pulled = await pullTheme(workshop, themeRoot, pull);
    if (stopped || ctx.signal.aborted) return;
    last = now;
    if (Object.keys(pulled.files).length === 0) return;
    await config.sink.put({ storeId, jobId, forVersions, files: pulled.files, binaries: pulled.binaryContents });
    // The run ended while the snapshot was being written: what landed after `stop` cleared is cleared again.
    if (stopped) await config.sink.clear(storeId, jobId);
  }

  function schedule(): void {
    if (stopped) return;
    timer = setTimeout(() => {
      void withTimeout(pullOnce(), PULL_TIMEOUT_MS)
        .catch((error: unknown) => log('failed', error))
        .finally(schedule);
    }, config.intervalMs);
    timer.unref();
  }

  // The baseline is taken before the engine writes anything; the loop starts after it either way.
  void withTimeout(listing(), PULL_TIMEOUT_MS)
    .then((first) => {
      last ??= first;
    })
    .catch((error: unknown) => log('baseline_failed', error))
    .finally(schedule);

  return {
    async stop() {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
      await config.sink.clear(storeId, jobId).catch((error: unknown) => log('clear_failed', error));
    },
  };
}

