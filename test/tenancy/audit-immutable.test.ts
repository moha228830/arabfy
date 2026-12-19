// SEC-13: audit_log is append only. The application role may read and append
// inside its own store and may not UPDATE, DELETE or TRUNCATE.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { insertStore } from '../support/tenant-tables.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';

let td: TestDatabase;
let storeA: string;
let storeB: string;
let rowId: string;

beforeAll(async () => {
  td = await createTestDatabase();
  storeA = await insertStore(td, 'audit-a');
  storeB = await insertStore(td, 'audit-b');
  rowId = randomUUID();
  await td.db.withStore(storeA, (tx) =>
    sql`INSERT INTO audit_log (store_id, id, action, entity_type)
        VALUES (${storeA}, ${rowId}, 'store.created', 'store')`.execute(tx),
  );
});

afterAll(async () => {
  await td.drop();
});

describe('SEC-13: audit_log is append only', () => {
  it('the application role can append and read its own rows', async () => {
    const r = await td.db.withStore(storeA, (tx) => sql`SELECT action FROM audit_log`.execute(tx));
    expect(r.rows).toEqual([{ action: 'store.created' }]);
  });

  it('the privileges are what the spec says', async () => {
    const r = await td.admin.query<{ priv: string; app: boolean; platform: boolean }>(
      `SELECT p AS priv,
              has_table_privilege('arabfy_app', 'audit_log', p) AS app,
              has_table_privilege('arabfy_platform', 'audit_log', p) AS platform
       FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) AS p`,
    );
    expect(r.rows).toEqual([
      { priv: 'SELECT', app: true, platform: true },
      { priv: 'INSERT', app: true, platform: false },
      { priv: 'UPDATE', app: false, platform: false },
      { priv: 'DELETE', app: false, platform: false },
      { priv: 'TRUNCATE', app: false, platform: false },
    ]);
  });

  it('UPDATE is refused', async () => {
    await expect(
      td.db.withStore(storeA, (tx) => sql`UPDATE audit_log SET action = 'tampered'`.execute(tx)),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('DELETE is refused', async () => {
    await expect(td.db.withStore(storeA, (tx) => sql`DELETE FROM audit_log`.execute(tx))).rejects.toMatchObject({
      code: '42501',
    });
  });

  it('TRUNCATE is refused', async () => {
    await expect(td.db.withStore(storeA, (tx) => sql`TRUNCATE audit_log`.execute(tx))).rejects.toMatchObject({
      code: '42501',
    });
  });

  it('a store cannot append a row for another store, nor read its rows', async () => {
    await expect(
      td.db.withStore(storeA, (tx) =>
        sql`INSERT INTO audit_log (store_id, id, action, entity_type)
            VALUES (${storeB}, ${randomUUID()}, 'forged', 'store')`.execute(tx),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    const seen = await td.db.withStore(storeB, (tx) => sql`SELECT 1 FROM audit_log`.execute(tx));
    expect(seen.rows).toEqual([]);
  });

  it('the row is still there, untouched', async () => {
    const r = await td.admin.query<{ action: string }>('SELECT action FROM audit_log WHERE id = $1', [rowId]);
    expect(r.rows).toEqual([{ action: 'store.created' }]);
  });
});
