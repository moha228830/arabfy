// A bounded memory of theme binaries (images, fonts) by version and path. A version never changes, so what was
// read once stays true; the bound is bytes, and the file used longest ago goes first. Two requests for a file
// that is not here yet share one read. A file that is missing, or whose read failed, is not remembered.
export interface ThemeBinaryCache {
  get(storeId: string, versionId: string, path: string): Promise<Uint8Array | undefined>;
  /** Bytes held now. */
  bytes(): number;
}

export type ThemeBinaryLoader = (storeId: string, versionId: string, path: string) => Promise<Uint8Array | undefined>;

export function createThemeBinaryCache(load: ThemeBinaryLoader, options: { readonly maxBytes: number }): ThemeBinaryCache {
  const kept = new Map<string, Uint8Array>();
  const reading = new Map<string, Promise<Uint8Array | undefined>>();
  let held = 0;

  function remember(key: string, bytes: Uint8Array): void {
    if (bytes.byteLength > options.maxBytes) return;
    kept.set(key, bytes);
    held += bytes.byteLength;
    for (const [oldest, entry] of kept) {
      if (held <= options.maxBytes || oldest === key) break;
      kept.delete(oldest);
      held -= entry.byteLength;
    }
  }

  return {
    get(storeId, versionId, path) {
      const key = `${storeId}/${versionId}/${path}`;
      const hit = kept.get(key);
      if (hit !== undefined) {
        // Newest use goes last, so the oldest is always first in line to leave.
        kept.delete(key);
        kept.set(key, hit);
        return Promise.resolve(hit);
      }
      const pending = reading.get(key);
      if (pending !== undefined) return pending;
      const started = load(storeId, versionId, path)
        .then((bytes) => {
          if (bytes !== undefined) remember(key, bytes);
          return bytes;
        })
        .finally(() => reading.delete(key));
      reading.set(key, started);
      return started;
    },
    bytes: () => held,
  };
}
