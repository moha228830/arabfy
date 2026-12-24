// THM-13, SCL-10 (spec 11.6, 18.1): the revision is the key of every kept page on every instance, so a table
// that a public page is read from and that cannot move it would be a page that never changes. This reads the
// schema, not a list: every table behind a view the storefront reads (`pub_*`) must carry the triggers that
// bump the store's revision, for inserts, deletes and updates. A table added to a view without them fails here.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';
import { seedStore } from './db-seed.ts';
import { revisionOf } from './revision-kit.ts';

/** What a page is read from besides those tables, and what moves the revision for it. */
const ALSO_WATCHED = ['theme_versions'] as const;

/**
 * Behind a view, but a change to them reaches a page another way:
 *  - stores: the host's, answered by the host memory within its own bound (hot-path.ts).
 *  - media_objects: only the logo's content type is read, a row never changes after it is written, and choosing or
 *    losing a logo is a write to store_profile (the foreign key sets it null), which does move the revision.
 */
const NOT_A_PAGE_SOURCE = ['stores', 'media_objects'] as const;

let td: TestDatabase;

beforeAll(async () => {
  td = await createTestDatabase();
});

afterAll(async () => {
  await td.drop();
});

async function tablesBehindPublicViews(): Promise<string[]> {
  const found = await td.admin.query<{ name: string }>(
    `SELECT DISTINCT t.relname AS name
       FROM pg_class v
       JOIN pg_rewrite r ON r.ev_class = v.oid
       JOIN pg_depend d ON d.objid = r.oid AND d.classid = 'pg_rewrite'::regclass AND d.refclassid = 'pg_class'::regclass
       JOIN pg_class t ON t.oid = d.refobjid AND t.relkind = 'r'
      WHERE v.relkind = 'v' AND v.relname LIKE 'pub\\_%' AND v.relnamespace = 'public'::regnamespace
      ORDER BY 1`,
  );
  return found.rows.map((row) => row.name);
}

/** The write kinds (INSERT, DELETE, UPDATE) the revision's trigger function is attached to on a table. */
async function bumpedWrites(table: string): Promise<readonly string[]> {
  const found = await td.admin.query<{ tgtype: number }>(
    `SELECT t.tgtype FROM pg_trigger t
      WHERE t.tgrelid = $1::regclass AND t.tgfoid = 'store_revision_bump'::regproc AND NOT t.tgisinternal`,
    [table],
  );
  const kinds = new Set<string>();
  for (const { tgtype } of found.rows) {
    if ((tgtype & 4) !== 0) kinds.add('INSERT');
    if ((tgtype & 8) !== 0) kinds.add('DELETE');
    if ((tgtype & 16) !== 0) kinds.add('UPDATE');
  }
  return [...kinds].toSorted();
}

describe('the revision moves with every table a public page is read from', () => {
  it('finds the tables behind the public views (so the check below is not about nothing)', async () => {
    const tables = await tablesBehindPublicViews();
    expect(tables).toEqual(expect.arrayContaining(['catalog_products', 'catalog_variants', 'catalog_collections', 'content_pages', 'store_profile']));
  });

  it('has the triggers on each of them', async () => {
    const behind = (await tablesBehindPublicViews()).filter((table) => !NOT_A_PAGE_SOURCE.some((skip) => skip === table));
    const missing: string[] = [];
    for (const table of [...behind, ...ALSO_WATCHED]) {
      const writes = await bumpedWrites(table);
      // A published theme version changes in place: only its updates matter.
      const wanted = table === 'theme_versions' ? ['UPDATE'] : ['DELETE', 'INSERT', 'UPDATE'];
      for (const write of wanted) if (!writes.includes(write)) missing.push(`${table}: ${write}`);
    }
    expect(missing, 'tables a page is read from whose writes do not move the revision').toEqual([]);
  });
});

describe('choosing or losing a logo moves the revision (media_objects is behind the profile view)', () => {
  it('moves it when the logo is chosen and again when it is lost', async () => {
    const shop = await seedStore(td, 'cover-logo');
    const media = '00000000-0000-4000-8000-000000000001';
    await td.admin.query(
      `INSERT INTO media_objects (store_id, id, kind, content_type, byte_size, width, height, sha256, storage_key, created_at) VALUES ($1, $2, 'image', 'image/png', 1, 1, 1, $3, $4, now())`,
      [shop.id, media, 'a'.repeat(64), `${shop.id}/${'a'.repeat(64)}`],
    );
    const before = await revisionOf(td, shop.id);
    await td.admin.query('UPDATE store_profile SET logo_media_id = $2 WHERE store_id = $1', [shop.id, media]);
    expect(await revisionOf(td, shop.id)).toBe(before + 1);
    await td.admin.query('DELETE FROM media_objects WHERE store_id = $1 AND id = $2', [shop.id, media]);
    expect(await revisionOf(td, shop.id)).toBe(before + 2);
  });
});
