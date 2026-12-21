// Pictures the merchant has uploaded in the editor and not saved yet (spec 13.4). A picture is checked on the
// way in (domain/editor/image.ts) and waits here, by store, until a save names it; then it travels with the new
// version. Memory only, bounded in count, bytes and time: an upload nobody saves is forgotten, never a leak.
import type { Clock } from '../../../../kernel/clock.ts';
import type { ThemeBinaries } from '../../domain/theme-binaries.ts';

export interface StagedImage {
  readonly path: string;
  readonly bytes: Uint8Array;
}

export interface UploadStage {
  put(storeId: string, image: StagedImage): void;
  /** The staged paths of a store. */
  paths(storeId: string): ReadonlySet<string>;
  /** The bytes of the named staged paths (the ones not staged are left out). */
  take(storeId: string, paths: readonly string[]): ThemeBinaries;
}

export interface UploadStageOptions {
  readonly clock: Clock;
  readonly ttlMs?: number;
  readonly perStore?: number;
  readonly bytesPerStore?: number;
}

interface Held {
  readonly image: StagedImage;
  readonly at: number;
}

export function createUploadStage(options: UploadStageOptions): UploadStage {
  const ttl = options.ttlMs ?? 2 * 60 * 60 * 1000;
  const perStore = options.perStore ?? 30;
  const bytesPerStore = options.bytesPerStore ?? 24 * 1024 * 1024;
  const stores = new Map<string, Map<string, Held>>();

  function live(storeId: string): Map<string, Held> {
    const now = options.clock.now().getTime();
    const held = stores.get(storeId) ?? new Map<string, Held>();
    for (const [path, entry] of held) if (now - entry.at > ttl) held.delete(path);
    if (held.size === 0) stores.delete(storeId);
    else stores.set(storeId, held);
    return held;
  }

  return {
    put(storeId, image) {
      const held = live(storeId);
      held.delete(image.path);
      held.set(image.path, { image, at: options.clock.now().getTime() });
      // The oldest go first when a store is over what it may hold.
      let bytes = [...held.values()].reduce((sum, e) => sum + e.image.bytes.length, 0);
      for (const [path, entry] of held) {
        if (held.size <= perStore && bytes <= bytesPerStore) break;
        held.delete(path);
        bytes -= entry.image.bytes.length;
      }
      stores.set(storeId, held);
    },
    paths: (storeId) => new Set(live(storeId).keys()),
    take(storeId, paths) {
      const held = live(storeId);
      const out: Record<string, Uint8Array> = {};
      for (const path of paths) {
        const entry = held.get(path);
        if (entry !== undefined) out[path] = entry.image.bytes;
      }
      return out;
    },
  };
}
