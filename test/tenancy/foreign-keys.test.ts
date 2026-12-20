// TEN-6: an order in store A that points at a product of store B is refused by
// the database itself, even though row security cannot see the product.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { createShopTables, insertProduct, insertStore } from '../support/tenant-tables.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';

let td: TestDatabase;
let storeA: string;
let storeB: string;
let productA: string;
let productB: string;

beforeAll(async () => {
  td = await createTestDatabase();
  await createShopTables(td);
  storeA = await insertStore(td, 'fk-a');
  storeB = await insertStore(td, 'fk-b');
  productA = await insertProduct(td, storeA, 'mine');
  productB = await insertProduct(td, storeB, 'theirs');
});

afterAll(async () => {
  await td.drop();
});

const insertOrder = (storeId: string, productId: string) =>
  td.db.withStore(storeId, (tx) =>
    sql`INSERT INTO shop_orders (store_id, id, product_id) VALUES (${storeId}, ${randomUUID()}, ${productId})`.execute(tx),
  );

describe('TEN-6: composite foreign keys', () => {
  it('an order for a product of the same store is accepted', async () => {
    await expect(insertOrder(storeA, productA)).resolves.toBeDefined();
  });

  it("an order in store A pointing at store B's product is rejected by the database", async () => {
    await expect(insertOrder(storeA, productB)).rejects.toMatchObject({ code: '23503' });
  });

  it('the same holds in the other direction, and even for a superuser insert', async () => {
    await expect(insertOrder(storeB, productA)).rejects.toMatchObject({ code: '23503' });
    await expect(
      td.admin.query('INSERT INTO shop_orders (store_id, id, product_id) VALUES ($1, $2, $3)', [
        storeA,
        randomUUID(),
        productB,
      ]),
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('contrast: a single-column key lets the cross-store reference through, which is why it is forbidden', async () => {
    await td.asMigrator(`
      CREATE TABLE weak_products (store_id uuid NOT NULL REFERENCES stores (id), id uuid NOT NULL UNIQUE,
        PRIMARY KEY (store_id, id));
      CREATE TABLE weak_orders (store_id uuid NOT NULL REFERENCES stores (id), id uuid PRIMARY KEY,
        product_id uuid NOT NULL REFERENCES weak_products (id));`);
    await td.admin.query('INSERT INTO weak_products VALUES ($1, $2)', [storeB, productB]);
    const crossed = await td.admin.query('INSERT INTO weak_orders VALUES ($1, $2, $3)', [
      storeA,
      randomUUID(),
      productB,
    ]);
    expect(crossed.rowCount).toBe(1);
  });
});
