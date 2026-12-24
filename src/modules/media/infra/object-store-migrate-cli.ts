// Moves the files of existing pictures from a disk folder to the S3 bucket (spec 18.1, SCL-6), on the server with the
// program's own settings (MEDIA_BACKEND=s3 and the S3_* variables, the PG* variables and the role password):
//   node src/modules/media/infra/object-store-migrate-cli.ts --from <media folder>
// For every picture row whose file is not already in the bucket, the file is read from the folder, checked against the
// row (size and sha256), uploaded, and read back to check again. A file already in the bucket that passes the same
// check is left alone, so the command can be run again after a cut or a lost file and only does what is left. Copies of
// pictures are not moved: a missing copy is made again on its first request. Prints counts and nothing else: no key, no secret.
// This file builds modules' infrastructure into a program, so it is a composition root.
import { createHash } from 'node:crypto';
import { sql } from 'kysely';
import { loadConfig } from '../../../config.ts';
import { createMediaStorage } from '../../../compose/media-storage.ts';
import { createDatabase, type Database } from '../../../kernel/db/index.ts';
import type { BlobStore } from '../application/ports.ts';
import { createDiskBlobStore } from './disk-blob-store.ts';

export interface MigrationReport {
  /** Written to the bucket and read back whole. */
  readonly uploaded: number;
  /** Already in the bucket and passing the check. */
  readonly skipped: number;
  /** Not on the disk. */
  readonly missing: number;
  /** On the disk, but not the bytes the row describes: never uploaded. */
  readonly corrupt: number;
  /** The upload or the read back failed. */
  readonly failed: number;
}

interface Row {
  readonly store_id: string;
  readonly id: string;
  readonly storage_key: string;
  readonly sha256: string;
  readonly byte_size: number;
}

const PAGE = 200;

async function rowsAfter(db: Pick<Database, 'withPlatform'>, after: { readonly storeId: string; readonly id: string } | undefined): Promise<readonly Row[]> {
  const found = await db.withPlatform((tx) =>
    after === undefined
      ? sql<Row>`SELECT store_id, id, storage_key, sha256, byte_size FROM media_objects ORDER BY store_id, id LIMIT ${PAGE}`.execute(tx)
      : sql<Row>`SELECT store_id, id, storage_key, sha256, byte_size FROM media_objects WHERE (store_id, id) > (${after.storeId}::uuid, ${after.id}::uuid) ORDER BY store_id, id LIMIT ${PAGE}`.execute(tx),
  );
  return found.rows;
}

/** Whether the bucket holds exactly the bytes the row describes; the file is hashed as it flows, never held. */
async function holds(target: BlobStore, row: Row): Promise<boolean> {
  const opened = await target.stream(row.storage_key);
  if (opened === undefined) return false;
  if (opened.size !== row.byte_size) {
    opened.stream.destroy();
    return false;
  }
  const hash = createHash('sha256');
  for await (const chunk of opened.stream) if (Buffer.isBuffer(chunk)) hash.update(chunk);
  return hash.digest('hex') === row.sha256;
}

async function moveOne(source: BlobStore, target: BlobStore, row: Row): Promise<keyof MigrationReport> {
  try {
    if (await holds(target, row)) return 'skipped';
    const bytes = await source.get(row.storage_key);
    if (bytes === undefined) return 'missing';
    if (bytes.byteLength !== row.byte_size || createHash('sha256').update(bytes).digest('hex') !== row.sha256) return 'corrupt';
    await target.put(row.storage_key, bytes);
    return (await holds(target, row)) ? 'uploaded' : 'failed';
  } catch {
    return 'failed';
  }
}

export async function migrateMedia(input: { readonly db: Pick<Database, 'withPlatform'>; readonly source: BlobStore; readonly target: BlobStore }): Promise<MigrationReport> {
  const count = { uploaded: 0, skipped: 0, missing: 0, corrupt: 0, failed: 0 };
  let after: { readonly storeId: string; readonly id: string } | undefined;
  for (let page = await rowsAfter(input.db, after); page.length > 0; page = await rowsAfter(input.db, after)) {
    for (const row of page) count[await moveOne(input.source, input.target, row)] += 1;
    const last = page.at(-1);
    after = last === undefined ? undefined : { storeId: last.store_id, id: last.id };
  }
  return count;
}

if (process.argv[1] !== undefined && import.meta.url.endsWith(process.argv[1].replaceAll('\\', '/').split('/').slice(-1)[0] ?? '')) {
  const args = process.argv.slice(2).filter((a) => a !== '--');
  const at = args.indexOf('--from');
  const from = at === -1 ? undefined : args[at + 1];
  const config = loadConfig(process.env);
  if (from === undefined || from.startsWith('--') || config.media.backend !== 's3') {
    process.stderr.write('usage: MEDIA_BACKEND=s3 S3_*=... node src/modules/media/infra/object-store-migrate-cli.ts --from <media folder>\n');
    process.exit(2);
  }
  const db = createDatabase();
  try {
    const report = await migrateMedia({ db, source: createDiskBlobStore(from), target: createMediaStorage(config.media).blobs });
    process.stdout.write(`uploaded=${String(report.uploaded)} skipped=${String(report.skipped)} missing=${String(report.missing)} corrupt=${String(report.corrupt)} failed=${String(report.failed)}\n`);
    process.exitCode = report.missing + report.corrupt + report.failed === 0 ? 0 : 1;
  } finally {
    await db.close();
  }
}
