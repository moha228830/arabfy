// THM-6 (spec 11.6), the database half: the store's revision moves in the same
// transaction as every change that alters a page, whoever writes it, and does
// not move for what no page shows. Writes go in as arabfy_app in a store
// transaction, the way the use cases write.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '../../src/kernel/ids.ts';
import { GATE_PASSED, seedCollection, seedContentType, seedEntry, seedPage, seedProduct, seedStore, seedVersion, type SeededStore } from './db-seed.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';
import { revisionOf, runAllAsApp, runAsApp, stockLevel } from './revision-kit.ts';

let td: TestDatabase;
let shop: SeededStore;
let product: { id: string; variantIds: readonly string[] };
let variant: string;
let collection: string;
let typeId: string;
let entry: string;
let page: string;

beforeAll(async () => {
  td = await createTestDatabase();
  shop = await seedStore(td, 'trig-shop');
  product = await seedProduct(td, shop.id, { handle: 'oud', variants: [{ price: 1000, available: null }] });
  variant = product.variantIds[0] ?? '';
  collection = await seedCollection(td, shop.id, { handle: 'perfumes' });
  typeId = await seedContentType(td, shop.id, 'branches');
  entry = await seedEntry(td, shop.id, typeId, { name: { t: 'text', ar: 'فرع', en: 'Branch' } });
  page = await seedPage(td, shop.id, { handle: 'about' });
});

afterAll(async () => {
  await td.drop();
});

/** Runs a write as the application and says how far the revision moved. */
async function moved(text: string, params: readonly unknown[] = []): Promise<number> {
  const before = await revisionOf(td, shop.id);
  await runAsApp(td, shop.id, text, params);
  return (await revisionOf(td, shop.id)) - before;
}

describe('every change that alters a page moves the revision', () => {
  const cases: readonly { readonly name: string; readonly sql: () => readonly [string, readonly unknown[]] }[] = [
    { name: 'a product is created', sql: () => [`INSERT INTO catalog_products (store_id, id, handle, title_en) VALUES ($1, $2, 'new-one', 'New')`, [shop.id, newId()]] },
    { name: 'a product title changes', sql: () => [`UPDATE catalog_products SET title_en = 'Renamed' WHERE id = $1`, [product.id]] },
    { name: 'a product is archived', sql: () => [`UPDATE catalog_products SET status = 'archived' WHERE id = $1`, [product.id]] },
    { name: 'a product is published again', sql: () => [`UPDATE catalog_products SET status = 'active' WHERE id = $1`, [product.id]] },
    { name: 'a variant price changes', sql: () => [`UPDATE catalog_variants SET price_amount = 2500 WHERE id = $1`, [variant]] },
    { name: 'a variant compare-at price changes', sql: () => [`UPDATE catalog_variants SET compare_at_amount = 3000 WHERE id = $1`, [variant]] },
    { name: 'a variant is added', sql: () => [`INSERT INTO catalog_variants (store_id, id, product_id, position, price_amount) VALUES ($1, $2, $3, 5, 900)`, [shop.id, newId(), product.id]] },
    { name: 'a product picture is added', sql: () => [`INSERT INTO catalog_product_images (store_id, id, product_id, src, width, height) VALUES ($1, $2, $3, '/a.png', 10, 10)`, [shop.id, newId(), product.id]] },
    { name: 'a collection changes', sql: () => [`UPDATE catalog_collections SET title_en = 'Scents' WHERE id = $1`, [collection]] },
    { name: 'a product joins a collection', sql: () => [`INSERT INTO catalog_collection_products (store_id, collection_id, product_id) VALUES ($1, $2, $3)`, [shop.id, collection, product.id]] },
    { name: 'a product handle changes (and leaves a redirect)', sql: () => [`UPDATE catalog_products SET handle = 'oud-2' WHERE id = $1`, [product.id]] },
    { name: 'a content type changes', sql: () => [`UPDATE content_types SET name_en = 'Shops' WHERE id = $1`, [typeId]] },
    { name: 'a content entry is created', sql: () => [`INSERT INTO content_entries (store_id, id, type_id, status) VALUES ($1, $2, $3, 'active')`, [shop.id, newId(), typeId]] },
    { name: 'a content entry changes', sql: () => [`UPDATE content_entries SET position = 4 WHERE id = $1`, [entry]] },
    { name: 'a content page changes', sql: () => [`UPDATE content_pages SET body_en = 'Changed' WHERE id = $1`, [page]] },
    { name: 'the store profile changes', sql: () => [`UPDATE store_profile SET name_en = 'Renamed shop' WHERE store_id = $1`, [shop.id]] },
    { name: 'a content entry is deleted', sql: () => [`DELETE FROM content_entries WHERE id = $1`, [entry]] },
    { name: 'a collection link is removed', sql: () => [`DELETE FROM catalog_collection_products WHERE collection_id = $1`, [collection]] },
  ];

  it.each(cases.map((c) => [c.name, c] as const))('%s', async (_name, change) => {
    const [text, params] = change.sql();
    expect(await moved(text, params)).toBeGreaterThanOrEqual(1);
  });

  it('a product that is deleted moves it', async () => {
    const doomed = await seedProduct(td, shop.id, { handle: 'doomed' });
    expect(await moved('DELETE FROM catalog_products WHERE id = $1', [doomed.id])).toBeGreaterThanOrEqual(1);
  });

  it('publishing a theme version moves it, and so does superseding one', async () => {
    const first = await seedVersion(td, shop.id, { final: 'passed' });
    const second = await seedVersion(td, shop.id, { final: 'passed' });
    expect(await moved(`UPDATE theme_versions SET status = 'published' WHERE id = $1`, [first])).toBeGreaterThanOrEqual(1);
    await runAsApp(td, shop.id, `UPDATE theme_versions SET status = 'superseded' WHERE id = $1`, [first]);
    expect(await moved(`UPDATE theme_versions SET status = 'published' WHERE id = $1`, [second])).toBeGreaterThanOrEqual(1);
    // A rollback is a publish of a superseded version.
    await runAsApp(td, shop.id, `UPDATE theme_versions SET status = 'superseded' WHERE id = $1`, [second]);
    expect(await moved(`UPDATE theme_versions SET status = 'published' WHERE id = $1`, [first])).toBeGreaterThanOrEqual(1);
  });
});

describe('what no page shows does not move it', () => {
  it('a draft theme version, and a gate result on it, change no page', async () => {
    const before = await revisionOf(td, shop.id);
    const draft = await seedVersion(td, shop.id);
    await runAsApp(td, shop.id, `UPDATE theme_versions SET status = 'passed', gate_result = $2 WHERE id = $1`, [draft, JSON.stringify(GATE_PASSED)]);
    expect(await revisionOf(td, shop.id)).toBe(before);
  });

  it('a stock count that does not cross zero changes no page', async () => {
    const stocked = await seedProduct(td, shop.id, { handle: 'stocked', variants: [{ available: null }] });
    const id = stocked.variantIds[0] ?? '';
    await stockLevel(td, shop.id, id, 10);
    const before = await revisionOf(td, shop.id);
    await stockLevel(td, shop.id, id, 4);
    expect(await revisionOf(td, shop.id)).toBe(before);
  });
});

describe('the counter is part of the change', () => {
  it('a change that rolls back leaves the revision where it was', async () => {
    const before = await revisionOf(td, shop.id);
    await expect(
      runAllAsApp(td, shop.id, [
        ['UPDATE catalog_variants SET price_amount = 1 WHERE id = $1', [variant]],
        ['SELECT 1 / 0', []],
      ]),
    ).rejects.toThrow(/division by zero/u);
    expect(await revisionOf(td, shop.id)).toBe(before);
  });

  it('many changes in one transaction move it once, and only when the transaction commits', async () => {
    const before = await revisionOf(td, shop.id);
    await runAllAsApp(td, shop.id, [
      ['UPDATE catalog_variants SET price_amount = price_amount + 1 WHERE store_id = $1', [shop.id]],
      ["UPDATE catalog_products SET title_en = title_en || '!' WHERE store_id = $1", [shop.id]],
      ["UPDATE store_profile SET name_en = 'Again' WHERE store_id = $1", [shop.id]],
    ]);
    expect(await revisionOf(td, shop.id)).toBe(before + 1);
  });

  it('the counter and the change become visible together, at commit', async () => {
    const before = await revisionOf(td, shop.id);
    const client = await td.rawPool('arabfy_app', 1).connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.store_id', $1, true)", [shop.id]);
      await client.query('UPDATE catalog_variants SET price_amount = 123456 WHERE id = $1', [variant]);
      // Nobody else sees the new price yet, and the counter has not moved either.
      expect(await revisionOf(td, shop.id)).toBe(before);
      const outside = await td.admin.query<{ price_amount: string }>('SELECT price_amount FROM catalog_variants WHERE id = $1', [variant]);
      expect(Number(outside.rows[0]?.price_amount)).not.toBe(123456);
      await client.query('COMMIT');
    } finally {
      client.release();
    }
    expect(await revisionOf(td, shop.id)).toBe(before + 1);
    const settled = await td.admin.query<{ price_amount: string }>('SELECT price_amount FROM catalog_variants WHERE id = $1', [variant]);
    expect(Number(settled.rows[0]?.price_amount)).toBe(123456);
  });

  it("one store's change never moves another store's counter", async () => {
    const other = await seedStore(td, 'trig-other');
    const before = await revisionOf(td, other.id);
    await runAsApp(td, shop.id, `UPDATE catalog_variants SET price_amount = 7 WHERE id = $1`, [variant]);
    expect(await revisionOf(td, other.id)).toBe(before);
  });
});
