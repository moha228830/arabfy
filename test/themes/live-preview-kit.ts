// Shared set-up for the live preview tests (spec 11.8, DSN-11, DSN-12): the runner's kit (real Postgres, real gate, real
// jobs) with a workshop that lives in a map, an engine the test drives step by step, and the storefront on the same
// database reading the same live snapshots the runner writes.
import type { BuildEngine, EngineOutcome, EngineRunInput } from '../../src/modules/studio/domain/engine.ts';
import type { Workshop, WorkshopProvider } from '../../src/modules/studio/domain/workshop.ts';
import type { LiveSnapshots } from '../../src/modules/themes/application/storefront/index.ts';
import { createPostgresLiveSnapshots } from '../../src/modules/themes/infra/postgres-live-snapshots.ts';
import { createRunnerKit, type RunnerKit } from '../studio/runner-kit.ts';
import { ScriptedWorkshop } from '../support/workshop-double.ts';
import { seedStore, seedVersion, type SeededStore } from './db-seed.ts';
import { markedThemeFiles, previewHost, startHarness, type Harness } from './storefront-kit.ts';

export const THEME_ROOT = '/work/theme';

/** A promise the test settles by hand. */
export interface Latch {
  readonly open: Promise<void>;
  readonly release: () => void;
}
export function latch(): Latch {
  const parts = Promise.withResolvers<void>();
  return { open: parts.promise, release: () => parts.resolve() };
}

/** Polls until `check` says so; the last answer is what a failing test reports. */
export async function until<T>(check: () => Promise<T | undefined | false>, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const answer = await check();
    if (answer !== undefined && answer !== false) return answer;
    if (Date.now() > end) throw new Error(`gave up after ${String(ms)} ms`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

export function scriptedWorkshop(id = 'ws-live'): ScriptedWorkshop {
  return new ScriptedWorkshop(id);
}

export function providerOf(workshop: Workshop): WorkshopProvider {
  return { name: 'scripted', create: () => Promise.resolve(workshop) };
}

/** An engine whose work is a function the test writes: it waits on latches, writes files, and ends when it returns. */
export function drivenEngine(work: (input: EngineRunInput) => Promise<EngineOutcome | undefined>): BuildEngine {
  return { name: 'driven', run: async (input) => (await work(input)) ?? { kind: 'finished', summary: 'done' } };
}

export interface LiveRig {
  readonly kit: RunnerKit;
  readonly h: Harness;
  readonly live: LiveSnapshots;
  /** A store with a published version whose body says `marker`; with no marker, a store that has no version at all. */
  store(name: string, marker?: string): Promise<SeededStore & { readonly versionId: string | undefined; readonly host: (token: string) => string }>;
  close(): Promise<void>;
}

export async function startLiveRig(): Promise<LiveRig> {
  const kit = await createRunnerKit();
  const live = createPostgresLiveSnapshots({ db: kit.h.td.db });
  const h = await startHarness({ database: kit.h.td, live });
  return {
    kit,
    h,
    live,
    async store(name, marker) {
      const store = await seedStore(kit.h.td, `${name}-${Math.random().toString(16).slice(2, 8)}`);
      await kit.h.td.admin.query("UPDATE stores SET status = 'active' WHERE id = $1", [store.id]);
      const versionId = marker === undefined ? undefined : await seedVersion(kit.h.td, store.id, { final: 'published', files: await markedThemeFiles(marker) });
      return { ...store, versionId, host: (token) => previewHost(token, store.subdomain) };
    },
    async close() {
      await h.close();
      await kit.close();
    },
  };
}

/** The layout of the base theme with `marker` on the body, as the engine writes it into the workshop. */
export async function layoutWith(marker: string): Promise<string> {
  return (await markedThemeFiles(marker))['layout/theme.liquid'] ?? '';
}
