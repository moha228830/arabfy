// SCL-12 (spec 18.1): every database role has its own time limits, and every connection says whose it is. The limits
// are asked for on the connection itself (a startup parameter), so they hold without any change to the roles.
import { hostname } from 'node:os';
import { sql } from 'kysely';
import { DatabaseError } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectionConfig } from '../../src/kernel/db/config.ts';
import { createDatabase } from '../../src/kernel/db/index.ts';
import type { DbRole } from '../../src/kernel/db/roles.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';

let td: TestDatabase;
beforeAll(async () => {
  td = await createTestDatabase();
  await td.asMigrator('CREATE TABLE lock_probe (id integer PRIMARY KEY); INSERT INTO lock_probe VALUES (1)');
});
afterAll(async () => {
  await td.drop();
});

async function setting(role: DbRole, name: string): Promise<string> {
  const pool = td.rawPool(role);
  const result = await pool.query<{ value: string }>(`SELECT current_setting($1) AS value`, [name]);
  return result.rows[0]?.value ?? '';
}

async function failureOf(run: Promise<unknown>): Promise<{ code: string | undefined; ms: number }> {
  const started = Date.now();
  try {
    await run;
  } catch (error) {
    return { code: error instanceof DatabaseError ? error.code : undefined, ms: Date.now() - started };
  }
  throw new Error('the statement was not stopped');
}

describe('SCL-12: limits per role', () => {
  it('gives each role the limits of the spec', async () => {
    expect(await setting('arabfy_app', 'statement_timeout')).toBe('5s');
    expect(await setting('arabfy_app', 'lock_timeout')).toBe('2s');
    expect(await setting('arabfy_render', 'statement_timeout')).toBe('2s');
    expect(await setting('arabfy_migrator', 'lock_timeout')).toBe('3s');
    for (const role of ['arabfy_app', 'arabfy_platform', 'arabfy_render'] as const) {
      expect(await setting(role, 'idle_in_transaction_session_timeout')).toBe('10s');
    }
  });

  it('does not limit the statements of the migrator or the platform role', async () => {
    expect(await setting('arabfy_migrator', 'statement_timeout')).toBe('0');
    expect(await setting('arabfy_platform', 'statement_timeout')).toBe('0');
  });

  it('leaves a superuser connection (tests, tooling) without role limits', () => {
    expect(connectionConfig('postgres', {})).not.toHaveProperty('statement_timeout');
  });

  it('cancels a statement of the app role that runs past 5 seconds', async () => {
    const { code, ms } = await failureOf(td.rawPool('arabfy_app').query('SELECT pg_sleep(30)'));
    expect(code).toBe('57014');
    expect(ms).toBeGreaterThanOrEqual(4500);
    expect(ms).toBeLessThan(9000);
  });

  it('cancels a statement of the render role that runs past 2 seconds', async () => {
    const { code, ms } = await failureOf(td.rawPool('arabfy_render').query('SELECT pg_sleep(30)'));
    expect(code).toBe('57014');
    expect(ms).toBeLessThan(5000);
  });

  it('gives up a lock wait of the app role after 2 seconds', async () => {
    const holder = await td.admin.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('LOCK TABLE lock_probe IN ACCESS EXCLUSIVE MODE');
      const { code, ms } = await failureOf(td.rawPool('arabfy_app').query('SELECT * FROM lock_probe'));
      expect(code).toBe('55P03');
      expect(ms).toBeGreaterThanOrEqual(1800);
      expect(ms).toBeLessThan(4500);
    } finally {
      await holder.query('ROLLBACK');
      holder.release();
    }
  });
});

describe('SCL-12: every connection says whose it is', () => {
  it('names the role and the instance in pg_stat_activity', async () => {
    const db = createDatabase({ database: td.name, instance: 'node-7' });
    try {
      await db.withPlatform((tx) => sql`SELECT 1`.execute(tx));
      await db.withStore('00000000-0000-0000-0000-000000000000', (tx) => sql`SELECT 1`.execute(tx));
      const seen = await td.admin.query<{ application_name: string }>(
        `SELECT DISTINCT application_name FROM pg_stat_activity WHERE datname = $1 AND usename LIKE 'arabfy_%'`,
        [td.name],
      );
      const names = seen.rows.map((row) => row.application_name);
      expect(names).toContain('arabfy-app-node-7');
      expect(names).toContain('arabfy-platform-node-7');
    } finally {
      await db.close();
    }
  });

  it('uses the host name when no instance is given', () => {
    expect(connectionConfig('arabfy_render', {}).application_name).toBe(`arabfy-render-${hostname()}`);
    expect(connectionConfig('arabfy_migrator', { instance: 'x' }).application_name).toBe('arabfy-migrator-x');
  });
});
