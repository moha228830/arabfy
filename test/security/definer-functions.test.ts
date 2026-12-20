// The SECURITY DEFINER functions (spec 7.1, 17): they run with the rights of the table's owner, so each is a door the
// application role must not be able to widen. For every one that exists: it names its search path with the temporary
// schema last (a table the caller makes can never take the place of the real one), only the roles that need it may call it,
// and each that takes a store refuses a store the caller's transaction was not opened for. No role may make a temporary table.
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminClient, dropDatabase } from '../support/admin.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';

const BOOTSTRAP = fileURLToPath(new URL('../../db/bootstrap.sql', import.meta.url));
let td: TestDatabase;
beforeAll(async () => {
  td = await createTestDatabase();
});
afterAll(async () => {
  await td.drop();
});

interface Definer {
  readonly name: string;
  readonly args: string;
  readonly config: readonly string[] | null;
  readonly pub: boolean;
  readonly render: boolean;
}

async function definers(): Promise<Definer[]> {
  const r = await td.admin.query<Definer>(`
    SELECT p.proname AS name, pg_get_function_identity_arguments(p.oid) AS args, p.proconfig AS config,
           has_function_privilege('public', p.oid, 'EXECUTE') AS pub, has_function_privilege('arabfy_render', p.oid, 'EXECUTE') AS render
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.prosecdef ORDER BY 1`);
  return r.rows;
}

describe('SECURITY DEFINER functions', () => {
  it('are found (the scan means something)', async () => {
    expect((await definers()).map((f) => f.name)).toEqual(expect.arrayContaining(['create_store', 'erase_shopper', 'purge_store_data', 'resolve_store']));
  });

  it('name a search path, and a path that names `public` ends with the temporary schema', async () => {
    for (const f of await definers()) {
      const path = (f.config ?? []).find((setting) => setting.startsWith('search_path='))?.slice('search_path='.length);
      expect(path, f.name).toBeDefined();
      if (path?.split(',').map((s) => s.trim()).includes('public')) expect(path.split(',').map((s) => s.trim()).at(-1), f.name).toBe('pg_temp');
    }
  });

  it('are callable by no one who was not given them: not PUBLIC, and never the theme renderer', async () => {
    for (const f of await definers()) {
      expect(f.pub, `${f.name} (${f.args}) to PUBLIC`).toBe(false);
      expect(f.render, `${f.name} to arabfy_render`).toBe(false);
    }
  });

  it('cannot be shadowed by a temporary table: the bootstrap leaves no application role able to make one', async () => {
    // A database cloned from the template starts with the default ACL again, so this is checked on one the bootstrap itself ran in.
    const name = `arabfy_b_${randomBytes(6).toString('hex')}`;
    const maintenance = await adminClient('postgres');
    try {
      await maintenance.query(`CREATE DATABASE "${name}"`);
    } finally {
      await maintenance.end();
    }
    try {
      const inside = await adminClient(name);
      try {
        await inside.query(await readFile(BOOTSTRAP, 'utf8'));
        const rows = await inside.query<{ role: string; temp: boolean }>(
          "SELECT r AS role, has_database_privilege(r, current_database(), 'TEMP') AS temp FROM unnest(ARRAY['arabfy_app', 'arabfy_platform', 'arabfy_render']) r",
        );
        expect(rows.rows).toEqual([{ role: 'arabfy_app', temp: false }, { role: 'arabfy_platform', temp: false }, { role: 'arabfy_render', temp: false }]);
      } finally {
        await inside.end();
      }
    } finally {
      await dropDatabase(name);
    }
  });

  it.each([
    ['erase_shopper', "SELECT erase_shopper($1::uuid, '+966500000000')"],
    ['purge_store_data', 'SELECT purge_store_data($1::uuid, now())'],
    ['rename_store', "SELECT rename_store($1::uuid, 'x')"],
    ['star_store', 'SELECT star_store($1::uuid, true)'],
    ['change_store_subdomain', "SELECT change_store_subdomain($1::uuid, 'someone-else', now())"],
    ['move_store', "SELECT move_store($1::uuid, 'suspended', 'merchant', now())"],
  ])('%s refuses a store the transaction was not opened for', async (_name, statement) => {
    const pool: pg.Pool = td.rawPool('arabfy_app');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.store_id', $1, true)", [randomUUID()]);
      await expect(client.query(statement, [randomUUID()])).rejects.toMatchObject({ code: '42501' });
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('plan_of_store tells nothing about a store the transaction was not opened for', async () => {
    const client = await td.rawPool('arabfy_app').connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.store_id', $1, true)", [randomUUID()]);
      expect((await client.query('SELECT * FROM plan_of_store($1::uuid)', [randomUUID()])).rows).toEqual([]);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});
