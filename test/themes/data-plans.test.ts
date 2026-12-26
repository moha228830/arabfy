// The storefront views stay cheap as a store grows (spec 16): a page of twelve
// products costs work for twelve products, not for the store, and a collection
// of N products costs about N, not N squared. Also the stored `published` flag:
// it must stay true as variants and statuses change, whoever writes them.
//
// The plans are measured in buffers touched (not milliseconds, which depend on the
// machine) on a store of a few thousand products, as the render role with the
// store set, the way a render reads them.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asStore, seedProduct, seedStore, type SeededStore } from './db-seed.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';

const PRODUCTS = 3000;
const IN_COLLECTION = 1500;
const PAGE = 12;

let td: TestDatabase;
let store: SeededStore;
let pageIds: string[];

beforeAll(async () => {
  td = await createTestDatabase();
  store = await seedStore(td, 'plans-shop', { currency: 'QAR' });
  const other = await seedStore(td, 'plans-other', { currency: 'QAR' });
  const { admin } = td;
  // Two stores of the same size: a plan that only works because there is one store would show here.
  for (const id of [store.id, other.id]) {
    await admin.query(
      `INSERT INTO catalog_products (store_id, id, handle, status, title_ar, title_en)
       SELECT $1, gen_random_uuid(), 'p-' || g, CASE WHEN g % 10 = 0 THEN 'draft' ELSE 'active' END, 'منتج ' || g, 'Product ' || g
       FROM generate_series(1, $2::int) g`,
      [id, PRODUCTS],
    );
    await admin.query(
      `INSERT INTO catalog_variants (store_id, id, product_id, position, price_amount, available)
       SELECT $1, gen_random_uuid(), p.id, v, 1000 + v, 10
       FROM catalog_products p CROSS JOIN generate_series(1, 2) v WHERE p.store_id = $1`,
      [id],
    );
    await admin.query(
      `INSERT INTO catalog_product_images (store_id, id, product_id, position, src, width, height)
       SELECT $1, gen_random_uuid(), p.id, 0, '/m/x.png', 600, 600 FROM catalog_products p WHERE p.store_id = $1`,
      [id],
    );
    await admin.query(
      `INSERT INTO catalog_collections (store_id, id, handle, status, title_en) VALUES ($1, gen_random_uuid(), 'big', 'active', 'Big')`,
      [id],
    );
    await admin.query(
      `INSERT INTO catalog_collection_products (store_id, collection_id, product_id, position)
       SELECT $1, c.id, p.id, 0
       FROM catalog_collections c, (SELECT id FROM catalog_products WHERE store_id = $1 ORDER BY handle LIMIT $2) p
       WHERE c.store_id = $1`,
      [id, IN_COLLECTION],
    );
  }
  await admin.query('ANALYZE');
  const ids = await admin.query<{ id: string }>(
    `SELECT id FROM catalog_products WHERE store_id = $1 AND published ORDER BY handle LIMIT $2`,
    [store.id, PAGE],
  );
  pageIds = ids.rows.map((r) => r.id);
}, 120_000);

afterAll(async () => {
  await td.drop();
});

interface Plan {
  readonly 'Node Type': string;
  readonly 'Shared Hit Blocks': number;
  readonly 'Shared Read Blocks': number;
  readonly 'Rows Removed by Join Filter'?: number;
  readonly Plans?: Plan[];
}

async function explain(sql: string, values: unknown[]): Promise<{ buffers: number; joinFilterRemoved: number }> {
  const client = await td.rawPool('arabfy_render').connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await client.query("SELECT set_config('app.store_id', $1, true)", [store.id]);
    // Twice: the second run has what the first one loaded (catalogs, plans) behind it.
    await client.query(sql, values);
    const r = await client.query<{ 'QUERY PLAN': { Plan: Plan }[] }>(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql}`, values);
    await client.query('ROLLBACK');
    const root = r.rows[0]?.['QUERY PLAN'][0]?.Plan;
    if (root === undefined) throw new Error('no plan');
    const walk = (node: Plan): number => (node['Rows Removed by Join Filter'] ?? 0) + (node.Plans ?? []).reduce((n, child) => n + walk(child), 0);
    return { buffers: root['Shared Hit Blocks'] + root['Shared Read Blocks'], joinFilterRemoved: walk(root) };
  } finally {
    client.release();
  }
}

const visible = async (handle: string): Promise<boolean> => {
  const r = await td.rawPool('arabfy_render').connect();
  try {
    await r.query('BEGIN READ ONLY');
    await r.query("SELECT set_config('app.store_id', $1, true)", [store.id]);
    const found = await r.query('SELECT 1 FROM pub_catalog_products WHERE handle = $1', [handle]);
    await r.query('ROLLBACK');
    return found.rowCount === 1;
  } finally {
    r.release();
  }
};
const flag = async (handle: string): Promise<{ published: boolean; variant_count: number }> => {
  const r = await td.admin.query<{ published: boolean; variant_count: number }>(
    'SELECT published, variant_count FROM catalog_products WHERE store_id = $1 AND handle = $2',
    [store.id, handle],
  );
  const row = r.rows[0];
  if (row === undefined) throw new Error(`no product ${handle}`);
  return row;
};

describe('page-sized reads stay page-sized', () => {
  it('the variants of a page of products touch the page, not the store', async () => {
    const r = await explain(
      'SELECT id, product_id, price_amount, in_stock, currency FROM pub_catalog_variants WHERE product_id = ANY($1::uuid[]) ORDER BY position, id',
      [pageIds],
    );
    expect(r.buffers).toBeLessThan(300);
  });

  it('the images of a page of products touch the page, not the store', async () => {
    const r = await explain('SELECT product_id, src FROM pub_catalog_product_images WHERE product_id = ANY($1::uuid[]) ORDER BY position, id', [pageIds]);
    expect(r.buffers).toBeLessThan(200);
  });

  it('a page of products by id touches the page, not the store', async () => {
    const r = await explain('SELECT id, handle, in_stock FROM pub_catalog_products WHERE id = ANY($1::uuid[])', [pageIds]);
    expect(r.buffers).toBeLessThan(150);
  });

  it('one product by handle is an index lookup', async () => {
    const r = await explain('SELECT id, in_stock FROM pub_catalog_products WHERE handle = $1', ['p-7']);
    expect(r.buffers).toBeLessThan(30);
  });

  it('the newest published products are read once each, not once per row', async () => {
    const r = await explain('SELECT id, count(*) OVER ()::int AS total FROM pub_catalog_products ORDER BY created_at DESC, id DESC LIMIT $1 OFFSET $2', [PAGE, 0]);
    // Measured 413 with the published flag and its index; 620 with a probe of the variants per product. 524 since m22 widened
    // the product row (brand, tags, schedule, pre-order, quantity rules: about 14% more heap pages to scan for one count).
    expect(r.buffers).toBeLessThan(560);
  });
});

describe('a collection costs its own size, not its square', () => {
  const list =
    'SELECT product_id AS id, count(*) OVER ()::int AS total FROM pub_catalog_collection_products WHERE collection_handle = $1 ORDER BY position, product_created_at DESC, product_id DESC LIMIT $2 OFFSET $3';

  it('a page of a collection of 1,500 reads each member about once, and joins none against all', async () => {
    const r = await explain(list, ['big', PAGE, PAGE * 10]);
    // Measured 448 (0.3 buffers a member). The three-way join over the products view it replaced touched
    // 14,740 with 2,698 rows removed by a join filter, and 33,238 for 500 members when the planner chose a nested loop.
    expect(r.buffers).toBeLessThan(IN_COLLECTION);
    expect(r.joinFilterRemoved).toBeLessThan(IN_COLLECTION / 2);
  });

  it('the product count of a collection is a count of its members', async () => {
    const r = await explain('SELECT product_count FROM pub_catalog_collections WHERE handle = $1', ['big']);
    // Measured 445; 1,305 through the view over a view.
    expect(r.buffers).toBeLessThan(900);
    expect(r.joinFilterRemoved).toBeLessThan(IN_COLLECTION / 2);
  });
});

describe('published stays true as variants and statuses change', () => {
  it('a product without a variant is not published; the first variant publishes it, the last one removed hides it', async () => {
    const product = await seedProduct(td, store.id, { handle: 'flip', variants: [] });
    expect(await flag('flip')).toEqual({ published: false, variant_count: 0 });
    expect(await visible('flip')).toBe(false);

    await td.admin.query(
      `INSERT INTO catalog_variants (store_id, id, product_id, price_amount) VALUES ($1, gen_random_uuid(), $2, 100), ($1, gen_random_uuid(), $2, 200)`,
      [store.id, product.id],
    );
    expect(await flag('flip')).toEqual({ published: true, variant_count: 2 });
    expect(await visible('flip')).toBe(true);

    await td.admin.query(`DELETE FROM catalog_variants WHERE store_id = $1 AND product_id = $2 AND price_amount = 100`, [store.id, product.id]);
    expect(await flag('flip')).toEqual({ published: true, variant_count: 1 });
    await td.admin.query(`DELETE FROM catalog_variants WHERE store_id = $1 AND product_id = $2`, [store.id, product.id]);
    expect(await flag('flip')).toEqual({ published: false, variant_count: 0 });
    expect(await visible('flip')).toBe(false);
  });

  it('status decides too: a draft with variants is hidden, and published again when activated', async () => {
    await seedProduct(td, store.id, { handle: 'statuses', status: 'draft' });
    expect(await visible('statuses')).toBe(false);
    await td.admin.query(`UPDATE catalog_products SET status = 'active' WHERE store_id = $1 AND handle = 'statuses'`, [store.id]);
    expect(await visible('statuses')).toBe(true);
    await td.admin.query(`UPDATE catalog_products SET status = 'archived' WHERE store_id = $1 AND handle = 'statuses'`, [store.id]);
    expect(await visible('statuses')).toBe(false);
  });

  it('moving a variant to another product moves the count with it', async () => {
    const from = await seedProduct(td, store.id, { handle: 'move-from' });
    const to = await seedProduct(td, store.id, { handle: 'move-to', variants: [] });
    const variant = from.variantIds[0];
    await td.admin.query('UPDATE catalog_variants SET product_id = $3 WHERE store_id = $1 AND id = $2', [store.id, variant, to.id]);
    expect(await flag('move-from')).toEqual({ published: false, variant_count: 0 });
    expect(await flag('move-to')).toEqual({ published: true, variant_count: 1 });
  });

  it('deleting a product takes its variants with it without an error from the trigger', async () => {
    await seedProduct(td, store.id, { handle: 'doomed', variants: [{}, {}] });
    await td.admin.query(`DELETE FROM catalog_products WHERE store_id = $1 AND handle = 'doomed'`, [store.id]);
    const left = await td.admin.query(`SELECT 1 FROM catalog_products WHERE store_id = $1 AND handle = 'doomed'`, [store.id]);
    expect(left.rowCount).toBe(0);
  });

  it('written by the application role under row level security, the count is kept and stays inside the store', async () => {
    // The store holds thousands of seeded products, past the first plan's limit: this test is about the count kept by the trigger, so its plan has no product limit.
    await td.admin.query('UPDATE plans SET max_products = NULL WHERE code = $1', ['starter']);
    const app = td.rawPool('arabfy_app');
    await asStore(app, store.id, async (c) => {
      await c.query(
        `INSERT INTO catalog_products (store_id, id, handle, status, title_en) VALUES ($1, '00000000-0000-4000-8000-0000000000a1', 'by-app', 'active', 'By app')`,
        [store.id],
      );
      await c.query(
        `INSERT INTO catalog_variants (store_id, id, product_id, price_amount) VALUES ($1, '00000000-0000-4000-8000-0000000000b1', '00000000-0000-4000-8000-0000000000a1', 10)`,
        [store.id],
      );
    });
    expect(await flag('by-app')).toEqual({ published: true, variant_count: 1 });
    expect(await visible('by-app')).toBe(true);
  });
});
