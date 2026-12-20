// TEN-1: a connection with no store id reads zero rows from every isolated
// table, without an error. Also: the application role cannot list `stores`,
// and resolve_store answers with id and status only.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { createShopTables, insertProduct, insertStore } from '../support/tenant-tables.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';

let td: TestDatabase;
let storeA: string;
let storeB: string;

beforeAll(async () => {
  td = await createTestDatabase();
  await createShopTables(td);
  storeA = await insertStore(td, 'alpha-shop');
  storeB = await insertStore(td, 'beta-shop');
  await insertProduct(td, storeA, 'a-1');
  await insertProduct(td, storeB, 'b-1');
  for (const store of [storeA, storeB]) {
    await td.admin.query(
      `INSERT INTO audit_log (store_id, id, action, entity_type) VALUES ($1, $2, 'seed', 'product')`,
      [store, randomUUID()],
    );
  }
});

afterAll(async () => {
  await td.drop();
});

async function isolatedTables(): Promise<string[]> {
  const result = await td.admin.query<{ relname: string }>(
    `SELECT c.relname FROM pg_class c
     JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'store_id' AND NOT a.attisdropped
     WHERE c.relkind = 'r' AND c.relnamespace = 'public'::regnamespace ORDER BY 1`,
  );
  return result.rows.map((r) => r.relname);
}

const titles = (store: string): Promise<string[]> =>
  td.db.withStore(store, async (tx) => {
    const r = await sql<{ title: string }>`SELECT title FROM products ORDER BY title`.execute(tx);
    return r.rows.map((row) => row.title);
  });

describe('TEN-1: no store id, zero rows, no error', () => {
  it('covers more than one table', async () => {
    expect(await isolatedTables()).toEqual(expect.arrayContaining(['audit_log', 'products', 'shop_orders']));
  });

  it('a raw application connection that never set a store reads nothing from any isolated table', async () => {
    const pool = td.rawPool('arabfy_app');
    for (const table of await isolatedTables()) {
      const result = await pool.query<{ n: string }>(`SELECT count(*) AS n FROM ${table}`);
      expect(result.rows[0]?.n, table).toBe('0');
    }
  });

  it('an explicitly empty store id also reads nothing, without an error', async () => {
    const pool = td.rawPool('arabfy_app');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.store_id', '', true)`);
      for (const table of await isolatedTables()) {
        const result = await client.query<{ n: string }>(`SELECT count(*) AS n FROM ${table}`);
        expect(result.rows[0]?.n, table).toBe('0');
      }
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
  });

  it('a raw connection cannot write either: the policy has a WITH CHECK', async () => {
    const pool = td.rawPool('arabfy_app');
    await expect(
      pool.query('INSERT INTO products (store_id, id, title) VALUES ($1, $2, $3)', [storeA, randomUUID(), 'x']),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('withStore sees only its own store', async () => {
    expect(await titles(storeA)).toEqual(['a-1']);
    expect(await titles(storeB)).toEqual(['b-1']);
  });

  it('inside store A, an insert stamped with store B is refused, and B rows cannot be touched', async () => {
    await expect(
      td.db.withStore(storeA, (tx) =>
        sql`INSERT INTO products (store_id, id, title) VALUES (${storeB}, ${randomUUID()}, 'planted')`.execute(tx),
      ),
    ).rejects.toMatchObject({ code: '42501' });

    const touched = await td.db.withStore(storeA, async (tx) => {
      const u = await sql`UPDATE products SET title = 'hijacked' WHERE title = 'b-1'`.execute(tx);
      const d = await sql`DELETE FROM products WHERE title = 'b-1'`.execute(tx);
      return [u.numAffectedRows, d.numAffectedRows];
    });
    expect(touched).toEqual([0n, 0n]);
    const survivors = await td.admin.query('SELECT 1 FROM products WHERE title = $1', ['b-1']);
    expect(survivors.rowCount).toBe(1);
  });
});

describe('platform tables and the platform role', () => {
  it('the application role cannot list stores', async () => {
    const pool = td.rawPool('arabfy_app');
    await expect(pool.query('SELECT * FROM stores')).rejects.toMatchObject({ code: '42501' });
  });

  it('resolve_store returns id and status only, from a bare name or a full host', async () => {
    const found = await td.db.resolveStore('alpha-shop.stores.localhost:3000');
    expect(found).toEqual({ id: storeA, status: 'pending_review' });
    expect(await td.db.resolveStore('alpha-shop')).toEqual(found);
    expect(await td.db.resolveStore('nobody.stores.localhost')).toBeUndefined();
    const columns = await td.admin.query<{ column_name: string }>(
      `SELECT unnest(proargnames) AS column_name FROM pg_proc WHERE proname = 'resolve_store'`,
    );
    expect(columns.rows.map((r) => r.column_name)).toEqual(['host', 'id', 'status']);
  });

  it('PUBLIC and the render role have no EXECUTE on resolve_store', async () => {
    const result = await td.admin.query<{ role: string; ok: boolean }>(
      `SELECT r AS role, has_function_privilege(r, 'resolve_store(text)', 'EXECUTE') AS ok
       FROM unnest(ARRAY['arabfy_render', 'arabfy_app', 'arabfy_platform']) AS r ORDER BY 1`,
    );
    expect(result.rows).toEqual([
      { role: 'arabfy_app', ok: true },
      { role: 'arabfy_platform', ok: true },
      { role: 'arabfy_render', ok: false },
    ]);
  });

  it('withPlatform enumerates rows of every store, read only', async () => {
    const seen = await td.db.withPlatform(async (tx) => {
      const r = await sql<{ title: string }>`SELECT title FROM products ORDER BY title`.execute(tx);
      return r.rows.map((row) => row.title);
    });
    expect(seen).toEqual(['a-1', 'b-1']);
    // 25006: the transaction is read only; and the role has no write privilege anyway.
    await expect(
      td.db.withPlatform((tx) => sql`UPDATE products SET title = 'x'`.execute(tx)),
    ).rejects.toMatchObject({ code: '25006' });
    const platformPool = td.rawPool('arabfy_platform');
    await expect(platformPool.query(`UPDATE products SET title = 'x'`)).rejects.toMatchObject({ code: '42501' });
    await expect(platformPool.query('DELETE FROM products')).rejects.toMatchObject({ code: '42501' });
  });

  it('the platform role reads a tenant table only through its explicit policy', async () => {
    await td.asMigrator(
      `CREATE TABLE unreadable (store_id uuid NOT NULL, id uuid NOT NULL, PRIMARY KEY (store_id, id));
       ALTER TABLE unreadable ENABLE ROW LEVEL SECURITY;
       ALTER TABLE unreadable FORCE ROW LEVEL SECURITY;
       CREATE POLICY tenant_isolation ON unreadable
         USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);`,
    );
    await td.admin.query('INSERT INTO unreadable VALUES ($1, $2)', [storeA, randomUUID()]);
    const n = await td.db.withPlatform(async (tx) => {
      const r = await sql<{ n: string }>`SELECT count(*) AS n FROM unreadable`.execute(tx);
      return r.rows[0]?.n;
    });
    expect(n).toBe('0');
  });
});
