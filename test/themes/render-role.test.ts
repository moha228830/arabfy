// THM-22: the render role reads nothing from a table, writes nothing, and sees
// no row of another store; what it can read are the pub_* views, and those
// show published data only, with no stock count (spec 5.2, 7.1, 11.6).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asStore, seedCollection, seedContentType, seedEntry, seedPage, seedProduct, seedStore, seedVersion, type SeededStore } from './db-seed.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';

let td: TestDatabase;
let a: SeededStore;
let b: SeededStore;

beforeAll(async () => {
  td = await createTestDatabase();
  a = await seedStore(td, 'alpha-shop');
  b = await seedStore(td, 'beta-shop');
  for (const [store, tag] of [[a, 'a'], [b, 'b']] as const) {
    const live = await seedProduct(td, store.id, { handle: `live-${tag}`, titleEn: `Live ${tag}`, variants: [{ available: 37, sku: `SKU-${tag}` }], images: [{ src: `/m/${tag}.jpg` }] });
    // Active but without a variant: hidden by the view's EXISTS, the clause a user filter would be tried before.
    await seedProduct(td, store.id, { handle: `bare-${tag}`, titleEn: 'NOVARIA', variants: [] });
    await seedProduct(td, store.id, { handle: `draft-${tag}`, status: 'draft', titleEn: 'DRAFT-X' });
    await seedProduct(td, store.id, { handle: `archived-${tag}`, status: 'archived' });
    await seedCollection(td, store.id, { handle: `coll-${tag}`, productIds: [live.id] });
    await seedCollection(td, store.id, { handle: `hidden-${tag}`, status: 'draft' });
    const type = await seedContentType(td, store.id, 'branches');
    await seedEntry(td, store.id, type, { city: { t: 'text', ar: 'مدينة', en: 'City' } });
    await seedEntry(td, store.id, type, {}, { status: 'draft' });
    await seedPage(td, store.id, { handle: `about-${tag}` });
    await seedPage(td, store.id, { handle: `secret-${tag}`, status: 'draft' });
    await seedVersion(td, store.id, { final: 'published' });
  }
});

afterAll(async () => {
  await td.drop();
});

async function names(kind: 'r' | 'v'): Promise<string[]> {
  const r = await td.admin.query<{ relname: string }>(
    `SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = $1 ORDER BY 1`,
    [kind],
  );
  return r.rows.map((row) => row.relname);
}

const render = () => td.rawPool('arabfy_render');

async function code(text: string): Promise<string> {
  try {
    await render().query(text);
    return 'ok';
  } catch (error) {
    if (error instanceof Error && 'code' in error && typeof error.code === 'string') return error.code;
    throw error;
  }
}

describe('THM-22: the render role and tables', () => {
  it('there are tables and views to check', async () => {
    expect((await names('r')).length).toBeGreaterThan(10);
    expect(await names('v')).toEqual(
      expect.arrayContaining([
        'pub_catalog_collection_products',
        'pub_catalog_collections',
        'pub_catalog_product_images',
        'pub_catalog_products',
        'pub_catalog_variants',
        'pub_content_entries',
        'pub_content_pages',
        'pub_content_types',
        'pub_stores_profile',
        'prev_catalog_collection_products',
        'prev_catalog_collections',
        'prev_catalog_product_images',
        'prev_catalog_products',
        'prev_catalog_variants',
        'prev_content_entries',
        'prev_content_pages',
      ]),
    );
  });

  it('cannot select from any table, including the platform ones', async () => {
    for (const table of await names('r')) {
      expect(await code(`SELECT * FROM ${table} LIMIT 1`), table).toBe('42501');
    }
  });

  it('holds no privilege of any kind on any table', async () => {
    const r = await td.admin.query<{ relname: string; priv: string }>(
      `SELECT c.relname, p.priv
         FROM pg_class c CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) AS p(priv)
        WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
          AND has_table_privilege('arabfy_render', c.oid, p.priv)`,
    );
    expect(r.rows).toEqual([]);
  });

  it('may only SELECT from views: no other privilege on any of them', async () => {
    const r = await td.admin.query<{ relname: string; priv: string }>(
      `SELECT c.relname, p.priv
         FROM pg_class c CROSS JOIN unnest(ARRAY['INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) AS p(priv)
        WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'v'
          AND has_table_privilege('arabfy_render', c.oid, p.priv)`,
    );
    expect(r.rows).toEqual([]);
    const reads = await td.admin.query<{ relname: string }>(
      `SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'v'
          AND NOT has_table_privilege('arabfy_render', oid, 'SELECT')`,
    );
    expect(reads.rows).toEqual([]);
  });

  it('cannot write through a view, in a read-only or a read-write transaction', async () => {
    expect(await code(`INSERT INTO pub_catalog_products (store_id) VALUES ('${a.id}')`)).toBe('42501');
    expect(await code('UPDATE pub_catalog_products SET handle = handle')).toBe('42501');
    expect(await code('DELETE FROM pub_content_pages')).toBe('42501');
    expect(await code('TRUNCATE catalog_products')).toBe('42501');
  });

  it('cannot create anything, change a setting that matters, or call platform functions', async () => {
    expect(await code('CREATE TABLE x (a int)')).toBe('42501');
    expect(await code('CREATE VIEW x AS SELECT 1')).toBe('42501');
    expect(await code(`SELECT * FROM resolve_store('alpha-shop')`)).toBe('42501');
    expect(await code('SET ROLE arabfy_migrator')).toBe('42501');
    expect(await code('SET SESSION AUTHORIZATION arabfy_app')).toBe('42501');
  });

  it('the pub views are owned by the migrator and are not security_invoker', async () => {
    const r = await td.admin.query<{ relname: string; owner: string; reloptions: string[] | null }>(
      `SELECT relname, pg_get_userbyid(relowner) AS owner, reloptions FROM pg_class
        WHERE relnamespace = 'public'::regnamespace AND relkind = 'v' ORDER BY 1`,
    );
    for (const view of r.rows) {
      expect(view.owner, view.relname).toBe('arabfy_migrator');
      expect((view.reloptions ?? []).some((o) => o.startsWith('security_invoker')), view.relname).toBe(false);
    }
  });
});

describe('THM-22: no row of another store through the views', () => {
  const pubViews = [
    'pub_catalog_collection_products',
    'pub_catalog_collections',
    'pub_catalog_product_images',
    'pub_catalog_products',
    'pub_catalog_variants',
    'pub_content_entries',
    'pub_content_pages',
    'pub_content_types',
    'pub_stores_profile',
    // What a preview address also reads (migration 0040): still one store's rows, and nothing without a store set.
    'prev_catalog_collection_products',
    'prev_catalog_collections',
    'prev_catalog_product_images',
    'prev_catalog_products',
    'prev_catalog_variants',
    'prev_content_entries',
    'prev_content_pages',
  ];

  it('with no store set, every view is empty', async () => {
    for (const view of pubViews) {
      const result = await render().query(`SELECT count(*) AS n FROM ${view}`);
      expect(result.rows[0], view).toEqual({ n: '0' });
    }
  });

  it('an empty store id reads nothing and does not error', async () => {
    const result = await asStore(render(), '', (c) => c.query('SELECT count(*) AS n FROM pub_catalog_products'));
    expect(result.rows[0]).toEqual({ n: '0' });
  });

  it('with a store set, every view shows that store and only that store', async () => {
    for (const store of [a, b]) {
      for (const view of pubViews) {
        const result = await asStore(render(), store.id, (c) => c.query<{ store_id: string }>(`SELECT store_id FROM ${view}`));
        expect(result.rowCount, view).toBeGreaterThan(0);
        expect(new Set(result.rows.map((row) => row.store_id)), view).toEqual(new Set([store.id]));
      }
    }
  });

  it('asking for another store by id or handle returns nothing', async () => {
    const result = await asStore(render(), a.id, (c) =>
      c.query(`SELECT 1 FROM pub_catalog_products WHERE store_id = $1 OR handle = 'live-b'`, [b.id]),
    );
    expect(result.rowCount).toBe(0);
  });

  it('a transaction cannot carry its store over to the next one', async () => {
    const pool = render();
    await asStore(pool, a.id, (c) => c.query('SELECT 1 FROM pub_catalog_products'));
    const next = await pool.query('SELECT count(*) AS n FROM pub_catalog_products');
    expect(next.rows[0]).toEqual({ n: '0' });
  });
});

const readAsStoreA = (text: string) => asStore(render(), a.id, (c) => c.query<{ k: string }>(text));

describe('THM-8/22: the views show published data only, and no stock', () => {
  it('no draft or archived product, collection, entry or page appears', async () => {
    expect((await readAsStoreA('SELECT handle AS k FROM pub_catalog_products ORDER BY 1')).rows).toEqual([{ k: 'live-a' }]);
    expect((await readAsStoreA('SELECT handle AS k FROM pub_catalog_collections ORDER BY 1')).rows).toEqual([{ k: 'coll-a' }]);
    expect((await readAsStoreA('SELECT handle AS k FROM pub_content_pages ORDER BY 1')).rows).toEqual([{ k: 'about-a' }]);
    expect((await readAsStoreA('SELECT id AS k FROM pub_content_entries')).rowCount).toBe(1);
  });

  it('variants and images of an unpublished product are hidden too', async () => {
    const result = await asStore(render(), a.id, (c) =>
      c.query<{ n: string }>(`SELECT count(*) AS n FROM pub_catalog_variants`),
    );
    expect(result.rows[0]).toEqual({ n: '1' });
  });

  it('no view has a column that can hold a stock count, a status or another store-private field', async () => {
    const r = await td.admin.query<{ relname: string; attname: string }>(
      `SELECT c.relname, a.attname FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid
        WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'v' AND a.attnum > 0 AND NOT a.attisdropped
          AND (a.attname IN ('available', 'stock', 'quantity', 'inventory', 'status', 'cost', 'track_inventory') OR (a.attname LIKE '%stock%' AND a.attname <> 'in_stock'))`,
    );
    expect(r.rows).toEqual([]);
  });

  it('a variant shows availability as a boolean', async () => {
    const result = await asStore(render(), a.id, (c) => c.query<{ in_stock: boolean }>('SELECT in_stock FROM pub_catalog_variants'));
    expect(result.rows).toEqual([{ in_stock: true }]);
  });

  it('a query cannot learn about a draft row from an error it provokes', async () => {
    // The hidden product's English title is "NOVARIA" (7 characters). If the user's filter ran before the
    // view's own, division by zero would be raised for that row and the hidden row would be proven to exist.
    const result = await asStore(render(), a.id, (c) =>
      c.query('SELECT 1 FROM pub_catalog_products WHERE 1 / (length(title_en) - 7) <> 0'),
    );
    // The live product's title is "Live a" (6 characters), so only the hidden row could have raised.
    expect(result.rowCount).toBe(1);
  });
});
