// The blob store on a local directory (spec 4.1: a file store behind a port), for development: deployed
// programs share an S3 bucket instead (s3-blob-store.ts). A key is exactly `<store id>/<sha256>` (object-keys.ts);
// the file lives at <root>/<store id>/<sha256> and is never opened through a link.
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { BlobStore } from '../application/ports.ts';
import { readStream, readWhole, writeAtomically } from './disk-files.ts';
import { blobStoreId, parseBlobKey } from './object-keys.ts';

export function createDiskBlobStore(root: string): BlobStore {
  const fileOf = (key: string): string => {
    const { storeId, sha256 } = parseBlobKey(key);
    return join(root, storeId, sha256);
  };
  return {
    async put(key, bytes) {
      await writeAtomically(fileOf(key), bytes, { sync: true });
    },
    async get(key) {
      return readWhole(fileOf(key));
    },
    async stream(key) {
      return readStream(fileOf(key));
    },
    // rm on a link removes the link, not what it points at.
    async delete(key) {
      await rm(fileOf(key), { force: true });
    },
    async deletePrefix(storeId) {
      await rm(join(root, blobStoreId(storeId)), { recursive: true, force: true });
    },
  };
}
