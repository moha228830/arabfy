// What both S3 adapters do with a key: write, read as a stream, remove one, and remove everything under a prefix.
import { DeleteObjectCommand, DeleteObjectsCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand } from '@aws-sdk/client-s3';
import { Readable } from 'node:stream';
import type { StoredStream } from '../application/ports.ts';
import type { S3Target } from './s3-client.ts';

const NOT_FOUND: ReadonlySet<string> = new Set(['NoSuchKey', 'NotFound']);
const isNotFound = (error: unknown): boolean => error instanceof Error && NOT_FOUND.has(error.name);

export async function putObject({ client, bucket }: S3Target, key: string, bytes: Uint8Array): Promise<void> {
  await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: bytes }));
}

export async function streamObject({ client, bucket }: S3Target, key: string): Promise<StoredStream | undefined> {
  try {
    const { Body, ContentLength } = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    if (!(Body instanceof Readable) || ContentLength === undefined) throw new Error('the object store answered a file without a stream or a size');
    return { stream: Body, size: ContentLength };
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw error;
  }
}

export async function deleteObject({ client, bucket }: S3Target, key: string): Promise<void> {
  await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
}

/** Every key that starts with `prefix` (which ends with a slash), a page of 1000 at a time. */
export async function deletePrefixed({ client, bucket }: S3Target, prefix: string): Promise<void> {
  let token: string | undefined;
  do {
    const page = await client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }));
    const keys = (page.Contents ?? []).flatMap((object) => (object.Key === undefined ? [] : [{ Key: object.Key }]));
    if (keys.length > 0) {
      const done = await client.send(new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: keys, Quiet: true } }));
      if (done.Errors !== undefined && done.Errors.length > 0) throw new Error(`the object store did not delete ${String(done.Errors.length)} files`);
    }
    token = page.NextContinuationToken;
  } while (token !== undefined);
}
