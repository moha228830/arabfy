// The file stores of pictures, chosen by MEDIA_BACKEND: the program and the retention job build the same pair, so
// what one writes the other erases (spec 18.1).
import { join } from 'node:path';
import type { MediaConfig } from '../config.ts';
import type { BlobStore, DerivativeStore } from '../modules/media/application/ports.ts';
import { createDiskBlobStore } from '../modules/media/infra/disk-blob-store.ts';
import { createDiskDerivatives } from '../modules/media/infra/disk-derivatives.ts';
import { createS3BlobStore } from '../modules/media/infra/s3-blob-store.ts';
import { createS3Client } from '../modules/media/infra/s3-client.ts';
import { createS3Derivatives } from '../modules/media/infra/s3-derivatives.ts';

export interface MediaStorage {
  readonly blobs: BlobStore;
  readonly derivatives: DerivativeStore;
}

export function createMediaStorage(media: MediaConfig): MediaStorage {
  if (media.backend === 'disk') return { blobs: createDiskBlobStore(media.dir), derivatives: createDiskDerivatives(join(media.dir, 'derived')) };
  const target = { client: createS3Client(media.s3), bucket: media.s3.bucket };
  return { blobs: createS3BlobStore(target), derivatives: createS3Derivatives(target) };
}
