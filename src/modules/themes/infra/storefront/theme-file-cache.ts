// A bounded memory of theme files by version (spec 11.4: a version never
// changes, so what was read once stays true). The bound is bytes of file text;
// when it is passed the version used longest ago goes first. Two requests for
// a version that is not here yet share one read. A version that is missing, or
// whose read failed, is not remembered: it may appear, or the database may
// come back.
import type { ThemeSource } from '../../domain/render-types.ts';

export interface ThemeFileCacheOptions {
  readonly maxBytes: number;
}

export interface ThemeFileCache {
  get(storeId: string, versionId: string): Promise<ThemeSource | undefined>;
  /** Bytes of file text held now. */
  bytes(): number;
}

export type ThemeFileLoader = (storeId: string, versionId: string) => Promise<ThemeSource | undefined>;

function sizeOf(files: ThemeSource): number {
  let size = 0;
  for (const [path, content] of Object.entries(files)) size += path.length + Buffer.byteLength(content, 'utf8');
  return size;
}

export function createThemeFileCache(load: ThemeFileLoader, options: ThemeFileCacheOptions): ThemeFileCache {
  const kept = new Map<string, { readonly files: ThemeSource; readonly size: number }>();
  const reading = new Map<string, Promise<ThemeSource | undefined>>();
  let held = 0;

  function remember(key: string, files: ThemeSource): void {
    const size = sizeOf(files);
    if (size > options.maxBytes) return;
    kept.set(key, { files, size });
    held += size;
    for (const [oldest, entry] of kept) {
      if (held <= options.maxBytes || oldest === key) break;
      kept.delete(oldest);
      held -= entry.size;
    }
  }

  async function read(key: string, storeId: string, versionId: string): Promise<ThemeSource | undefined> {
    const files = await load(storeId, versionId);
    if (files !== undefined) remember(key, files);
    return files;
  }

  return {
    get(storeId, versionId) {
      const key = `${storeId}/${versionId}`;
      const hit = kept.get(key);
      if (hit !== undefined) {
        // Newest use goes last, so the oldest is always first in line to leave.
        kept.delete(key);
        kept.set(key, hit);
        return Promise.resolve(hit.files);
      }
      const pending = reading.get(key);
      if (pending !== undefined) return pending;
      const started = read(key, storeId, versionId).finally(() => reading.delete(key));
      reading.set(key, started);
      return started;
    },
    bytes: () => held,
  };
}
