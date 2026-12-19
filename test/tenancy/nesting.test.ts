// TEN-8: withStore inside withStore for the same store reuses one transaction
// and one connection; for another store it throws.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { isAppError } from '../../src/kernel/errors.ts';
import { currentStoreId, type Tx } from '../../src/kernel/db/index.ts';
import { createShopTables, insertStore } from '../support/tenant-tables.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';

let td: TestDatabase;
let storeA: string;
let storeB: string;

beforeAll(async () => {
  td = await createTestDatabase();
  await createShopTables(td);
  storeA = await insertStore(td, 'nest-a');
  storeB = await insertStore(td, 'nest-b');
});

afterAll(async () => {
  await td.drop();
});

async function pid(tx: Tx): Promise<number | undefined> {
  return (await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(tx)).rows[0]?.pid;
}

describe('TEN-8: nesting', () => {
  it('same store: one transaction object, one connection, and the inner sees uncommitted writes', async () => {
    const id = randomUUID();
    const result = await td.db.withStore(storeA, async (outer) => {
      await sql`INSERT INTO products (store_id, id, title) VALUES (${storeA}, ${id}, 'inside')`.execute(outer);
      return td.db.withStore(storeA, async (inner) => {
        const seen = await sql`SELECT 1 FROM products WHERE id = ${id}`.execute(inner);
        return { sameTx: inner === outer, samePid: (await pid(inner)) === (await pid(outer)), seen: seen.rows.length };
      });
    });
    expect(result).toEqual({ sameTx: true, samePid: true, seen: 1 });
  });

  it('another store throws an AppError and the whole outer transaction rolls back', async () => {
    const id = randomUUID();
    const failure = await td.db
      .withStore(storeA, async (outer) => {
        await sql`INSERT INTO products (store_id, id, title) VALUES (${storeA}, ${id}, 'doomed')`.execute(outer);
        await td.db.withStore(storeB, () => Promise.resolve('never'));
      })
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect(isAppError(failure)).toBe(true);
    expect(failure).toMatchObject({ kind: 'internal', code: 'tenancy.store_mismatch' });
    const left = await td.admin.query('SELECT 1 FROM products WHERE id = $1', [id]);
    expect(left.rowCount).toBe(0);
  });

  it('withPlatform and withStore refuse to nest into each other', async () => {
    await expect(td.db.withStore(storeA, () => td.db.withPlatform(() => Promise.resolve()))).rejects.toMatchObject({
      code: 'tenancy.context_mismatch',
    });
    await expect(td.db.withPlatform(() => td.db.withStore(storeA, () => Promise.resolve()))).rejects.toMatchObject({
      code: 'tenancy.context_mismatch',
    });
  });

  it('withPlatform inside withPlatform reuses the transaction', async () => {
    const same = await td.db.withPlatform((outer) => td.db.withPlatform((inner) => Promise.resolve(inner === outer)));
    expect(same).toBe(true);
  });

  it('a store id that is not a uuid is refused before touching the database', async () => {
    await expect(td.db.withStore("x'; DROP TABLE products; --", () => Promise.resolve())).rejects.toMatchObject({
      kind: 'invalid',
    });
  });

  it('the context does not leak: outside the callback there is no current store', async () => {
    expect(currentStoreId()).toBeUndefined();
    await td.db.withStore(storeA, () => {
      expect(currentStoreId()).toBe(storeA);
      return Promise.resolve();
    });
    expect(currentStoreId()).toBeUndefined();
  });

  it('concurrent calls for different stores each keep their own store', async () => {
    await td.admin.query('INSERT INTO products (store_id, id, title) VALUES ($1, $2, $3), ($4, $5, $6)', [
      storeA,
      randomUUID(),
      'only-a',
      storeB,
      randomUUID(),
      'only-b',
    ]);
    const titlesOf = (store: string) =>
      td.db.withStore(store, async (tx) => {
        await sql`SELECT pg_sleep(0.05)`.execute(tx);
        const r = await sql<{ title: string }>`SELECT title FROM products WHERE title LIKE 'only-%'`.execute(tx);
        return r.rows.map((x) => x.title);
      });
    const [a, b] = await Promise.all([titlesOf(storeA), titlesOf(storeB)]);
    expect(a).toEqual(['only-a']);
    expect(b).toEqual(['only-b']);
  });
});
