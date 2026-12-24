// The copies of pictures on a local directory, for development, next to the blob store's. A copy lives at
// <root>/<store id>/<sha256 of the original>/<width>.<ext> (names from object-keys.ts), so the copies of one
// picture are one folder and deleting them is one call.
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { DerivativeStore } from '../application/ports.ts';
import { readStream, writeAtomically } from './disk-files.ts';
import { derivativeFolder, derivativeName, derivativeStoreId } from './object-keys.ts';

export function createDiskDerivatives(root: string): DerivativeStore {
  return {
    async put(key, bytes) {
      await writeAtomically(join(root, derivativeName(key)), bytes, { sync: false });
    },
    async stream(key) {
      return readStream(join(root, derivativeName(key)));
    },
    async discard(storeId, sha256) {
      await rm(join(root, derivativeFolder(storeId, sha256)), { recursive: true, force: true });
    },
    async deletePrefix(storeId) {
      await rm(join(root, derivativeStoreId(storeId)), { recursive: true, force: true });
    },
  };
}
