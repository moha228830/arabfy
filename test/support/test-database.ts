// One fresh database per test file, cloned from the template that globalSetup
// built. `db` is the kernel handle under test; `rawPool` gives a plain pg pool
// for a chosen role so a test can behave like a careless caller.
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { inject } from 'vitest';
import { adminPool, cloneDatabase, dropDatabase } from './admin.ts';
import { connectionConfig } from '../../src/kernel/db/config.ts';
import { createDatabase, type Database } from '../../src/kernel/db/index.ts';
import type { DbRole } from '../../src/kernel/db/roles.ts';

export interface TestDatabase {
  readonly name: string;
  /** The kernel handle: withStore / withPlatform / resolveStore. */
  readonly db: Database;
  /** Superuser pool: seeding and inspection. It bypasses RLS. */
  readonly admin: pg.Pool;
  /** Run DDL as arabfy_migrator, the way a migration would. */
  asMigrator(sql: string): Promise<void>;
  /** A plain pg pool logging in as `role`, closed by drop(). */
  rawPool(role: DbRole, max?: number): pg.Pool;
  drop(): Promise<void>;
}

export interface TestDatabaseOptions {
  readonly poolMax?: number;
}

export async function createTestDatabase(options: TestDatabaseOptions = {}): Promise<TestDatabase> {
  const name = `arabfy_t_${randomBytes(6).toString('hex')}`;
  await cloneDatabase(inject('templateDb'), name);

  const admin = adminPool(name);
  const raws: pg.Pool[] = [];
  const db = createDatabase({
    database: name,
    ...(options.poolMax === undefined ? {} : { poolMax: options.poolMax }),
  });

  return {
    name,
    db,
    admin,
    async asMigrator(sql) {
      const client = new pg.Client(connectionConfig('arabfy_migrator', { database: name }));
      await client.connect();
      try {
        await client.query(sql);
      } finally {
        await client.end();
      }
    },
    rawPool(role, max = 1) {
      const pool = new pg.Pool({ ...connectionConfig(role, { database: name }), max });
      pool.on('error', () => undefined);
      raws.push(pool);
      return pool;
    },
    async drop() {
      await db.close();
      await Promise.all(raws.map((pool) => pool.end()));
      await admin.end();
      await dropDatabase(name);
    },
  };
}
