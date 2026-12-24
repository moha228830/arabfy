// Where pictures are kept (spec 18.1): the disk by default, or an S3 bucket with all of its settings. A missing setting stops
// the program before it opens a port, and the message names the variable and never the secret.
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.ts';

const S3 = { MEDIA_BACKEND: 's3', S3_ENDPOINT: 'https://acct.r2.cloudflarestorage.com', S3_BUCKET: 'arabfy-media', S3_ACCESS_KEY_ID: 'key-id-1', S3_SECRET_ACCESS_KEY: 'secret-value-9f2' };

describe('MEDIA_BACKEND', () => {
  it('is the disk folder by default', () => {
    expect(loadConfig({}).media).toEqual({ backend: 'disk', dir: './var/media' });
    expect(loadConfig({ MEDIA_DIR: '/data/media', S3_BUCKET: 'ignored' }).media).toEqual({ backend: 'disk', dir: '/data/media' });
  });

  it('takes s3 with its endpoint, bucket and keys, region auto and the bucket in the host by default', () => {
    expect(loadConfig(S3).media).toEqual({
      backend: 's3',
      s3: { endpoint: 'https://acct.r2.cloudflarestorage.com', region: 'auto', bucket: 'arabfy-media', accessKeyId: 'key-id-1', secretAccessKey: 'secret-value-9f2', forcePathStyle: false },
    });
    expect(loadConfig({ ...S3, S3_FORCE_PATH_STYLE: 'true', S3_REGION: 'eu' }).media).toMatchObject({ s3: { region: 'eu', forcePathStyle: true } });
  });

  it('refuses s3 without a setting, naming it and never a value', () => {
    for (const name of ['S3_ENDPOINT', 'S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'] as const) {
      const env: Record<string, string> = { ...S3 };
      delete env[name];
      const failure = (): unknown => loadConfig(env);
      expect(failure).toThrow(new RegExp(`MEDIA_BACKEND=s3 needs .*${name}`, 'u'));
      expect(failure).not.toThrow(/secret-value-9f2|key-id-1/u);
    }
  });

  it('refuses a backend it does not know', () => {
    expect(() => loadConfig({ MEDIA_BACKEND: 'ftp' })).toThrow(/MEDIA_BACKEND/u);
  });
});
