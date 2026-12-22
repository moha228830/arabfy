// Live snapshots (spec 11.8): while a build job runs, the platform pulls the workshop's theme files and shows them on
// the merchant's preview address, as files that were never saved. A snapshot is NOT a theme version: nothing here is
// written to `theme_versions`, nothing passes the gate, and the store's own address never asks this store.
//
// Where it lives: in this process's memory, one entry per store, because the trial runs one application process and
// because a snapshot is worth nothing a minute after the job that made it. The entry is dropped by the runner when the
// job ends in any way, and by itself when nobody has kept it alive for `ttlMs` (a worker that died cannot say it ended).
// The next step for several processes is a table with the same two ports; no caller would change.
import { createHash, randomBytes } from 'node:crypto';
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
  put(input: { readonly storeId: string; readonly jobId: string; readonly forVersions: readonly string[]; readonly files: ThemeSource; readonly binaries: ThemeBinaries }): void;
  /** Says the job is still working and nothing changed, so the entry is not taken for a dead worker's. */
  touch(storeId: string, jobId: string): void;
  /** The job ended: only the entry of this job is dropped. */
  clear(storeId: string, jobId: string): void;
}

/** What the storefront and the editor read. */
export interface LiveSnapshotReader {
  entry(storeId: string): LiveEntry | undefined;
  /** Remembers that this snapshot rendered. */
  markRendered(storeId: string, snapshotId: string): void;
}

export type LiveSnapshots = LiveSnapshotSink & LiveSnapshotReader;

export interface LiveSnapshotOptions {
  /** An entry nobody touched for this long is gone. Default 60 s (the runner touches it every few seconds). */
  readonly ttlMs?: number;
  readonly now?: () => number;
}

interface Held {
  entry: LiveEntry;
  touchedAt: number;
}

function uuidOf(hash: Buffer): string {
  const hex = hash.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** The same files and pictures of the same job always name the same snapshot. */
function snapshotOf(jobId: string, files: ThemeSource, binaries: ThemeBinaries): LiveSnapshot {
  const hash = createHash('sha256').update('live\0').update(jobId);
  for (const path of Object.keys(files).toSorted()) hash.update('\0f\0').update(path).update('\0').update(files[path] ?? '');
  for (const path of Object.keys(binaries).toSorted()) hash.update('\0b\0').update(path).update('\0').update(binaries[path] ?? new Uint8Array());
  return { id: uuidOf(hash.digest()), files, binaries };
}

export function createLiveSnapshots(options: LiveSnapshotOptions = {}): LiveSnapshots {
  const ttlMs = options.ttlMs ?? 60_000;
  const now = options.now ?? Date.now;
  const held = new Map<string, Held>();
  let counter = 0;

  function live(storeId: string): Held | undefined {
    const found = held.get(storeId);
    if (found === undefined) return undefined;
    if (now() - found.touchedAt <= ttlMs) return found;
    held.delete(storeId);
    return undefined;
  }

  return {
    put({ storeId, jobId, forVersions, files, binaries }) {
      const snapshot = snapshotOf(jobId, files, binaries);
      const found = live(storeId);
      if (found?.entry.jobId === jobId) {
        found.touchedAt = now();
        if (found.entry.current.id === snapshot.id) return;
        counter += 1;
        found.entry = { ...found.entry, current: snapshot, seq: counter };
        return;
      }
      counter += 1;
      held.set(storeId, {
        touchedAt: now(),
        entry: { storeId, jobId, token: randomBytes(10).toString('hex'), forVersions: new Set(forVersions), current: snapshot, lastGood: undefined, seq: counter },
      });
    },
    touch(storeId, jobId) {
      const found = live(storeId);
      if (found?.entry.jobId === jobId) found.touchedAt = now();
    },
    clear(storeId, jobId) {
      if (held.get(storeId)?.entry.jobId === jobId) held.delete(storeId);
    },
    entry: (storeId) => live(storeId)?.entry,
    markRendered(storeId, snapshotId) {
      const found = live(storeId);
      if (found === undefined || found.entry.current.id !== snapshotId || found.entry.lastGood?.id === snapshotId) return;
      found.entry = { ...found.entry, lastGood: found.entry.current };
    },
  };
}
