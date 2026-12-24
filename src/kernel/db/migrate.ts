// The migration runner. Applies db/migrations/NNNN_name.sql in order, each file
// in its own transaction, as arabfy_migrator. Applied files are recorded with a
// checksum; an applied file that was edited, or a new file that sorts before an
// applied one, stops the run. Files must not contain BEGIN or COMMIT.
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { AppError } from '../errors.ts';
import { directConnectionConfig, type DatabaseConfig } from './config.ts';

export const defaultMigrationsDir = fileURLToPath(new URL('../../../db/migrations', import.meta.url));

export interface MigrateOptions {
  readonly dir?: string;
  readonly log?: (message: string) => void;
}

const fileName = /^\d{4}_[a-z0-9_]+\.sql$/;
// No file waits longer than this for a lock (spec 18.1, SCL-14): the runner sets it, so no file can forget it.
export const MIGRATION_LOCK_WAIT_MS = 3000;
// Arbitrary constant: one runner at a time per database.
const lockKey = 727002;

function checksumOf(text: string): string {
  // Line endings must not change the checksum (a Windows checkout is CRLF).
  return createHash('sha256').update(text.replaceAll('\r\n', '\n')).digest('hex');
}

function failure(code: string, file: string): AppError {
  return new AppError('internal', code, { details: { file } });
}

/** Applies what is pending on an open arabfy_migrator connection; returns the names applied. */
export async function migrate(client: pg.Client, options: MigrateOptions = {}): Promise<string[]> {
  const dir = options.dir ?? defaultMigrationsDir;
  const log = options.log ?? (() => undefined);
  const files = (await readdir(dir)).filter((f) => fileName.test(f)).toSorted();

  await client.query('SELECT pg_advisory_lock($1)', [lockKey]);
  try {
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name text PRIMARY KEY,
      checksum text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);
    const done = await client.query<{ name: string; checksum: string }>('SELECT name, checksum FROM schema_migrations');
    const applied = new Map(done.rows.map((r) => [r.name, r.checksum]));

    for (const name of applied.keys()) {
      if (!files.includes(name)) throw failure('migrate.applied_file_missing', name);
    }

    // A pending file that sorts before an applied one would have run out of order.
    const lastApplied = files.findLastIndex((f) => applied.has(f));
    const early = files.find((f, i) => i < lastApplied && !applied.has(f));
    if (early !== undefined) throw failure('migrate.out_of_order', early);

    const newlyApplied: string[] = [];
    for (const name of files) {
      const text = await readFile(`${dir}/${name}`, 'utf8');
      const checksum = checksumOf(text);
      const recorded = applied.get(name);
      if (recorded !== undefined) {
        if (recorded !== checksum) throw failure('migrate.applied_file_edited', name);
        continue;
      }
      await client.query('BEGIN');
      try {
        await client.query("SELECT set_config('lock_timeout', $1, true)", [String(MIGRATION_LOCK_WAIT_MS)]);
        await client.query(text);
        await client.query('INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)', [name, checksum]);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw new AppError('internal', 'migrate.failed', { details: { file: name }, cause: error });
      }
      log(`applied ${name}`);
      newlyApplied.push(name);
    }
    return newlyApplied;
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [lockKey]);
  }
}

/** Connects as arabfy_migrator, applies what is pending, disconnects. */
export async function runMigrations(config: DatabaseConfig = {}, options: MigrateOptions = {}): Promise<string[]> {
  const client = new pg.Client(directConnectionConfig('arabfy_migrator', config));
  await client.connect();
  try {
    return await migrate(client, options);
  } finally {
    await client.end();
  }
}
