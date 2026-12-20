// The storefront's page cache (spec 11.6): rendered pages in this process's
// memory, bounded by bytes, the oldest evicted first. A key names the store,
// its revision, the theme version, the host, the path, the language and the
// query parameters a theme may see, so a page is only ever reused for the very
// request that produced it. The revision comes from the database in the same
// read as the page's facts (HeadSource), and moves with every change to a page
// (migration 0018): a changed price is a new key, and the old entry is never
// asked for again, only evicted.
import type { Locale } from '../../domain/contract.ts';
import type { PageCache, PageResponse } from './types.ts';

export interface PageCacheOptions {
  /** The most bytes of pages (and keys) kept at once. */
  readonly maxBytes: number;
}

export interface PageKeyParts {
  readonly storeId: string;
  readonly revision: number;
  readonly versionId: string;
  readonly subdomain: string;
  readonly locale: Locale;
  readonly path: string;
  /** The allowed parameters, cleaned, keys in sorted order (routes.ts `cleanQuery`). */
  readonly query: Readonly<Record<string, string>>;
}

/** What a stored page costs besides its text: the object, its fields and the map entry. */
const ENTRY_OVERHEAD_BYTES = 512;

/** One string per request that may share a page. JSON keeps every part apart, whatever characters a path holds. */
export function pageCacheKey(parts: PageKeyParts): string {
  const query = Object.entries(parts.query).toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return JSON.stringify([parts.storeId, parts.revision, parts.versionId, parts.subdomain, parts.locale, parts.path, query]);
}

export function createPageCache(options: PageCacheOptions): PageCache {
  // A Map iterates in insertion order, so the first key is the oldest entry.
  const entries = new Map<string, { readonly page: PageResponse; readonly bytes: number }>();
  let used = 0;

  function drop(key: string): void {
    const entry = entries.get(key);
    if (entry === undefined) return;
    entries.delete(key);
    used -= entry.bytes;
  }

  return {
    get: (key) => entries.get(key)?.page,
    set(key, page) {
      const bytes = Buffer.byteLength(page.html, 'utf8') + Buffer.byteLength(key, 'utf8') + ENTRY_OVERHEAD_BYTES;
      // A page that alone does not fit would only push everything else out.
      if (bytes > options.maxBytes) return;
      drop(key);
      for (const oldest of entries.keys()) {
        if (used + bytes <= options.maxBytes) break;
        drop(oldest);
      }
      entries.set(key, { page, bytes });
      used += bytes;
    },
  };
}
