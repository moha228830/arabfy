// ThemeStore on Postgres through withStore (spec 11.4): the store's published
// version, a version's status, and a version's text files. The files go through
// the bounded cache, since a version never changes.
import { sql } from 'kysely';
import type { Database } from '../../../../kernel/db/index.ts';
import { LIMITS } from '../../domain/contract.ts';
import { VERSION_STATUSES, type VersionStatus } from '../../application/publish-ports.ts';
import type { ThemeStore } from '../../application/storefront/index.ts';
import { createThemeBinaryCache } from './theme-binary-cache.ts';
import { createThemeFileCache } from './theme-file-cache.ts';

/** About two dozen full themes: files are at most 30 MB a theme, and a render needs one at a time. */
export const DEFAULT_THEME_CACHE_BYTES = 64 * 1024 * 1024;

function toStatus(value: string): VersionStatus | undefined {
  return VERSION_STATUSES.find((status) => status === value);
}

/** Pictures and fonts are read one at a time; this many bytes of them stay in memory. */
export const DEFAULT_BINARY_CACHE_BYTES = 32 * 1024 * 1024;

export interface PostgresThemeStoreOptions {
  readonly cacheBytes?: number;
  readonly binaryCacheBytes?: number;
}

export function createPostgresThemeStore(db: Database, options: PostgresThemeStoreOptions = {}): ThemeStore {
  const cache = createThemeFileCache(
    (storeId, versionId) =>
      db.withStore(storeId, async (tx) => {
        const exists = await sql<{ id: string }>`
          SELECT id FROM theme_versions WHERE store_id = ${storeId} AND id = ${versionId}`.execute(tx);
        if (exists.rows.length === 0) return undefined;
        const rows = await sql<{ path: string; content: string }>`
          SELECT path, content FROM theme_files WHERE store_id = ${storeId} AND version_id = ${versionId}
          LIMIT ${LIMITS.fileCount + 1}`.execute(tx);
        const files: Record<string, string> = {};
        for (const row of rows.rows) files[row.path] = row.content;
        return files;
      }),
    { maxBytes: options.cacheBytes ?? DEFAULT_THEME_CACHE_BYTES },
  );

  const binaries = createThemeBinaryCache(
    (storeId, versionId, path) =>
      db.withStore(storeId, async (tx) => {
        const r = await sql<{ content: Buffer }>`
          SELECT content FROM theme_binaries WHERE store_id = ${storeId} AND version_id = ${versionId} AND path = ${path}`.execute(tx);
        const row = r.rows[0];
        return row === undefined ? undefined : new Uint8Array(row.content);
      }),
    { maxBytes: options.binaryCacheBytes ?? DEFAULT_BINARY_CACHE_BYTES },
  );

  return {
    publishedVersionId: (storeId) =>
      db.withStore(storeId, async (tx) => {
        const r = await sql<{ id: string }>`
          SELECT id FROM theme_versions WHERE store_id = ${storeId} AND status = 'published'`.execute(tx);
        return r.rows[0]?.id;
      }),

    versionStatus: (storeId, versionId) =>
      db.withStore(storeId, async (tx) => {
        const r = await sql<{ status: string }>`
          SELECT status FROM theme_versions WHERE store_id = ${storeId} AND id = ${versionId}`.execute(tx);
        const row = r.rows[0];
        return row === undefined ? undefined : toStatus(row.status);
      }),

    files: (storeId, versionId) => cache.get(storeId, versionId),

    binary: (storeId, versionId, path) => binaries.get(storeId, versionId, path),
  };
}
