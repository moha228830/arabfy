// A bucket on the S3-compatible service of docker-compose.yml (MinIO) for one test file, and the
// listing of what is in it. Each file makes a bucket of its own, so files never see each other's keys.
import { randomBytes } from 'node:crypto';
import { CreateBucketCommand, DeleteBucketCommand, DeleteObjectsCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import type { S3Settings } from '../../src/modules/media/application/ports.ts';
import { createS3Client } from '../../src/modules/media/infra/s3-client.ts';

export interface TestBucket {
  readonly settings: S3Settings;
  /** Every key in the bucket, sorted, optionally under a prefix. */
  keys(prefix?: string): Promise<readonly string[]>;
  drop(): Promise<void>;
}

export async function createTestBucket(): Promise<TestBucket> {
  const settings: S3Settings = {
    endpoint: process.env['S3_TEST_ENDPOINT'] ?? 'http://minio:9000',
    region: 'auto',
    bucket: `arabfy-t-${randomBytes(6).toString('hex')}`,
    accessKeyId: 'arabfy',
    secretAccessKey: 'arabfy-dev-secret',
    forcePathStyle: true,
  };
  const client = createS3Client(settings);
  await client.send(new CreateBucketCommand({ Bucket: settings.bucket }));
  const keys = async (prefix?: string): Promise<readonly string[]> => {
    const found: string[] = [];
    let token: string | undefined;
    do {
      const page = await client.send(new ListObjectsV2Command({ Bucket: settings.bucket, ContinuationToken: token, ...(prefix === undefined ? {} : { Prefix: prefix }) }));
      found.push(...(page.Contents ?? []).flatMap((o) => (o.Key === undefined ? [] : [o.Key])));
      token = page.NextContinuationToken;
    } while (token !== undefined);
    return found.toSorted();
  };
  return {
    settings,
    keys,
    async drop() {
      const left = await keys();
      if (left.length > 0) await client.send(new DeleteObjectsCommand({ Bucket: settings.bucket, Delete: { Objects: left.map((Key) => ({ Key })) } }));
      await client.send(new DeleteBucketCommand({ Bucket: settings.bucket }));
      client.destroy();
    },
  };
}
