// The Postgres side of the storefront (spec 11.3, 11.4): host to store, theme
// versions and their files, and the facts for the engine's head. The wiring
// (src/main.ts, later) takes the three together.
import type { Database } from '../../../../kernel/db/index.ts';
import type { HeadSource, RevisionSource, StoreDirectory, ThemeStore } from '../../application/storefront/index.ts';
import { createPostgresHeadSource } from './postgres-head-source.ts';
import { createPostgresRevisionSource } from './postgres-revision-source.ts';
import { createPostgresThemeStore, type PostgresThemeStoreOptions } from './postgres-theme-store.ts';
import { orUnavailable } from './unavailable.ts';

export interface StorefrontPorts {
  readonly stores: StoreDirectory;
  readonly themes: ThemeStore;
  readonly head: HeadSource;
  readonly revisions: RevisionSource;
}

export function createPostgresStorefrontPorts(db: Database, options: PostgresThemeStoreOptions = {}): StorefrontPorts {
  const themes = createPostgresThemeStore(db, options);
  const head = createPostgresHeadSource(db);
  const revisions = createPostgresRevisionSource(db);
  return {
    stores: { resolve: (subdomain) => orUnavailable(() => db.resolveStore(subdomain)) },
    themes: {
      publishedVersionId: (storeId) => orUnavailable(() => themes.publishedVersionId(storeId)),
      versionStatus: (storeId, versionId) => orUnavailable(() => themes.versionStatus(storeId, versionId)),
      files: (storeId, versionId) => orUnavailable(() => themes.files(storeId, versionId)),
      binary: (storeId, versionId, path) => orUnavailable(() => themes.binary(storeId, versionId, path)),
    },
    head: { load: (storeId, subject, headOptions) => orUnavailable(() => head.load(storeId, subject, headOptions)) },
    revisions: { read: (storeId) => orUnavailable(() => revisions.read(storeId)) },
  };
}

export { createSampleMedia } from './sample-media.ts';
export { createThemeFileCache } from './theme-file-cache.ts';
