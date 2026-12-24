// Moving the files of existing pictures from the disk to S3 storage (SCL-6): each row's file is uploaded when its
// key is absent, its size and hash are checked after the upload, a second run finds nothing to do, and a run that
// was cut short, or met a lost or damaged file, is finished by the next one.
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BlobStore } from '../../src/modules/media/application/ports.ts';
import { migrateMedia } from '../../src/modules/media/infra/object-store-migrate-cli.ts';
import { createS3BlobStore } from '../../src/modules/media/infra/s3-blob-store.ts';
import { createS3Client } from '../../src/modules/media/infra/s3-client.ts';
import { createTestBucket, type TestBucket } from '../support/object-store.ts';
import { createMediaRig, type MediaRig } from './kit.ts';
import * as f from './images.ts';

let rig: MediaRig;
let bucket: TestBucket;
let target: BlobStore;
const keys: string[] = [];
const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

beforeAll(async () => {
  rig = await createMediaRig();
  bucket = await createTestBucket();
  target = createS3BlobStore({ client: createS3Client(bucket.settings), bucket: bucket.settings.bucket });
  for (const [name, sizes] of [
    ['one', [[40, 20], [41, 20]]],
    ['two', [[42, 20]]],
  ] as const) {
    const store = await rig.store(name);
    for (const [width, height] of sizes) {
      const { media } = await rig.service.upload(store.actor, store.id, { bytes: f.png(width, height), filename: 'a.png' });
      keys.push(media.storageKey);
    }
  }
});
afterAll(async () => {
  await bucket.drop();
  await rig.close();
});

const run = (to: BlobStore = target) => migrateMedia({ db: rig.td.db, source: rig.blobs, target: to });

describe('moving the files to S3 storage', () => {
  it('uploads every file, and finds nothing to do the second time', async () => {
    expect(await run()).toEqual({ uploaded: 3, skipped: 0, missing: 0, corrupt: 0, failed: 0 });
    expect(await bucket.keys()).toHaveLength(3);
    for (const key of keys) expect(sha((await target.get(key)) ?? new Uint8Array())).toBe(key.split('/')[1]);
    expect(await run()).toEqual({ uploaded: 0, skipped: 3, missing: 0, corrupt: 0, failed: 0 });
  });

  it('puts back only the file that was lost, and replaces one that was damaged', async () => {
    await target.delete(keys[0] ?? '');
    await target.put(keys[1] ?? '', new Uint8Array([9, 9, 9]));
    expect(await run()).toEqual({ uploaded: 2, skipped: 1, missing: 0, corrupt: 0, failed: 0 });
    expect(await run()).toMatchObject({ uploaded: 0, skipped: 3 });
  });

  it('counts a file that is not on the disk, and one whose bytes are not what the row says, and moves the others', async () => {
    await target.delete(keys[0] ?? '');
    await target.delete(keys[1] ?? '');
    await rig.blobs.delete(keys[0] ?? '');
    await rig.blobs.put(keys[1] ?? '', new Uint8Array([1, 2, 3]));
    expect(await run()).toEqual({ uploaded: 0, skipped: 1, missing: 1, corrupt: 1, failed: 0 });
    expect(await bucket.keys()).toHaveLength(1);
  });

  it('counts an upload that does not read back whole as failed, never as moved', async () => {
    const truncating: BlobStore = {
      ...target,
      stream: async (key) => {
        const opened = await target.stream(key);
        return opened === undefined ? undefined : { size: opened.size - 1, stream: Readable.from([Buffer.from([0])]) };
      },
    };
    const report = await run(truncating);
    expect(report.uploaded).toBe(0);
    expect(report.failed).toBe(1);
  });
});
