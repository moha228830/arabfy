// SCL-14 (spec 18.1): a new migration only expands. Dropping, renaming or making mandatory what the running version
// still reads needs a written permission in the file, and no migration waits for a lock longer than the limit.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../src/kernel/db/migrate.ts';
import { checkExpand, run } from '../../tools/gates/migrations-expand.gate.ts';
import { adminClient, dropDatabase } from '../support/admin.ts';

const NEW = '0045_change.sql';
const PERMIT = '-- contract: the old column was read by no release since 2.4\n';

describe('migrations-expand gate', () => {
  it('passes the shipped migrations', async () => {
    expect(await run()).toEqual([]);
  });

  it.each([
    ['drops a table', 'DROP TABLE IF EXISTS old_things;'],
    ['drops a column', 'ALTER TABLE things DROP COLUMN legacy;'],
    ['drops a column without the COLUMN word', 'ALTER TABLE things DROP legacy;'],
    ['renames a table', 'ALTER TABLE things RENAME TO stuff;'],
    ['renames a column', 'ALTER TABLE things RENAME COLUMN a TO b;'],
    ['makes a column mandatory', 'ALTER TABLE things ALTER COLUMN a SET NOT NULL;'],
    ['adds a mandatory column with no default', 'ALTER TABLE things ADD COLUMN a text NOT NULL;'],
  ])('refuses a new file that %s', (_what, sql) => {
    expect(checkExpand(NEW, sql)).toHaveLength(1);
  });

  it('accepts the same change when the first line carries the permission with a reason', () => {
    expect(checkExpand(NEW, `${PERMIT}ALTER TABLE things DROP COLUMN legacy;`)).toEqual([]);
  });

  it('refuses a permission that gives no reason or is not on the first line', () => {
    expect(checkExpand(NEW, '-- contract:\nDROP TABLE t;')).toHaveLength(1);
    expect(checkExpand(NEW, `-- m17\n${PERMIT}DROP TABLE t;`)).toHaveLength(1);
  });

  it('lets expanding changes through, and the drops that are not data (constraint, default, NOT NULL)', () => {
    const sql = `ALTER TABLE things ADD COLUMN a text;
      ALTER TABLE things ADD COLUMN b integer NOT NULL DEFAULT 0;
      ALTER TABLE things DROP CONSTRAINT things_a_key;
      ALTER TABLE things ALTER COLUMN a DROP NOT NULL;
      ALTER TABLE things ALTER COLUMN a DROP DEFAULT;
      ALTER TABLE things RENAME CONSTRAINT x TO y;
      DROP INDEX things_a_idx; -- DROP TABLE in a comment`;
    expect(checkExpand(NEW, sql)).toEqual([]);
  });

  it('lets a check that tests IS NOT NULL through: a constraint makes no column mandatory', () => {
    const sql = `ALTER TABLE things ADD CONSTRAINT things_a_check CHECK (a IS NOT NULL OR b <> 'x');
      ALTER TABLE things ADD CONSTRAINT things_b_check CHECK (b IS NOT NULL) NOT VALID;`;
    expect(checkExpand(NEW, sql)).toEqual([]);
  });

  it('still refuses a mandatory column added beside such a check', () => {
    const sql = `ALTER TABLE things ADD CONSTRAINT things_a_check CHECK (a IS NOT NULL), ADD COLUMN c text NOT NULL;`;
    expect(checkExpand(NEW, sql)).toHaveLength(1);
  });

  it('leaves the migrations that are already history alone', () => {
    expect(checkExpand('0044_old.sql', 'DROP TABLE t;')).toEqual([]);
  });

  it('refuses a new file that sets its own lock wait: the runner owns it', () => {
    expect(checkExpand(NEW, "SET lock_timeout = 0;\nALTER TABLE things ADD COLUMN a text;")).toHaveLength(1);
    expect(checkExpand(NEW, "SELECT set_config('lock_timeout', '0', true);")).toHaveLength(1);
  });
});

describe('the runner limits the lock wait of every file', () => {
  let dir: string;
  let name: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'arabfy-mig-'));
    name = `arabfy_t_${Math.random().toString(16).slice(2, 14)}`;
    const maintenance = await adminClient('postgres');
    await maintenance.query(`CREATE DATABASE "${name}"`);
    await maintenance.end();
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
    await dropDatabase(name);
  });

  it('stops a file that waits for a lock held by someone else, within 3 seconds', async () => {
    await writeFile(join(dir, '0001_alter.sql'), 'ALTER TABLE held ADD COLUMN extra text;');
    const holder = await adminClient(name);
    const runner = await adminClient(name); // a superuser has no role limit of its own: only the runner's can stop it
    for (const client of [holder, runner]) client.on('error', () => undefined);
    try {
      await holder.query('CREATE TABLE held (id integer)');
      await holder.query('BEGIN');
      await holder.query('LOCK TABLE held IN ACCESS EXCLUSIVE MODE');
      const started = Date.now();
      const failure = await migrate(runner, { dir }).then(() => undefined, (error: unknown) => error);
      const cause = failure instanceof Error ? failure.cause : undefined;
      expect(cause instanceof pg.DatabaseError ? cause.code : undefined).toBe('55P03');
      expect(Date.now() - started).toBeLessThan(6000);
    } finally {
      await holder.query('ROLLBACK').catch(() => undefined);
      await holder.end();
      await runner.end();
    }
  }, 20_000);
});
