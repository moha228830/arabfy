// The copies of pictures on an S3 bucket, as `derived/<store id>/<sha256>/<width>.<ext>` (names from
// object-keys.ts): the copies of one picture share a prefix, so discarding them is one listing.
import type { DerivativeStore } from '../application/ports.ts';
import { derivativeFolder, derivativeName, derivativeStoreId } from './object-keys.ts';
import type { S3Target } from './s3-client.ts';
import { deletePrefixed, putObject, streamObject } from './s3-objects.ts';

export function createS3Derivatives(target: S3Target): DerivativeStore {
  return {
    async put(key, bytes) {
      await putObject(target, `derived/${derivativeName(key)}`, bytes);
    },
    async stream(key) {
      return streamObject(target, `derived/${derivativeName(key)}`);
    },
    async discard(storeId, sha256) {
      await deletePrefixed(target, `derived/${derivativeFolder(storeId, sha256)}/`);
    },
    async deletePrefix(storeId) {
      await deletePrefixed(target, `derived/${derivativeStoreId(storeId)}/`);
    },
  };
}
