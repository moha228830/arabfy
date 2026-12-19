// TEN-2: a pooled connection used for store A and returned: the next request
// without a store reads zero rows and does not throw. Without NULLIF in the
// policy it throws; the first test proves that bug is real.
import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { createShopTables, insertProduct, insertStore } from '../support/tenant-tables.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';

// A one-policy table whose predicate is the thing under test.
function policy(name: string, predicate: string): string {
  return `
    CREATE TABLE ${name} (store_id uuid NOT NULL, id uuid NOT NULL, PRIMARY KEY (store_id, id));
    ALTER TABLE ${name} ENABLE ROW LEVEL SECURITY;
    ALTER TABLE ${name} FORCE ROW LEVEL SECURITY;
    CREATE POLICY p ON ${name} USING (store_id = ${predicate});`;
}

let td: TestDatabase;
let storeA: string;
let storeB: string;

beforeAll(async () => {
  td = await createTestDatabase({ poolMax: 1 });
  await createShopTables(td);
  storeA = await insertStore(td, 'pool-a');
  storeB = await insertStore(td, 'pool-b');
  await insertProduct(td, storeA, 'a-1');
  await insertProduct(td, storeB, 'b-1');
  await td.asMigrator(
    policy('naive_policy', "current_setting('app.store_id', true)::uuid") +
      policy('nullif_policy', "NULLIF(current_setting('app.store_id', true), '')::uuid"),
  );
});

afterAll(async () => {
  await td.drop();
});

/** Use the pool's only connection for `storeId`, commit, hand it back. */
async function useForStore(pool: Pool, storeId: string, table: string): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.store_id', $1, true)`, [storeId]);
    await client.query(`SELECT count(*) FROM ${table}`);
    await client.query('COMMIT');
  } finally {
    client.release();
  }
}

async function pidOf(pool: Pool): Promise<number | undefined> {
  const r = await pool.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
  return r.rows[0]?.pid;
}

describe('TEN-2: a reused connection', () => {
  it('the bug is real: without NULLIF, a reused connection with no store throws', async () => {
    const pool = td.rawPool('arabfy_app', 1);
    await useForStore(pool, storeA, 'naive_policy');
    await expect(pool.query('SELECT count(*) FROM naive_policy')).rejects.toMatchObject({
      message: expect.stringContaining('invalid input syntax for type uuid'),
    });
  });

  it('with NULLIF the same sequence reads zero rows and does not throw', async () => {
    const pool = td.rawPool('arabfy_app', 1);
    const pidBefore = await pidOf(pool);
    await useForStore(pool, storeA, 'nullif_policy');
    const next = await pool.query<{ n: string; pid: number }>(
      'SELECT count(*) AS n, pg_backend_pid() AS pid FROM nullif_policy',
    );
    expect(next.rows[0]?.pid).toBe(pidBefore);
    expect(next.rows[0]?.n).toBe('0');
  });

  it('on the real tables: after withStore(A), a bare read on the only connection is empty', async () => {
    const pool = td.rawPool('arabfy_app', 1);
    const rows = await td.db.withStore(storeA, async (tx) => {
      const r = await sql<{ n: string }>`SELECT count(*) AS n FROM products`.execute(tx);
      return r.rows[0]?.n;
    });
    expect(rows).toBe('1');
    const bare = await pool.query<{ n: string }>('SELECT count(*) AS n FROM products');
    expect(bare.rows[0]?.n).toBe('0');
  });

  it('the kernel pool (one connection) never leaks A into B, also after a failure', async () => {
    const pidA = await td.db.withStore(storeA, async (tx) => {
      const r = await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(tx);
      return r.rows[0]?.pid;
    });
    await expect(
      td.db.withStore(storeA, async (tx) => {
        await sql`INSERT INTO products (store_id, id, title) VALUES (${storeA}, ${randomUUID()}, 'rolled back')`.execute(tx);
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    const seenByB = await td.db.withStore(storeB, async (tx) => {
      const r = await sql<{ title: string; pid: number }>`
        SELECT title, pg_backend_pid() AS pid FROM products ORDER BY title`.execute(tx);
      return { titles: r.rows.map((x) => x.title), pid: r.rows[0]?.pid };
    });
    expect(seenByB.titles).toEqual(['b-1']);
    expect(seenByB.pid).toBe(pidA);
  });
});
