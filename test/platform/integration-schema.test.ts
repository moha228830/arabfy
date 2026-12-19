// Migration 0009 (integration): the keys between the identity and stores tables,
// the audit storage the HTTP edge writes (store-level lines and account-level
// lines), and the grants the identity sweeper needs. The rules are the
// database's, so they are asked of the database as the application role.
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { insertStore } from '../support/tenant-tables.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';

let td: TestDatabase;

const PLATFORM_SCOPE = '00000000-0000-0000-0000-000000000000';
const HASH = `$argon2id$v=19$m=16,t=2,p=1$${'a'.repeat(22)}$${'b'.repeat(43)}`;

beforeAll(async () => {
  td = await createTestDatabase();
});

afterAll(async () => {
  await td.drop();
});

async function insertAccount(): Promise<string> {
  const id = randomUUID();
  await td.admin.query('INSERT INTO accounts (id, email, password_hash, created_at) VALUES ($1, $2, $3, now())', [id, `${id}@example.com`, HASH]);
  return id;
}

describe('the keys to accounts', () => {
  it('refuses a store member who is not an account', async () => {
    const store = await insertStore(td, 'fk-member');
    await expect(
      td.admin.query("INSERT INTO store_members (store_id, account_id, role, created_at) VALUES ($1, $2, 'staff', now())", [store, randomUUID()]),
    ).rejects.toThrow(/store_members_account_fkey/);
  });

  it('refuses a store whose owner is not an account', async () => {
    await expect(
      td.admin.query("INSERT INTO stores (id, subdomain, owner_account_id) VALUES ($1, 'fk-owner', $2)", [randomUUID(), randomUUID()]),
    ).rejects.toThrow(/stores_owner_account_fkey/);
  });

  it('keeps the owner optional: a bare store (a seed of another module) still inserts', async () => {
    const store = await insertStore(td, 'fk-bare');
    const row = await td.admin.query<{ owner_account_id: string | null }>('SELECT owner_account_id FROM stores WHERE id = $1', [store]);
    expect(row.rows[0]?.owner_account_id).toBeNull();
  });

  it('accepts a member and an owner that are accounts', async () => {
    const account = await insertAccount();
    const store = await insertStore(td, 'fk-good');
    await td.admin.query("INSERT INTO store_members (store_id, account_id, role, created_at) VALUES ($1, $2, 'staff', now())", [store, account]);
    await td.admin.query('UPDATE stores SET owner_account_id = $2 WHERE id = $1', [store, account]);
  });
});

describe('audit_log: store-level lines of the HTTP edge', () => {
  it('takes who (kind), the request, the outcome and the scope, and stays append only', async () => {
    const store = await insertStore(td, 'audit-edge');
    const id = randomUUID();
    await td.db.withStore(store, (tx) =>
      sql`INSERT INTO audit_log (store_id, id, actor_id, actor_kind, action, entity_type, request_id, outcome, scope, details)
          VALUES (${store}, ${id}, ${randomUUID()}, 'staff', 'POST /v1/stores/:storeId/members', 'route', 'req-1', 'denied', 'write_staff', '{"status":403}'::jsonb)`.execute(tx),
    );
    const row = await td.admin.query('SELECT actor_kind, request_id, outcome, scope FROM audit_log WHERE id = $1', [id]);
    expect(row.rows[0]).toEqual({ actor_kind: 'staff', request_id: 'req-1', outcome: 'denied', scope: 'write_staff' });
    await expect(td.db.withStore(store, (tx) => sql`UPDATE audit_log SET outcome = 'ok' WHERE id = ${id}`.execute(tx))).rejects.toMatchObject({ code: '42501' });
    await expect(td.db.withStore(store, (tx) => sql`DELETE FROM audit_log WHERE id = ${id}`.execute(tx))).rejects.toMatchObject({ code: '42501' });
  });

  it('refuses a kind, an outcome or a scope that is not in the vocabulary', async () => {
    const store = await insertStore(td, 'audit-vocab');
    const insert = (kind: string, outcome: string, scope: string | null) =>
      td.db.withStore(store, (tx) =>
        sql`INSERT INTO audit_log (store_id, id, actor_kind, action, entity_type, outcome, scope)
            VALUES (${store}, ${randomUUID()}, ${kind}, 'x', 'route', ${outcome}, ${scope})`.execute(tx),
      );
    await expect(insert('wizard', 'ok', null)).rejects.toMatchObject({ code: '23514' });
    await expect(insert('owner', 'maybe', null)).rejects.toMatchObject({ code: '23514' });
    await expect(insert('owner', 'ok', 'write everything')).rejects.toMatchObject({ code: '23514' });
    await insert('owner', 'ok', 'write_products');
  });

  it('keeps the lines written before the columns existed valid (the new columns are optional)', async () => {
    const store = await insertStore(td, 'audit-old');
    await td.db.withStore(store, (tx) => sql`INSERT INTO audit_log (store_id, id, action, entity_type) VALUES (${store}, ${randomUUID()}, 'store.created', 'store')`.execute(tx));
  });
});

describe('account_audit_log: writes that have no store', () => {
  it('takes a line from the application role and shows it to the platform role', async () => {
    const id = randomUUID();
    const account = await insertAccount();
    await td.db.withStore(PLATFORM_SCOPE, (tx) =>
      sql`INSERT INTO account_audit_log (id, actor_kind, actor_id, action, outcome, status, request_id, created_at)
          VALUES (${id}, 'account', ${account}, 'POST /v1/account/password', 'ok', 204, 'req-2', now())`.execute(tx),
    );
    const seen = await td.db.withPlatform((tx) => sql<{ action: string }>`SELECT action FROM account_audit_log WHERE id = ${id}`.execute(tx));
    expect(seen.rows).toEqual([{ action: 'POST /v1/account/password' }]);
  });

  it('is append only: no UPDATE, no row removal and no TRUNCATE for the application or platform role', async () => {
    const r = await td.admin.query<{ privilege: string; app: boolean; platform: boolean }>(
      `SELECT p AS privilege, has_table_privilege('arabfy_app', 'account_audit_log', p) AS app,
              has_table_privilege('arabfy_platform', 'account_audit_log', p) AS platform
       FROM unnest(ARRAY['UPDATE', 'DELETE', 'TRUNCATE']) AS p`,
    );
    expect(r.rows).toHaveLength(3);
    for (const row of r.rows) expect([row.privilege, row.app, row.platform]).toEqual([row.privilege, false, false]);
    const insert = await td.admin.query<{ app: boolean }>("SELECT has_table_privilege('arabfy_app', 'account_audit_log', 'INSERT') AS app");
    expect(insert.rows[0]?.app).toBe(true);
    expect((await td.admin.query("SELECT has_table_privilege('arabfy_render', 'account_audit_log', 'SELECT') AS r")).rows[0]).toEqual({ r: false });
  });

  it('holds no secret and no body: only who, what, how it ended and the request', async () => {
    const columns = await td.admin.query<{ column_name: string }>(
      "SELECT column_name FROM information_schema.columns WHERE table_name = 'account_audit_log' ORDER BY ordinal_position",
    );
    expect(columns.rows.map((c) => c.column_name)).toEqual(['id', 'actor_kind', 'actor_id', 'action', 'outcome', 'status', 'request_id', 'created_at']);
  });

  it('refuses a kind that is not a principal kind', async () => {
    await expect(
      td.db.withStore(PLATFORM_SCOPE, (tx) =>
        sql`INSERT INTO account_audit_log (id, actor_kind, actor_id, action, outcome, status, request_id, created_at)
            VALUES (${randomUUID()}, 'owner', ${randomUUID()}, 'x', 'ok', 200, 'r', now())`.execute(tx),
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });
});

describe('the identity sweeper grants', () => {
  it('lets the application role remove exactly what the sweeper removes', async () => {
    const r = await td.admin.query<{ t: string; can: boolean }>(
      `SELECT t, has_table_privilege('arabfy_app', t, 'DELETE') AS can
       FROM unnest(ARRAY['sessions', 'stream_tickets', 'email_confirmations', 'auth_attempts', 'accounts', 'recovery_codes', 'signup_allowlist']) AS t ORDER BY t`,
    );
    expect(Object.fromEntries(r.rows.map((x) => [x.t, x.can]))).toEqual({
      accounts: false,
      auth_attempts: true,
      email_confirmations: true,
      recovery_codes: false,
      sessions: true,
      signup_allowlist: true,
      stream_tickets: true,
    });
  });
});
