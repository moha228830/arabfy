// The blob store on an S3 bucket (spec 18.1): every program instance reads what any other wrote, and a file
// is answered as a stream. A key `<store id>/<sha256>` is kept as `blobs/<store id>/<sha256>`, so the bucket
// can also hold the copies (s3-derivatives.ts) and each store's files are one prefix.
import { buffer } from 'node:stream/consumers';
import type { BlobStore } from '../application/ports.ts';
import { blobStoreId, parseBlobKey } from './object-keys.ts';
import type { S3Target } from './s3-client.ts';
import { deleteObject, deletePrefixed, putObject, streamObject } from './s3-objects.ts';

const objectKey = (key: string): string => {
  const { storeId, sha256 } = parseBlobKey(key);
  return `blobs/${storeId}/${sha256}`;
};

export function createS3BlobStore(target: S3Target): BlobStore {
  return {
    // The same key holds the same bytes, so a second put replaces a file with itself.
    async put(key, bytes) {
      await putObject(target, objectKey(key), bytes);
    },
    async get(key) {
      const opened = await streamObject(target, objectKey(key));
      return opened === undefined ? undefined : new Uint8Array(await buffer(opened.stream));
    },
    async stream(key) {
      return streamObject(target, objectKey(key));
    },
    async delete(key) {
      await deleteObject(target, objectKey(key));
    },
    async deletePrefix(storeId) {
      await deletePrefixed(target, `blobs/${blobStoreId(storeId)}/`);
    },
  };
}
