// A media service on a real database and a real directory: what the media tests
// stand on. Every test gets its own database and its own temporary folder.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OWNER_SCOPES, type Actor, type Scope } from '../../src/kernel/actor.ts';
import { createFixedClock, type FixedClock } from '../../src/kernel/clock.ts';
import type { UrlConfig } from '../../src/kernel/http/urls.ts';
import { createMediaService, type MediaService } from '../../src/modules/media/application/service.ts';
import type { BlobStore, ImageProcessor } from '../../src/modules/media/application/ports.ts';
import { createDiskBlobStore } from '../../src/modules/media/infra/disk-blob-store.ts';
import { createDiskDerivatives } from '../../src/modules/media/infra/disk-derivatives.ts';
import { createSharpImages } from '../../src/modules/media/infra/sharp-images.ts';
import { createPostgresMedia } from '../../src/modules/media/infra/postgres-media.ts';
import { insertStore } from '../support/tenant-tables.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';

export const URLS: UrlConfig = { scheme: 'https', platformDomain: 'arabfy.test', storesDomain: 'stores.test' };

export interface MediaRig {
  readonly td: TestDatabase;
  readonly clock: FixedClock;
  readonly dir: string;
  /** Where the resized copies are kept: apart from `dir`, which holds only stores' files. */
  readonly derivedDir: string;
  readonly blobs: BlobStore;
  readonly service: MediaService;
  /** A new store, and an actor holding `scopes` (all of them by default) in it. */
  store(subdomain: string, scopes?: Iterable<Scope>): Promise<{ readonly id: string; readonly actor: Actor }>;
  close(): Promise<void>;
}

export async function createMediaRig(options: { readonly blobs?: (inner: BlobStore) => BlobStore; readonly images?: (inner: ImageProcessor) => ImageProcessor } = {}): Promise<MediaRig> {
  const td = await createTestDatabase();
  const clock = createFixedClock('2027-02-01T10:00:00.000Z');
  const dir = await mkdtemp(join(tmpdir(), 'arabfy-media-'));
  const derivedDir = await mkdtemp(join(tmpdir(), 'arabfy-derived-'));
  const disk = createDiskBlobStore(dir);
  const blobs = options.blobs?.(disk) ?? disk;
  const sharpImages = createSharpImages();
  const images = options.images?.(sharpImages) ?? sharpImages;
  const service = createMediaService({ repository: createPostgresMedia(td.db), blobs, images, derivatives: createDiskDerivatives(derivedDir), clock });
  return {
    td,
    clock,
    dir,
    derivedDir,
    blobs,
    service,
    async store(subdomain, scopes = OWNER_SCOPES) {
      const id = await insertStore(td, subdomain);
      return { id, actor: { kind: 'owner', id: '11111111-1111-4111-8111-111111111111', storeId: id, scopes: new Set(scopes) } };
    },
    async close() {
      await td.drop();
      await rm(dir, { recursive: true, force: true });
      await rm(derivedDir, { recursive: true, force: true });
    },
  };
}
