// The theme a run starts from (spec 12.3): the job's own base version, else the
// store's published one, else the platform's base theme. The truth is in the
// database; the workshop only receives a copy.
import { posix } from 'node:path';
import type { ThemeSource } from '../../../themes/index.ts';
import type { Workshop } from '../../domain/workshop.ts';
import type { JobRecord } from '../jobs/ports.ts';
import type { RunnerDeps } from './ports.ts';

export interface Seed {
  readonly files: ThemeSource;
  /** The version the files are, for the new version's parent; undefined for the base theme. */
  readonly versionId: string | undefined;
}

export async function loadSeed(deps: RunnerDeps, job: JobRecord): Promise<Seed> {
  const { versions } = deps;
  if (job.baseThemeVersionId !== undefined) {
    const files = await versions.files(job.storeId, job.baseThemeVersionId);
    if (files !== undefined) return { files, versionId: job.baseThemeVersionId };
  }
  const publishedId = await versions.publishedId(job.storeId);
  if (publishedId !== undefined) {
    const files = await versions.files(job.storeId, publishedId);
    if (files !== undefined) return { files, versionId: publishedId };
  }
  return { files: await deps.baseTheme(), versionId: undefined };
}

const WRITE_PARALLEL = 8;

/** Puts the files in the workshop's theme root, a few at a time. */
export async function fillWorkshop(workshop: Workshop, themeRoot: string, files: ThemeSource): Promise<void> {
  const entries = Object.entries(files);
  for (let i = 0; i < entries.length; i += WRITE_PARALLEL) {
    await Promise.all(entries.slice(i, i + WRITE_PARALLEL).map(([path, content]) => workshop.writeFile(posix.join(themeRoot, path), content)));
  }
}

/** Whether the pulled files are exactly the ones the run started with. */
export function sameFiles(a: ThemeSource, b: ThemeSource): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}
