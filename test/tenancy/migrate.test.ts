// The migration runner: applies in order, records checksums, refuses edits.
import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defaultMigrationsDir, runMigrations } from '../../src/kernel/db/migrate.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';

let td: TestDatabase;
let dir: string;

beforeAll(async () => {
  td = await createTestDatabase();
  dir = await mkdtemp(join(tmpdir(), 'arabfy-mig-'));
  // The cloned database already has the real migrations applied; keep them in the folder.
  await cp(defaultMigrationsDir, dir, { recursive: true });
});

afterAll(async () => {
  await td.drop();
  await rm(dir, { recursive: true, force: true });
});

const run = () => runMigrations({ database: td.name }, { dir });

describe('migration runner', () => {
  it('applies new files in order, once, and records them', async () => {
    await writeFile(join(dir, '9001_one.sql'), 'CREATE TABLE one (id int);');
    await writeFile(join(dir, '9002_two.sql'), 'CREATE TABLE two (id int);');
    expect(await run()).toEqual(['9001_one.sql', '9002_two.sql']);
    expect(await run()).toEqual([]);
    const rows = await td.admin.query('SELECT name FROM schema_migrations ORDER BY name');
    // Test files are numbered 9xxx so they always sort after the real migrations.
    expect(rows.rows.slice(-2)).toEqual([{ name: '9001_one.sql' }, { name: '9002_two.sql' }]);
  });

  it('refuses an already applied file that was edited', async () => {
    await writeFile(join(dir, '9001_one.sql'), 'CREATE TABLE one (id int, extra text);');
    await expect(run()).rejects.toMatchObject({ code: 'migrate.applied_file_edited' });
  });

  it('a failing file rolls back completely and is not recorded', async () => {
    await writeFile(join(dir, '9001_one.sql'), 'CREATE TABLE one (id int);');
    await writeFile(join(dir, '9003_bad.sql'), 'CREATE TABLE three (id int); SELECT 1/0;');
    await expect(run()).rejects.toMatchObject({ code: 'migrate.failed' });
    const t = await td.admin.query(`SELECT to_regclass('three') AS t`);
    expect(t.rows[0]).toEqual({ t: null });
  });

  it('refuses a new file that sorts before an applied one', async () => {
    await rm(join(dir, '9003_bad.sql'));
    await writeFile(join(dir, '0000_early.sql'), 'SELECT 1;');
    await expect(run()).rejects.toMatchObject({ code: 'migrate.out_of_order' });
  });

  it('refuses when an applied file disappeared', async () => {
    await rm(join(dir, '0000_early.sql'));
    await rm(join(dir, '9002_two.sql'));
    await expect(run()).rejects.toMatchObject({ code: 'migrate.applied_file_missing' });
  });
});
