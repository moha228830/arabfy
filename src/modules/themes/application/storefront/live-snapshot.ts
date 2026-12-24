// Live snapshots (spec 11.8): while a build job runs, the platform pulls the workshop's theme files and shows them on
// the merchant's preview address, as files that were never saved. A snapshot is NOT a theme version: nothing here is
// written to `theme_versions`, nothing passes the gate, and the store's own address never asks this store.
//
// This file is the contract: the entry, the two ports, and the name a snapshot gets from its content. Where entries live
// is infra/postgres-live-snapshots.ts: a table, so the process that builds and the one that serves need not be the same
// (spec 18.1, SCL-7). The entry is dropped by the runner when the job ends in any way, and by itself when nobody has kept
// it alive for the time to live (a worker that died cannot say it ended).
import { createHash } from 'node:crypto';
import type { ThemeSource } from '../../domain/render-types.ts';
import type { ThemeBinaries } from '../../domain/theme-binaries.ts';

/** One pull of the workshop's theme. `id` has the shape of a version id and names this exact content in asset addresses. */
export interface LiveSnapshot {
  readonly id: string;
  readonly files: ThemeSource;
  readonly binaries: ThemeBinaries;
}

/** What one store shows while its job builds. */
export interface LiveEntry {
  readonly storeId: string;
  readonly jobId: string;
  /** A preview address made of this token shows the entry whatever versions the store has (a first build has none). */
  readonly token: string;
  /** The versions a preview address may name and still be shown the entry: the ones the job started from. */
  readonly forVersions: ReadonlySet<string>;
  readonly current: LiveSnapshot;
  /** The newest snapshot that rendered; a snapshot that cannot render does not replace it (spec 11.8). */
  readonly lastGood: LiveSnapshot | undefined;
  /** Changes with every new snapshot, across every store and job: the merchant's page reloads when it moves. */
  readonly seq: number;
}

/** What the runner writes. */
export interface LiveSnapshotSink {
  put(input: { readonly storeId: string; readonly jobId: string; readonly forVersions: readonly string[]; readonly files: ThemeSource; readonly binaries: ThemeBinaries }): Promise<void>;
  /** Says the job is still working and nothing changed, so the entry is not taken for a dead worker's. */
  touch(storeId: string, jobId: string): Promise<void>;
  /** The job ended: only the entry of this job is dropped. */
  clear(storeId: string, jobId: string): Promise<void>;
}

/** What the storefront and the editor read. */
export interface LiveSnapshotReader {
  entry(storeId: string): Promise<LiveEntry | undefined>;
  /** Remembers that this snapshot rendered. */
  markRendered(storeId: string, snapshotId: string): Promise<void>;
}

export type LiveSnapshots = LiveSnapshotSink & LiveSnapshotReader;

function uuidOf(hash: Buffer): string {
  const hex = hash.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** The same files and pictures of the same job always name the same snapshot. */
export function snapshotOf(jobId: string, files: ThemeSource, binaries: ThemeBinaries): LiveSnapshot {
  const hash = createHash('sha256').update('live\0').update(jobId);
  for (const path of Object.keys(files).toSorted()) hash.update('\0f\0').update(path).update('\0').update(files[path] ?? '');
  for (const path of Object.keys(binaries).toSorted()) hash.update('\0b\0').update(path).update('\0').update(binaries[path] ?? new Uint8Array());
  return { id: uuidOf(hash.digest()), files, binaries };
}
