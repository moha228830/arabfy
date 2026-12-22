// The theme a run starts from (spec 12.3, 11.4.1): the job's own last passed version (after a recovery), else the job's base version (the head when it was queued), else
// the head of the store's working draft now, else the platform's base theme. The truth is in the
// database; the workshop only receives a copy.
import { posix } from 'node:path';
import { NO_BINARIES, type ThemeBinaries, type ThemeSource } from '../../../themes/index.ts';
import type { Workshop } from '../../domain/workshop.ts';
import type { JobRecord } from '../jobs/ports.ts';
import type { RunnerDeps } from './ports.ts';

export interface Seed {
  readonly files: ThemeSource;
  /** The version's pictures and fonts: the workshop gets them too, so an edit build keeps what an earlier one made. */
  readonly binaries: ThemeBinaries;
  /** The version the files are, for the new version's parent; undefined for the base theme. */
  readonly versionId: string | undefined;
}

export async function loadSeed(deps: RunnerDeps, job: JobRecord): Promise<Seed> {
  // A job that already saved a passing version of its own (it was recovered after that) goes on from it: the draft is
  // its own work, and the version it was queued on is behind it.
  const own = await deps.jobs.lastPassedVersion({ storeId: job.storeId, jobId: job.id });
  if (own !== undefined) {
    const seed = await seedOf(deps, job.storeId, own);
    if (seed !== undefined) return seed;
  }
  if (job.baseThemeVersionId !== undefined) {
    const seed = await seedOf(deps, job.storeId, job.baseThemeVersionId);
    if (seed !== undefined) return seed;
  }
  const head = await deps.drafts.head(job.storeId);
  if (head !== undefined) {
    const seed = await seedOf(deps, job.storeId, head.versionId);
    if (seed !== undefined) return seed;
  }
  return { files: await deps.baseTheme(), binaries: NO_BINARIES, versionId: undefined };
}

/** A stored version as a seed, or undefined when the store has no such version. */
async function seedOf(deps: RunnerDeps, storeId: string, versionId: string): Promise<Seed | undefined> {
  const [files, binaries] = await Promise.all([deps.versions.files(storeId, versionId), deps.versions.binaries(storeId, versionId)]);
  return files === undefined ? undefined : { files, binaries: binaries ?? NO_BINARIES, versionId };
}

const WRITE_PARALLEL = 8;

/** Puts the files and the binaries in the workshop's theme root, a few at a time. */
export async function fillWorkshop(workshop: Workshop, themeRoot: string, files: ThemeSource, binaries: ThemeBinaries = NO_BINARIES): Promise<void> {
  const entries: (readonly [string, string | Uint8Array])[] = [...Object.entries(files), ...Object.entries(binaries)];
  for (let i = 0; i < entries.length; i += WRITE_PARALLEL) {
    await Promise.all(entries.slice(i, i + WRITE_PARALLEL).map(([path, content]) => workshop.writeFile(posix.join(themeRoot, path), content)));
  }
}

/** Whether the pulled binaries are exactly the ones the run started with (same paths, same bytes). */
export function sameBinaries(a: ThemeBinaries, b: ThemeBinaries): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && Buffer.from(a[key] ?? []).equals(Buffer.from(b[key] ?? [])));
}

/** Whether the pulled files are exactly the ones the run started with. */
export function sameFiles(a: ThemeSource, b: ThemeSource): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}
