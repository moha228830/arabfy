// SEC-13: the database user the application runs as cannot change or delete a line
// of the audit trail, whichever way it asks. The trail is audit_log (a store's own
// lines), account_audit_log (lines that name no store) and admin_impersonations
// (the record of an admin's entry into a store, which the merchant reads as part
// of their own log). Written against the real roles: a plain connection logged in
// as arabfy_app, and the same for the platform role that reads across stores. A
// second database, deliberately given a loose grant, proves the check can fail.
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { insertStore } from '../support/tenant-tables.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';

const TRAIL = ['audit_log', 'account_audit_log', 'admin_impersonations'] as const;
/** What each table may still be asked to change: nothing, but the one column that says an entry ended. */
const ONLY_UPDATABLE: Readonly<Record<(typeof TRAIL)[number], readonly string[]>> = { audit_log: [], account_audit_log: [], admin_impersonations: ['ended_at'] };

/** The privileges on the trail that the spec forbids, found by asking the catalog about the real roles. */
async function loosePrivileges(admin: pg.Pool): Promise<string[]> {
  const found: string[] = [];
  for (const role of ['arabfy_app', 'arabfy_platform', 'arabfy_render']) {
    for (const table of TRAIL) {
      for (const privilege of ['DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) {
        const r = await admin.query<{ ok: boolean }>('SELECT has_table_privilege($1, $2, $3) AS ok', [role, table, privilege]);
        if (r.rows[0]?.ok === true) found.push(`${role} may ${privilege} ${table}`);
      }
      const columns = await admin.query<{ attname: string }>(
        `SELECT attname FROM pg_attribute WHERE attrelid = $1::regclass AND attnum > 0 AND NOT attisdropped AND has_column_privilege($2, $1::regclass, attname, 'UPDATE')`,
        [table, role],
      );
      const extra = columns.rows.map((c) => c.attname).filter((c) => !ONLY_UPDATABLE[table].includes(c));
      if (extra.length > 0) found.push(`${role} may UPDATE ${table}.${extra.join(',')}`);
    }
  }
  return found;
}

let td: TestDatabase;
let broken: TestDatabase;
let storeId: string;
let app: pg.Pool;
let platform: pg.Pool;

async function asApp<T>(work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await app.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.store_id', $1, true)", [storeId]);
    return await work(client);
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
}

beforeAll(async () => {
  td = await createTestDatabase();
  broken = await createTestDatabase();
  storeId = await insertStore(td, 'audit-immutable');
  app = td.rawPool('arabfy_app');
  platform = td.rawPool('arabfy_platform');
  const admin = randomUUID();
  await td.admin.query(`INSERT INTO accounts (id, email, password_hash, created_at) VALUES ($1, 'a@example.com', '$argon2id$x', now())`, [admin]);
  await td.admin.query(`INSERT INTO audit_log (store_id, id, action, entity_type, actor_kind) VALUES ($1, $2, 'store.approved', 'store', 'platform_admin')`, [storeId, randomUUID()]);
  await td.admin.query(`INSERT INTO account_audit_log (id, actor_kind, actor_id, action, outcome, status, request_id, created_at) VALUES ($1, 'platform_admin', $2, 'POST /v1/admin/login', 'ok', 200, 'r1', now())`, [randomUUID(), admin]);
  await td.admin.query(
    `INSERT INTO admin_impersonations (store_id, id, admin_account_id, reason, token_hash, started_at, expires_at) VALUES ($1, $2, $3, 'support', $4, now(), now() + interval '30 minutes')`,
    [storeId, randomUUID(), admin, 'a'.repeat(64)],
  );
  // The broken database lets the application delete a trail line and rewrite an entry's reason.
  await broken.admin.query('GRANT DELETE ON audit_log TO arabfy_app; GRANT UPDATE (reason) ON admin_impersonations TO arabfy_app');
});

afterAll(async () => {
  await Promise.all([td.drop(), broken.drop()]);
});

describe('SEC-13: the privileges are what the spec says', () => {
  it('no role may delete, truncate or rewrite a line of the trail', async () => {
    expect(await loosePrivileges(td.admin)).toEqual([]);
  });

  it('the check finds a loose grant when there is one', async () => {
    expect(await loosePrivileges(broken.admin)).toEqual(['arabfy_app may DELETE audit_log', 'arabfy_app may UPDATE admin_impersonations.reason']);
  });
});

describe('SEC-13: the application role is refused, asked directly', () => {
  const attempts: readonly [string, string][] = [
    ['UPDATE audit_log SET action = $1', 'tampered'],
    ['DELETE FROM audit_log WHERE $1::text IS NOT NULL', 'x'],
    ['TRUNCATE audit_log', ''],
    ['INSERT INTO audit_log (store_id, id, action, entity_type) VALUES (current_setting(\'app.store_id\')::uuid, \'11111111-1111-4111-8111-111111111111\', \'a\', \'b\') ON CONFLICT (store_id, id) DO UPDATE SET action = $1', 'x'],
    ['UPDATE account_audit_log SET outcome = $1', 'denied'],
    ['DELETE FROM account_audit_log WHERE $1::text IS NOT NULL', 'x'],
    ['TRUNCATE account_audit_log', ''],
    ['UPDATE admin_impersonations SET reason = $1', 'nothing happened'],
    ['UPDATE admin_impersonations SET expires_at = expires_at + interval \'1 day\' WHERE $1::text IS NOT NULL', 'x'],
    ['DELETE FROM admin_impersonations WHERE $1::text IS NOT NULL', 'x'],
    ['TRUNCATE admin_impersonations', ''],
  ];
  for (const [statement, value] of attempts) {
    it(statement.split(' ').slice(0, 3).join(' ').toLowerCase() + (statement.includes('ON CONFLICT') ? ' on conflict' : ''), async () => {
      await expect(asApp((client) => client.query(statement, statement.includes('$1') ? [value] : []))).rejects.toMatchObject({ code: '42501' });
    });
  }

  it('cannot take its own refusals away: no trigger switch, no replica mode, no role change, no DDL', async () => {
    for (const statement of [
      'ALTER TABLE audit_log DISABLE TRIGGER ALL',
      'ALTER TABLE audit_log DISABLE ROW LEVEL SECURITY',
      'DROP TABLE audit_log',
      'SET session_replication_role = replica',
      'SET ROLE arabfy_migrator',
    ]) {
      await expect(asApp((client) => client.query(statement)), statement).rejects.toMatchObject({ code: '42501' });
    }
  });

  it('can still append, and read only its own store', async () => {
    const own = await asApp(async (client) => {
      await client.query(`INSERT INTO audit_log (store_id, id, action, entity_type) VALUES ($1, $2, 'x.y', 'store')`, [storeId, randomUUID()]);
      return client.query("SELECT count(*)::int AS n FROM audit_log WHERE action = 'x.y'");
    });
    expect(own.rows).toEqual([{ n: 1 }]);
    const other = await insertStore(td, 'audit-immutable-b');
    const foreign = await asApp((client) => client.query('SELECT count(*)::int AS n FROM audit_log WHERE store_id = $1', [other]));
    expect(foreign.rows).toEqual([{ n: 0 }]);
  });

  it('can end an entry: the one column it may change', async () => {
    await asApp(async (client) => {
      const r = await client.query('UPDATE admin_impersonations SET ended_at = now()');
      expect(r.rowCount).toBe(1);
    });
  });
});

describe('SEC-13: the platform role reads the trail and writes nothing', () => {
  it('reads every line across stores', async () => {
    const r = await platform.query("SELECT count(*)::int AS n FROM audit_log WHERE action = 'store.approved'");
    expect(r.rows).toEqual([{ n: 1 }]);
  });

  it('is refused every change', async () => {
    for (const statement of ['UPDATE audit_log SET action = \'x\'', 'DELETE FROM account_audit_log', 'INSERT INTO account_audit_log (id, actor_kind, actor_id, action, outcome, status, request_id, created_at) VALUES (gen_random_uuid(), \'account\', gen_random_uuid(), \'a\', \'ok\', 200, \'r\', now())']) {
      await expect(platform.query(statement), statement).rejects.toMatchObject({ code: '42501' });
    }
  });
});
