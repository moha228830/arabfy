// The migrations gate catches what it promises to, and passes the real migrations.
import { describe, expect, it } from 'vitest';
import { checkMigration, run } from '../../tools/gates/migrations.gate.ts';

const good = `
CREATE TABLE products (store_id uuid NOT NULL, id uuid NOT NULL, PRIMARY KEY (store_id, id));
ALTER TABLE products ENABLE ROW LEVEL SECURITY;
ALTER TABLE products FORCE ROW LEVEL SECURITY;
`;

describe('migrations gate', () => {
  it('passes the shipped migrations', async () => {
    expect(await run()).toEqual([]);
  });

  it('passes a tenant table with RLS enabled and forced', () => {
    expect(checkMigration('a.sql', good)).toEqual([]);
  });

  it('flags BYPASSRLS and DISABLE ROW LEVEL SECURITY but not a comment about them', () => {
    expect(checkMigration('a.sql', 'ALTER ROLE x BYPASSRLS;')).toEqual(['a.sql: contains BYPASSRLS']);
    expect(checkMigration('a.sql', 'ALTER TABLE t DISABLE ROW LEVEL SECURITY;')).toEqual([
      'a.sql: contains DISABLE ROW LEVEL SECURITY',
    ]);
    expect(checkMigration('a.sql', '-- never BYPASSRLS\n/* DISABLE ROW LEVEL SECURITY */ SELECT 1;')).toEqual([]);
  });

  it('flags a store_id table without enable, without force, or with neither', () => {
    const table = 'CREATE TABLE IF NOT EXISTS public."orders" (store_id uuid NOT NULL, id uuid);';
    expect(checkMigration('a.sql', table)).toHaveLength(2);
    expect(checkMigration('a.sql', `${table} ALTER TABLE orders ENABLE ROW LEVEL SECURITY;`)).toEqual([
      'a.sql: table orders has store_id but no FORCE ROW LEVEL SECURITY in the same file',
    ]);
    expect(checkMigration('a.sql', `${table} ALTER TABLE ONLY orders FORCE ROW LEVEL SECURITY;`)).toEqual([
      'a.sql: table orders has store_id but no ENABLE ROW LEVEL SECURITY in the same file',
    ]);
  });

  it('flags adding store_id to an existing table, and RLS on a different table does not count', () => {
    expect(checkMigration('a.sql', 'ALTER TABLE items ADD COLUMN store_id uuid;')).toHaveLength(2);
    expect(
      checkMigration('a.sql', `${good} CREATE TABLE other (store_id uuid);`).toSorted(),
    ).toEqual([
      'a.sql: table other has store_id but no ENABLE ROW LEVEL SECURITY in the same file',
      'a.sql: table other has store_id but no FORCE ROW LEVEL SECURITY in the same file',
    ]);
  });

  it('ignores a table without store_id', () => {
    expect(checkMigration('a.sql', 'CREATE TABLE stores (id uuid PRIMARY KEY, subdomain text);')).toEqual([]);
  });
});
