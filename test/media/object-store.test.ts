// The file stores of pictures (SCL-6): the same expectations of the disk adapter (development) and of the
// S3 adapter on MinIO (production runs on R2). A write through one instance is read through a second one over
// the same place, which is what two program instances see; a file is handed out as a stream with its size;
// and erasing a store leaves no key of it and none of another store's missing.
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createStoreFileEraser } from '../../src/modules/admin/infra/store-file-eraser.ts';
import type { BlobStore, DerivativeStore } from '../../src/modules/media/application/ports.ts';
import { createMediaService } from '../../src/modules/media/application/service.ts';
import { createPostgresMedia } from '../../src/modules/media/infra/postgres-media.ts';
import { createSharpImages } from '../../src/modules/media/infra/sharp-images.ts';
import { createDiskBlobStore } from '../../src/modules/media/infra/disk-blob-store.ts';
import { createDiskDerivatives } from '../../src/modules/media/infra/disk-derivatives.ts';
import { createS3Client } from '../../src/modules/media/infra/s3-client.ts';
import { createS3BlobStore } from '../../src/modules/media/infra/s3-blob-store.ts';
import { createS3Derivatives } from '../../src/modules/media/infra/s3-derivatives.ts';
import { createTestBucket, type TestBucket } from '../support/object-store.ts';
import { png } from './images.ts';
import { createMediaRig } from './kit.ts';

const A = '0190a1b2-c3d4-7e5f-8a6b-7c8d9e0f1a2b';
const B = '0190a1b2-c3d4-7e5f-8a6b-000000000000';
const SHA = 'ab'.repeat(32);
const SHA2 = 'cd'.repeat(32);
const BYTES = new Uint8Array([1, 2, 3, 4, 5]);
const COPY = { storeId: A, sha256: SHA, width: 320, contentType: 'image/webp' } as const;

interface Place {
  /** A new pair of stores over the same place: another program instance. */
  open(): { readonly blobs: BlobStore; readonly derivatives: DerivativeStore };
  /** Every file kept, as a path-like name. */
  keys(): Promise<readonly string[]>;
  close(): Promise<void>;
}

async function walk(dir: string, prefix = ''): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) found.push(...(await walk(join(dir, entry.name), `${prefix}${entry.name}/`)));
    else found.push(`${prefix}${entry.name}`);
  }
  return found.toSorted();
}

async function diskPlace(): Promise<Place> {
  const root = await mkdtemp(join(tmpdir(), 'arabfy-places-'));
  return {
    open: () => ({ blobs: createDiskBlobStore(root), derivatives: createDiskDerivatives(join(root, 'derived')) }),
    keys: () => walk(root),
    close: () => rm(root, { recursive: true, force: true }),
  };
}

async function s3Place(): Promise<Place> {
  const bucket: TestBucket = await createTestBucket();
  return {
    open() {
      const target = { client: createS3Client(bucket.settings), bucket: bucket.settings.bucket };
      return { blobs: createS3BlobStore(target), derivatives: createS3Derivatives(target) };
    },
    keys: () => bucket.keys(),
    close: () => bucket.drop(),
  };
}

describe.each([
  ['disk', diskPlace],
  ['S3 on MinIO', s3Place],
])('the file stores on %s', (_name, makePlace) => {
  let place: Place;
  beforeAll(async () => {
    place = await makePlace();
  });
  afterAll(async () => {
    await place.close();
  });

  it('keeps bytes and gives them back, also to a second instance', async () => {
    const first = place.open();
    const second = place.open();
    expect(await second.blobs.get(`${A}/${SHA}`)).toBeUndefined();
    await first.blobs.put(`${A}/${SHA}`, BYTES);
    expect(Array.from((await second.blobs.get(`${A}/${SHA}`)) ?? [])).toEqual(Array.from(BYTES));
  });

  it('hands a file out as a stream that knows its size, and nothing for a key it does not hold', async () => {
    const { blobs } = place.open();
    const opened = await blobs.stream(`${A}/${SHA}`);
    expect(opened?.size).toBe(BYTES.byteLength);
    expect(opened?.stream).toBeInstanceOf(Readable);
    expect(Array.from(await buffer(opened?.stream ?? Readable.from([])))).toEqual(Array.from(BYTES));
    expect(await blobs.stream(`${A}/${SHA2}`)).toBeUndefined();
    expect(await blobs.get(`${A}/${SHA2}`)).toBeUndefined();
  });

  it('puts the same key twice as one file with the same bytes', async () => {
    const { blobs } = place.open();
    await blobs.put(`${A}/${SHA}`, BYTES);
    await blobs.put(`${A}/${SHA}`, BYTES);
    expect((await place.keys()).filter((k) => k.includes(SHA) && !k.includes('derived'))).toHaveLength(1);
  });

  it('deletes a file, and deleting what is not there is not an error', async () => {
    const { blobs } = place.open();
    await blobs.put(`${A}/${SHA2}`, BYTES);
    await blobs.delete(`${A}/${SHA2}`);
    await blobs.delete(`${A}/${SHA2}`);
    expect(await blobs.get(`${A}/${SHA2}`)).toBeUndefined();
  });

  it('refuses a key that is not a store id and a hash', async () => {
    const { blobs, derivatives } = place.open();
    for (const key of ['', '../x', `${A}/../${SHA}`, `${A}/${SHA}/extra`, `${A}/${SHA.toUpperCase()}`, SHA]) {
      await expect(blobs.put(key, BYTES), key).rejects.toThrow('media.blob_key_invalid');
      await expect(blobs.stream(key), key).rejects.toThrow('media.blob_key_invalid');
      await expect(blobs.delete(key), key).rejects.toThrow('media.blob_key_invalid');
    }
    await expect(blobs.deletePrefix('')).rejects.toThrow('media.blob_key_invalid');
    await expect(derivatives.deletePrefix('../x')).rejects.toThrow('media.derivative_key_invalid');
    await expect(derivatives.put({ ...COPY, width: 7 }, BYTES)).rejects.toThrow('media.derivative_key_invalid');
  });

  it('keeps a copy, streams it to a second instance, and discards the copies of one picture only', async () => {
    const first = place.open();
    const second = place.open();
    expect(await second.derivatives.stream(COPY)).toBeUndefined();
    await first.derivatives.put(COPY, BYTES);
    await first.derivatives.put({ ...COPY, width: 160, contentType: 'image/jpeg' }, BYTES);
    await first.derivatives.put({ ...COPY, sha256: SHA2 }, BYTES);
    const opened = await second.derivatives.stream(COPY);
    expect(opened?.size).toBe(BYTES.byteLength);
    expect(Array.from(await buffer(opened?.stream ?? Readable.from([])))).toEqual(Array.from(BYTES));
    await second.derivatives.discard(A, SHA);
    await second.derivatives.discard(A, SHA);
    expect(await first.derivatives.stream(COPY)).toBeUndefined();
    expect(await first.derivatives.stream({ ...COPY, width: 160, contentType: 'image/jpeg' })).toBeUndefined();
    const kept = await first.derivatives.stream({ ...COPY, sha256: SHA2 });
    expect(kept?.size).toBe(BYTES.byteLength);
    kept?.stream.destroy();
  });

  it('erasing a store leaves no key of it, touches no other store, and can be run again', async () => {
    const { blobs, derivatives } = place.open();
    for (const store of [A, B]) {
      await blobs.put(`${store}/${SHA}`, BYTES);
      await blobs.put(`${store}/${SHA2}`, BYTES);
      await derivatives.put({ ...COPY, storeId: store }, BYTES);
    }
    const eraser = createStoreFileEraser({ blobs, derivatives });
    await eraser.eraseStoreFiles(A);
    await eraser.eraseStoreFiles(A);
    const left = await place.keys();
    expect(left.filter((k) => k.includes(A))).toEqual([]);
    expect(left.filter((k) => k.includes(B))).toHaveLength(3);
    expect(await blobs.get(`${B}/${SHA}`)).toBeDefined();
    await expect(eraser.eraseStoreFiles('not-an-id')).rejects.toThrow();
  });
});

describe('the S3 adapter', () => {
  it('lists and deletes more than one page of keys of a store', async () => {
    const bucket = await createTestBucket();
    try {
      const target = { client: createS3Client(bucket.settings), bucket: bucket.settings.bucket };
      const blobs = createS3BlobStore(target);
      const many = Array.from({ length: 1005 }, (_, i) => `${A}/${i.toString(16).padStart(64, '0')}`);
      for (let at = 0; at < many.length; at += 50) await Promise.all(many.slice(at, at + 50).map((key) => blobs.put(key, new Uint8Array([1]))));
      expect(await bucket.keys()).toHaveLength(1005);
      await blobs.deletePrefix(A);
      expect(await bucket.keys()).toEqual([]);
    } finally {
      await bucket.drop();
    }
  });
});

describe('the media service over S3 storage', () => {
  it('opens on one instance a picture uploaded on another, as a stream with its size, and a resized copy likewise', async () => {
    const bucket = await createTestBucket();
    const instance = (): { readonly blobs: BlobStore; readonly derivatives: DerivativeStore } => {
      const target = { client: createS3Client(bucket.settings), bucket: bucket.settings.bucket };
      return { blobs: createS3BlobStore(target), derivatives: createS3Derivatives(target) };
    };
    const rig = await createMediaRig({ blobs: () => instance().blobs });
    try {
      const store = await rig.store('shared');
      const { media } = await rig.service.upload(store.actor, store.id, { bytes: png(640, 480), filename: 'a.png' });
      const other = createMediaService({ repository: createPostgresMedia(rig.td.db), clock: rig.clock, images: createSharpImages(), ...instance() });
      const whole = await other.open(store.id, media.id);
      expect(whole?.size).toBe(media.byteSize);
      expect(whole?.stream).toBeInstanceOf(Readable);
      expect((await buffer(whole?.stream ?? Readable.from([]))).byteLength).toBe(media.byteSize);
      const small = await other.open(store.id, media.id, { width: 160 });
      const smallBytes = await buffer(small?.stream ?? Readable.from([]));
      expect(smallBytes.byteLength).toBe(small?.size);
      expect(await bucket.keys(`derived/${store.id}/`)).toHaveLength(1);
      const again = await instance().derivatives.stream({ storeId: store.id, sha256: media.sha256, width: 160, contentType: 'image/png' });
      expect(again?.size).toBe(smallBytes.byteLength);
      again?.stream.destroy();
    } finally {
      await rig.close();
      await bucket.drop();
    }
  });
});
