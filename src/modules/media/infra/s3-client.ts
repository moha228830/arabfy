// The S3 connection of the media stores: Cloudflare R2 in production, MinIO in development and tests.
import { S3Client } from '@aws-sdk/client-s3';
import type { S3Settings } from '../application/ports.ts';

/** A client and the bucket it is used with: what the S3 adapters are built from. */
export interface S3Target {
  readonly client: S3Client;
  readonly bucket: string;
}

export function createS3Client(settings: S3Settings): S3Client {
  return new S3Client({
    endpoint: settings.endpoint,
    region: settings.region,
    forcePathStyle: settings.forcePathStyle,
    credentials: { accessKeyId: settings.accessKeyId, secretAccessKey: settings.secretAccessKey },
    // R2 and MinIO answer a request without the optional checksums newer SDKs add on their own.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
}
